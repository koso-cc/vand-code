//! Metadata and patch payloads are separately sealed so the history list
//! never has to load source code. Bind both to the original project and id.
use super::*;
use rusqlite::{params, Connection, TransactionBehavior};

pub(super) fn open() -> Result<Connection> {
    let db = Connection::open(crate::paths::app_home().join("reviews.db")).map_err(|_| "io")?;
    init(&db)?;
    Ok(db)
}

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS reviews(
            id TEXT PRIMARY KEY,scope TEXT NOT NULL, started INTEGER NOT NULL, body BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS reviews_project ON reviews(scope,started DESC);
        CREATE TABLE IF NOT EXISTS patches(
            id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
            name TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(id,name));",
    )
    .map_err(|_| "io")
}

fn domain(project: &Project, id: &str, name: &str) -> String {
    format!("VandCode review v1/{}/{id}/{name}", project.scope)
}

#[cfg(windows)]
fn seal(value: &impl Serialize, key: &str) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(value).map_err(|_| "io")?;
    crate::vand::protect_bytes(&bytes, key.as_bytes()).map_err(|_| "io")
}
#[cfg(windows)]
fn unseal<T: serde::de::DeserializeOwned>(value: &[u8], key: &str) -> Result<T> {
    let bytes = crate::vand::unprotect_bytes(value, key.as_bytes()).map_err(|_| "io")?;
    serde_json::from_slice(&bytes).map_err(|_| "io")
}
#[cfg(not(windows))]
fn seal(value: &impl Serialize, key: &str) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(value).map_err(|_| "io")?;
    super::unix_seal::seal_bytes(&bytes, key.as_bytes())
}
#[cfg(not(windows))]
fn unseal<T: serde::de::DeserializeOwned>(value: &[u8], key: &str) -> Result<T> {
    let bytes = super::unix_seal::unseal_bytes(value, key.as_bytes())?;
    serde_json::from_slice(&bytes).map_err(|_| "io")
}

fn name(path: &str) -> String {
    format!("{:x}", Sha256::digest(path.as_bytes()))
}

pub(super) fn save(
    db: &mut Connection,
    project: &Project,
    task: &Task,
    patches: Vec<(String, Patch)>,
) -> Result<()> {
    let tx = db.transaction().map_err(|_| "io")?;
    let body = seal(task, &domain(project, &task.id, ""))?;
    tx.execute(
        "INSERT INTO reviews VALUES(?1,?2,?3,?4)",
        params![task.id, project.scope, task.started_at, body],
    )
    .map_err(|_| "io")?;
    for (path, p) in patches {
        let body = seal(&p, &domain(project, &task.id, &path))?;
        tx.execute(
            "INSERT INTO patches VALUES(?1,?2,?3)",
            params![task.id, name(&path), body],
        )
        .map_err(|_| "io")?;
    }
    tx.execute("DELETE FROM reviews WHERE id IN
        (SELECT id FROM reviews WHERE scope=?1 ORDER BY started DESC,rowid DESC LIMIT -1 OFFSET 50)",
        [&project.scope]).map_err(|_|"io")?;
    tx.commit().map_err(|_| "io")
}

pub(super) fn list(db: &Connection, project: &Project) -> Result<Vec<Task>> {
    let mut stmt = db
        .prepare(
            "SELECT id,body FROM reviews WHERE scope=?1 ORDER BY started DESC,rowid DESC LIMIT 50",
        )
        .map_err(|_| "io")?;
    let mut rows = stmt.query([&project.scope]).map_err(|_| "io")?;
    let mut result = vec![];
    while let Some(row) = rows.next().map_err(|_| "io")? {
        let id: String = row.get(0).map_err(|_| "io")?;
        let bytes: Vec<u8> = row.get(1).map_err(|_| "io")?;
        result.push(unseal(&bytes, &domain(project, &id, ""))?);
    }
    Ok(result)
}

