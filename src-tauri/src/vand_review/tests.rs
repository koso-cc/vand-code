use super::*;
use rusqlite::Connection;
use serde_json::json;
use std::fs;

struct Env(PathBuf);
impl Env {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("vand-review-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn project(&self) -> Project {
        Project::open(&self.0, "test@example.invalid").unwrap()
    }
    fn start(&self) -> Capture {
        let mut capture = Capture::new(self.project(), "thread-one", "sample-model");
        capture.terminal(Some("completed"));
        capture
    }
    fn db(&self) -> Connection {
        let db = Connection::open(self.0.join("test.db")).unwrap();
        journal::init(&db).unwrap();
        db
    }
}
impl Drop for Env {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
const ORIGINAL: &str = "user\r\noriginal\r\nend";
const FINAL: &str = "user\r\nsecond\r\nend\r\n";
const HUNKS:&str="@@ -1,3 +1,3 @@\n user\r\n-original\r\n-end\n\\ No newline at end of file\n+second\r\n+end\r\n";
fn block(path: &str, old: &str, new: &str, diff: &str) -> String {
    format!("diff --git a/{path} b/{path}\nindex {old}..{new}\n--- a/{path}\n+++ b/{path}\n{diff}")
}
fn fixture(env: &Env) -> Capture {
    let mut turn = env.start();
    let p = env.0.join("one.txt");
    fs::write(&p, ORIGINAL).unwrap();
    let a = "foo/中文 name.txt";
    fs::create_dir(env.0.join("foo")).unwrap();
    fs::write(env.0.join(a), "hello\n").unwrap();
    fs::write(&p, FINAL).unwrap();
    turn.receipt(&json!({"status":"completed","changes":[
        {"path":p,"kind":{"type":"update","move_path":null},"diff":HUNKS.replace("second","new")},
        {"path":a,"kind":{"type":"add"},"diff":"hello\n"},
        {"path":"old.txt","kind":{"type":"delete"},"diff":"delete me\n"}
    ]}));
    turn.receipt(&json!({"status":"completed","changes":[
        {"path":p,"kind":{"type":"update"},"diff":"@@ -1,3 +1,3 @@\n user\r\n-new\r\n+second\r\n end\r\n"}]}));
    let zero = "0".repeat(40);
    turn.aggregate(Some(
        &[
            block(
                "one.txt",
                "2b3d4ecfd088eb3b09ef44fcba55e9abf99632ec",
                "0bc2af553723ec5aaeb1bab2468e1bfc09f4d76b",
                HUNKS,
            ),
            block(
                &format!("{}/{a}", env.0.file_name().unwrap().to_string_lossy()),
                &zero,
                "ce013625030ba8dba906f756967f9e9ca394464a",
                "@@ -0,0 +1 @@\n+hello\n",
            ),
            block(
                "old.txt",
                "2d030d7bc1bbfbdee332aaf691447b30cdea375b",
                &zero,
                "@@ -1 +0,0 @@\n-delete me\n",
            ),
        ]
        .join(""),
    ));
    turn
}
fn save(mut turn: Capture, db: &mut Connection) -> String {
    let patches = turn.summarize(false, false);
    journal::save(db, &turn.project, &turn.task, patches).unwrap();
    turn.task.id.clone()
}

#[test]
fn round_trip_dirty_text_added_deleted_restart_and_repeated_undo() {
    let env = Env::new();
    let project = env.project();
    let id = save(fixture(&env), &mut env.db());
    let mut db = env.db();
    let task = journal::list(&db, &project).unwrap().remove(0);
    assert!(!task.partial);
    assert_eq!(task.files.len(), 3);
    let patch = journal::patch(&db, &project, &id, "one.txt").unwrap();
    assert!(patch.display("one.txt").ends_with(HUNKS));
    assert_eq!(patch.counts(), (2, 2));
    for name in ["one.txt", "old.txt", "foo/中文 name.txt"] {
        journal::decide(&mut db, &project, &id, name, "undone").unwrap();
        assert_eq!(
            journal::decide(&mut db, &project, &id, name, "undone"),
            Err("stale")
        );
    }
    assert_eq!(
        fs::read(env.0.join("one.txt")).unwrap(),
        ORIGINAL.as_bytes()
    );
    assert_eq!(fs::read(env.0.join("old.txt")).unwrap(), b"delete me\n");
    assert!(!env.0.join("foo/中文 name.txt").exists());
    assert!(journal::list(&db, &project).unwrap()[0]
        .files
        .iter()
        .all(|f| f.decision == "undone"));
    assert!(
        !String::from_utf8_lossy(&fs::read(env.0.join("test.db")).unwrap()).contains("original")
    );
}

#[test]
fn later_edits_recreated_deleted_and_replaced_files_are_preserved() {
    let env = Env::new();
    let mut db = env.db();
    let project = env.project();
    let id = save(fixture(&env), &mut db);
    fs::rename(env.0.join("one.txt"), env.0.join("moved.txt")).unwrap();
    for (name, text) in [
        ("one.txt", FINAL),
        ("old.txt", "new contents"),
        ("foo/中文 name.txt", "another change"),
    ] {
        fs::write(env.0.join(name), text).unwrap();
        assert_eq!(
            journal::decide(&mut db, &project, &id, name, "undone"),
            Err("changed")
        );
        assert_eq!(fs::read_to_string(env.0.join(name)).unwrap(), text);
    }
    let next = env.start();
    assert_eq!(
        journal::decide(&mut db, &project, &id, "one.txt", "kept"),
        Err("busy")
    );
    drop(next);
    journal::decide(&mut db, &project, &id, "one.txt", "kept").unwrap();
    assert_eq!(
        journal::decide(&mut db, &project, &id, "one.txt", "undone"),
        Err("stale")
    );
    assert_eq!(fs::read_to_string(env.0.join("one.txt")).unwrap(), FINAL);
}

#[test]
fn rejects_unsafe_paths_hardlinks_missing_and_ambiguous_receipts() {
    let env = Env::new();
    let mut db = env.db();
    let project = env.project();
    for bad in [
        "../oops",
        "..\\oops",
        "/tmp/test",
        "C:/tmp/test",
        "x/./x",
        "nul.txt",
        ".git/index",
        "sub/.env.local",
        "x::stream",
        "a.json. ",
        "test//name",
    ] {
        assert!(!disk::allowed(bad), "{bad}");
    }
    let mut turn = fixture(&env);
    turn.changes.get_mut("one.txt").unwrap().pop();
    let id = save(turn, &mut db);
    assert_eq!(
        journal::decide(&mut db, &project, &id, "one.txt", "undone"),
        Err("unavailable")
    );
    let a = env.0.join("foo/中文 name.txt");
    fs::hard_link(&a, env.0.join("test-link")).unwrap();
    assert_eq!(
        journal::decide(&mut db, &project, &id, "foo/中文 name.txt", "undone"),
        Err("unavailable")
    );
    assert!(a.exists());
    assert_eq!(
        journal::decide(&mut db, &project, &id, "../oops", "undone"),
        Err("unavailable")
    );
}

#[test]
fn concurrent_interrupted_and_foreign_projects_never_restore() {
    let env = Env::new();
    let other = Env::new();
    let mut db = env.db();
    let turn = fixture(&env);
    let mut second = env.start();
    drop(second.summarize(false, true));
    assert_eq!(second.task.status, "interrupted");
    drop(second);
    let id = save(turn, &mut db);
    assert!(journal::list(&db, &env.project()).unwrap()[0]
        .files
        .iter()
        .all(|f| f.reason.as_deref() == Some("concurrent")));
    for project in [
        other.project(),
        Project::open(&env.0, "someone-else").unwrap(),
    ] {
        assert!(journal::list(&db, &project).unwrap().is_empty());
        assert!(journal::patch(&db, &project, &id, "one.txt").is_err());
        assert_eq!(
            journal::decide(&mut db, &project, &id, "one.txt", "undone"),
            Err("stale")
        );
    }
    assert_eq!(
        journal::decide(&mut db, &env.project(), &id, "one.txt", "undone"),
        Err("unavailable")
    );
}

#[test]
fn changed_mid_turn_and_failed_turns_are_view_only() {
    let env = Env::new();
    let mut turn = fixture(&env);
    fs::write(env.0.join("one.txt"), "later human version").unwrap();
    turn.summarize(false, false);
    let row = turn
        .task
        .files
        .iter()
        .find(|f| f.path == "one.txt")
        .unwrap();
    assert_eq!(row.reason.as_deref(), Some("unverified"));
    let other = Env::new();
    let mut failed = fixture(&other);
    failed.summarize(true, false);
    assert_eq!(failed.task.status, "failed");
    assert!(failed.task.files.iter().all(|file| file.reason.is_some()));
}

#[test]
fn retention_scoped_to_one_project_and_prunes_encrypted_patches() {
    let env = Env::new();
    let other = Env::new();
    let mut db = env.db();
    let first = save(fixture(&env), &mut db);
    save(other.start(), &mut db);
    for _ in 0..50 {
        save(env.start(), &mut db);
    }
    let tasks = journal::list(&db, &env.project()).unwrap();
    assert_eq!(tasks.len(), 50);
    assert!(!tasks.iter().any(|t| t.id == first));
    assert_eq!(journal::list(&db, &other.project()).unwrap().len(), 1);
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM patches", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn replaced_parent_and_exclusively_held_files_do_not_restore() {
    let env = Env::new();
    let mut db = env.db();
    let p = env.project();
    let id = save(fixture(&env), &mut db);
    let foo = env.0.join("foo");
    fs::rename(&foo, env.0.join("previous")).unwrap();
    fs::create_dir(&foo).unwrap();
    fs::write(foo.join("中文 name.txt"), "hello\n").unwrap();
    assert_eq!(
        journal::decide(&mut db, &p, &id, "foo/中文 name.txt", "undone"),
        Err("changed")
    );
    assert!(foo.join("中文 name.txt").exists());
    let leaf = env.0.join("one.txt");
    let held = fs::File::open(&leaf).unwrap();
    assert_eq!(
        journal::decide(&mut db, &p, &id, "one.txt", "undone"),
        Err("changed")
    );
    drop(held);
    assert_eq!(fs::read_to_string(&leaf).unwrap(), FINAL);
    journal::decide(&mut db, &p, &id, "one.txt", "undone").unwrap();
    assert_eq!(fs::read_to_string(&leaf).unwrap(), ORIGINAL);
}

fn paths() -> Vec<String> {
    ["one.txt", "foo/中文 name.txt", "old.txt"]
        .map(String::from)
        .to_vec()
}

#[test]
fn checkpoint_preview_is_read_only_and_subset_survives_restart() {
    let env = Env::new();
    let p = env.project();
    let id = save(fixture(&env), &mut env.db());
    let files = paths();
    assert!(journal::checkpoint(&mut env.db(), &p, &id, &files, false)
        .unwrap()
        .is_empty());
    assert_eq!(fs::read_to_string(env.0.join("one.txt")).unwrap(), FINAL);
    assert!(env.0.join(&files[1]).exists());
    assert!(!env.0.join(&files[2]).exists());
    assert!(
        journal::checkpoint(&mut env.db(), &p, &id, &files[..2], true)
            .unwrap()
            .is_empty()
    );
    assert_eq!(fs::read_to_string(env.0.join("one.txt")).unwrap(), ORIGINAL);
    assert!(!env.0.join(&files[1]).exists());
    assert!(!env.0.join(&files[2]).exists());
    assert_eq!(
        journal::checkpoint(&mut env.db(), &p, &id, &files, true).unwrap(),
        files[..2]
    );
    let task = journal::list(&env.db(), &p).unwrap().remove(0);
    assert_eq!(
        task.files.iter().filter(|f| f.decision == "undone").count(),
        2
    );
    journal::decide(&mut env.db(), &p, &id, &files[2], "undone").unwrap();
    assert_eq!(
        fs::read_to_string(env.0.join("old.txt")).unwrap(),
        "delete me\n"
    );
}

#[test]
fn checkpoint_rechecks_after_preview_and_reports_all_conflicts() {
    let env = Env::new();
    let p = env.project();
    let id = save(fixture(&env), &mut env.db());
    let files = paths();
    assert!(journal::checkpoint(&mut env.db(), &p, &id, &files, false)
        .unwrap()
        .is_empty());
    for path in &files[1..] {
        fs::write(env.0.join(path), "manual").unwrap();
    }
    assert_eq!(
        journal::checkpoint(&mut env.db(), &p, &id, &files, true).unwrap(),
        files[1..]
    );
    assert_eq!(fs::read_to_string(env.0.join("one.txt")).unwrap(), FINAL);
    for path in &files[1..] {
        assert_eq!(fs::read_to_string(env.0.join(path)).unwrap(), "manual");
    }
    assert!(journal::list(&env.db(), &p).unwrap()[0]
        .files
        .iter()
        .all(|f| f.decision == "pending"));
}

#[test]
fn checkpoint_refuses_ambiguous_foreign_active_and_kept_files() {
    let env = Env::new();
    let p = env.project();
    let id = save(fixture(&env), &mut env.db());
    let files = paths();
    for bad in [
        vec![],
        vec!["../bad".to_owned()],
        vec!["one.txt".into(), "ONE.txt".into()],
        vec!["a".into(); 101],
    ] {
        assert_eq!(
            journal::checkpoint(&mut env.db(), &p, &id, &bad, true),
            Err("unavailable")
        );
    }
    let other = Project::open(&env.0, "someone-else").unwrap();
    assert_eq!(
        journal::checkpoint(&mut env.db(), &other, &id, &files, true),
        Err("stale")
    );
    let busy = env.start();
    assert_eq!(
        journal::checkpoint(&mut env.db(), &p, &id, &files, true),
        Err("busy")
    );
    drop(busy);
    journal::decide(&mut env.db(), &p, &id, "one.txt", "kept").unwrap();
    assert_eq!(
        journal::checkpoint(&mut env.db(), &p, &id, &files, true).unwrap(),
        files[..1]
    );
    assert!(env.0.join(&files[1]).exists());
}

#[test]
fn checkpoint_compensates_failed_commit_and_late_create_without_overwrite() {
    for race in [true, false] {
        let env = Env::new();
        let p = env.project();
        let id = save(fixture(&env), &mut env.db());
        let files = paths();
        let targets = files
            .iter()
            .map(|s| {
                let patch = journal::patch(&env.db(), &p, &id, s).unwrap();
                disk::prepare(&p.root, &p.root_id, s, &patch).unwrap()
            })
            .collect();
        if race {
            fs::write(env.0.join("old.txt"), "raced").unwrap();
        }
        assert_eq!(
            disk::apply(targets, || Err("io")),
            Err(if race { "changed" } else { "io" })
        );
        assert_eq!(fs::read_to_string(env.0.join(&files[0])).unwrap(), FINAL);
        assert_eq!(
            fs::read_to_string(env.0.join(&files[1])).unwrap(),
            "hello\n"
        );
        if race {
            assert_eq!(fs::read_to_string(env.0.join(&files[2])).unwrap(), "raced");
        } else {
            assert!(!env.0.join(&files[2]).exists());
            assert!(journal::checkpoint(&mut env.db(), &p, &id, &files, true)
                .unwrap()
                .is_empty());
            assert_eq!(
                fs::read_to_string(env.0.join(&files[2])).unwrap(),
                "delete me\n"
            );
        }
    }
}