pub(super) fn patch(db: &Connection, project: &Project, id: &str, path: &str) -> Result<Patch> {
    if !disk::allowed(path) {
        return Err("unavailable");
    }
    let body: Vec<u8> = db
        .query_row(
            "SELECT p.body FROM patches p JOIN reviews r ON p.id=r.id
        WHERE r.scope=?1 AND r.id=?2 AND p.name=?3",
            params![project.scope, id, name(path)],
            |row| row.get(0),
        )
        .map_err(|_| "unavailable")?;
    unseal(&body, &domain(project, id, path))
}

pub(super) fn decide(
    db: &mut Connection,
    project: &Project,
    id: &str,
    path: &str,
    decision: &str,
) -> Result<()> {
    if !matches!(decision, "kept" | "undone") || !disk::allowed(path) {
        return Err("unavailable");
    }
    let active = ACTIVE.lock();
    if active.values().any(|a| overlaps(&project.root, &a.root)) {
        return Err("busy");
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "io")?;
    let key = domain(project, id, "");
    let mut task = load_task(&tx, project, id, &key)?;
    let file = task
        .files
        .iter_mut()
        .find(|f| f.path == path)
        .ok_or("stale")?;
    if file.decision != "pending" {
        return Err("stale");
    }
    if decision == "undone" && file.reason.is_some() {
        return Err("unavailable");
    }
    file.decision = decision.into();
    update_task(&tx, &task, &key)?;
    if decision == "undone" {
        let p = patch(&tx, project, id, path)?;
        let restore = disk::prepare(&project.root, &project.root_id, path, &p)?;
        return disk::apply(vec![restore], || tx.commit().map_err(|_| "io"));
    }
    tx.commit().map_err(|_| "io")
}

fn load_task(tx: &Connection, project: &Project, id: &str, key: &str) -> Result<Task> {
    let body: Vec<u8> = tx
        .query_row(
            "SELECT body FROM reviews WHERE scope=?1 AND id=?2",
            params![project.scope, id],
            |row| row.get(0),
        )
        .map_err(|_| "stale")?;
    unseal(&body, key)
}

fn update_task(tx: &Connection, task: &Task, key: &str) -> Result<()> {
    tx.execute(
        "UPDATE reviews SET body=?1 WHERE id=?2",
        params![seal(task, key)?, task.id],
    )
    .map_err(|_| "io")?;
    Ok(())
}

/// Return ALL conflicting paths without writing any file. Preview and
/// confirmation re-run the same checks against the current project and
/// encrypted record. The caller cannot supply a patch or a destination.
pub(super) fn checkpoint(
    db: &mut Connection,
    project: &Project,
    id: &str,
    paths: &[String],
    apply: bool,
) -> Result<Vec<String>> {
    let mut unique = std::collections::HashSet::new();
    if paths.is_empty()
        || paths.len() > MAX_FILES
        || paths
            .iter()
            .any(|p| !disk::allowed(p) || !unique.insert(p.to_lowercase()))
    {
        return Err("unavailable");
    }
    let active = ACTIVE.lock();
    if active.values().any(|a| overlaps(&project.root, &a.root)) {
        return Err("busy");
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "io")?;
    let key = domain(project, id, "");
    let mut task = load_task(&tx, project, id, &key)?;
    if task.status != "completed" {
        return Err("unavailable");
    }
    let mut conflicts = Vec::new();
    let mut restores = Vec::new();
    for path in paths {
        let Some(file) = task
            .files
            .iter_mut()
            .find(|f| f.path == *path && f.decision == "pending" && f.reason.is_none())
        else {
            conflicts.push(path.clone());
            continue;
        };
        let prepared = patch(&tx, project, id, path)
            .and_then(|p| disk::prepare(&project.root, &project.root_id, path, &p));
        match prepared {
            Ok(item) => {
                file.decision = "undone".into();
                restores.push(item);
            }
            Err(_) => conflicts.push(path.clone()),
        }
    }
    if apply && conflicts.is_empty() {
        update_task(&tx, &task, &key)?;
        disk::apply(restores, || tx.commit().map_err(|_| "io"))?;
    }
    Ok(conflicts)
}
