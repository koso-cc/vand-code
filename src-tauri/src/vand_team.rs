//! Explicitly confirmed, local-only VAND collaboration. The general-purpose
//! worktree command can fetch a remote, run checkout hooks and configure push.
//! Here libgit2 checks out one pinned commit and never invokes a shell.
use git2::{Repository, WorktreeAddOptions};
use serde::Serialize;
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Debug, Serialize)]
pub(crate) struct Base {
    commit: String,
    directory: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct Tree {
    branch: String,
    path: String,
    // Checkout can leave Git metadata, and registration can fail after checkout.
    // Report the possible location without deleting or reusing anything there.
    issue: Option<&'static str>,
}

fn plain_path(path: &Path) -> Result<String> {
    let raw = path.to_str().ok_or("location")?;
    #[cfg(windows)]
    let raw = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    Ok(raw.replace('\\', "/").trim_end_matches('/').to_owned())
}

fn local(path: &Path) -> Result<()> {
    let name = plain_path(path)?;
    if !path.is_absolute()
        || name.starts_with("//")
        || (cfg!(windows) && name.as_bytes().get(1..3) != Some(b":/"))
    {
        return Err("location");
    }
    let real = path.canonicalize().map_err(|_| "location")?;
    if !plain_path(&real)?.eq_ignore_ascii_case(&name) {
        return Err("location");
    }
    Ok(())
}

fn inspect(root: &Path, home: &Path) -> Result<(Repository, Base)> {
    local(root)?;
    local(home)?;
    let repo = Repository::open(root).map_err(|_| "repository")?;
    if repo.is_bare()
        || repo.is_worktree()
        || !root.join(".git").is_dir()
        || repo.workdir().and_then(|p| p.canonicalize().ok()) != root.canonicalize().ok()
        || repo.path().canonicalize().ok() != root.join(".git").canonicalize().ok()
    {
        return Err("repository");
    }
    local(&root.join(".git"))?;
    let directory = home.join("worktrees");
    let dest = plain_path(&directory)?.to_lowercase() + "/";
    let src = plain_path(root)?.to_lowercase() + "/";
    if dest.starts_with(&src) || src.starts_with(&dest) {
        return Err("location");
    }
    let commit = repo
        .head()
        .and_then(|r| r.peel_to_commit())
        .map_err(|_| "noCommit")?
        .id()
        .to_string();
    Ok((
        repo,
        Base {
            commit,
            directory: directory.to_str().ok_or("location")?.to_owned(),
        },
    ))
}

fn checkout(root: &Path, home: &Path, expected: &str, name: &str) -> Result<Tree> {
    let (repo, base) = inspect(root, home)?;
    if base.commit != expected {
        return Err("changed");
    }
    let directory = PathBuf::from(base.directory);
    if !directory.exists() {
        std::fs::create_dir(&directory).map_err(|_| "location")?;
    }
    local(&directory)?;
    let target = directory.join(name);
    if !matches!(target.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Err("occupied");
    }
    let commit = repo
        .find_commit(git2::Oid::from_str(expected).map_err(|_| "changed")?)
        .map_err(|_| "changed")?;
    let branch = repo.branch(name, &commit, false).map_err(|_| "branch")?;
    let mut options = WorktreeAddOptions::new();
    options.reference(Some(branch.get()));
    let mut tree = Tree {
        branch: name.to_owned(),
        path: target.to_str().ok_or("location")?.to_owned(),
        issue: Some("checkout"),
    };
    let Ok(wt) = repo.worktree(name, &target, Some(&options)) else {
        return Ok(tree);
    };
    if wt.validate().is_err() || local(&target).is_err() {
        return Ok(tree);
    }
    if let Ok(child) = Repository::open(&target) {
        if child.is_worktree()
            && child.head().is_ok_and(|head| {
                head.shorthand() == Some(name) && head.target() == Some(commit.id())
            })
        {
            tree.issue = None;
        }
    }
    Ok(tree)
}

fn authorize(email: &str) -> Result<()> {
    let profile = crate::vand::vand_profile()
        .map_err(|_| "account")?
        .ok_or("account")?;
    if profile.email != email {
        return Err("account");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn vand_team_base(workspace: String, email: String) -> Result<Base> {
    tokio::task::spawn_blocking(move || {
        authorize(&email)?;
        inspect(Path::new(&workspace), &crate::paths::app_home()).map(|(_, base)| base)
    })
    .await
    .map_err(|_| "repository")?
}

#[tauri::command]
pub(crate) async fn vand_team_tree(
    state: tauri::State<'_, crate::AppState>,
    workspace: String,
    email: String,
    commit: String,
) -> Result<Tree> {
    let db = state.db.clone();
    let sink = state.sink.clone();
    tokio::task::spawn_blocking(move || {
        authorize(&email)?;
        let parent: String = db.read().query_row(
            "SELECT id FROM workspaces WHERE path=?1 AND kind IS NULL AND (meta IS NULL OR json_type(meta,'$.wsl') IS NULL)",
            [&workspace], |row| row.get(0)
        ).map_err(|_| "repository")?;
        let branch = format!("vand-{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);
        let mut tree = checkout(Path::new(&workspace), &crate::paths::app_home(), &commit, &branch)?;
        if tree.issue.is_none() {
            let meta = serde_json::json!({"worktree": {"branch": branch, "baseRef": commit}});
            if crate::history::reader::add_workspace_inner(
                &db, &sink, &tree.path, Some(meta), Some("worktree".into()), Some(parent)
            ).is_err() { tree.issue = Some("register"); }
        }
        Ok(tree)
    }).await.map_err(|_| "checkout")?
}

#[cfg(any(windows, unix))]
mod changes;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Preview {
    token: String,
    files: Vec<PreviewFile>,
    blocked: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct PreviewFile {
    path: String,
    kind: &'static str,
    branches: Vec<String>,
    diff: String,
    conflict: Option<&'static str>,
}

#[tauri::command]
pub(crate) async fn vand_team_preview(
    state: tauri::State<'_, crate::AppState>,
    workspace: String,
    email: String,
    commit: String,
    branches: Vec<String>,
    destination: Option<String>,
) -> Result<Preview> {
    team_changes(state, workspace, email, commit, branches, destination, None).await
}

#[tauri::command]
pub(crate) async fn vand_team_apply(
    state: tauri::State<'_, crate::AppState>,
    workspace: String,
    email: String,
    commit: String,
    branches: Vec<String>,
    destination: Option<String>,
    token: String,
) -> Result<Preview> {
    team_changes(
        state,
        workspace,
        email,
        commit,
        branches,
        destination,
        Some(token),
    )
    .await
}

fn is_vand_branch(branch: &str) -> bool {
    branch
        .strip_prefix("vand-")
        .is_some_and(|suffix| suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

#[tauri::command]
pub(crate) async fn vand_team_cleanup(
    state: tauri::State<'_, crate::AppState>,
    workspace: String,
    email: String,
    branches: Vec<String>,
) -> Result<Vec<String>> {
    if branches.is_empty() || branches.len() > 8 || branches.iter().any(|b| !is_vand_branch(b)) {
        return Err("branch");
    }
    let db = state.db.clone();
    let processes = state.processes.clone();
    tokio::task::spawn_blocking(move || {
        authorize(&email)?;
        let home = crate::paths::app_home();
        let (repo, base) = inspect(Path::new(&workspace), &home)?;
        let worktrees_dir = PathBuf::from(&base.directory);
        let parent: String = db
            .read()
            .query_row(
                "SELECT id FROM workspaces WHERE path=?1 AND kind IS NULL AND (meta IS NULL OR json_type(meta,'$.wsl') IS NULL)",
                [&workspace],
                |row| row.get(0),
            )
            .map_err(|_| "repository")?;
        if processes.active_run_count() > 0 {
            return Err("busy");
        }
        let mut cleaned = Vec::new();
        for branch in branches {
            let target = worktrees_dir.join(&branch);
            let target_str = target.to_str().ok_or("location")?;
            let registered_id: Option<String> = db
                .read()
                .query_row(
                    "SELECT id FROM workspaces WHERE path=?1 AND parent_id=?2 AND kind='worktree' AND json_extract(meta,'$.worktree.branch')=?3",
                    rusqlite::params![target_str, parent, branch],
                    |row| row.get(0),
                )
                .ok();
            if registered_id.is_none() && !target.exists() {
                continue;
            }
            if target.exists() {
                local(&target)?;
                if std::fs::remove_dir_all(&target).is_err() {
                    return Err("io");
                }
            }
            if let Ok(wt) = repo.find_worktree(&branch) {
                let mut opts = git2::WorktreePruneOptions::new();
                opts.valid(true).working_tree(true);
                let _ = wt.prune(Some(&mut opts));
            }
            if let Ok(mut git_branch) = repo.find_branch(&branch, git2::BranchType::Local) {
                let _ = git_branch.delete();
            }
            if let Some(ws_id) = registered_id {
                let _ = db
                    .0
                    .lock()
                    .execute("DELETE FROM workspaces WHERE id=?1 AND parent_id=?2 AND kind='worktree'", rusqlite::params![ws_id, parent]);
            }
            cleaned.push(branch);
        }
        Ok(cleaned)
    })
    .await
    .map_err(|_| "io")?
}

async fn team_changes(
    state: tauri::State<'_, crate::AppState>,
    workspace: String,
    email: String,
    commit: String,
    branches: Vec<String>,
    destination: Option<String>,
    token: Option<String>,
) -> Result<Preview> {
    #[cfg(any(windows, unix))]
    {
        let db = state.db.clone();
        tokio::task::spawn_blocking(move || {
            authorize(&email)?;
            let request = changes::Request {
                workspace,
                email,
                commit,
                branches,
                destination,
            };
            changes::run(&db, request, &crate::paths::app_home(), token)
        })
        .await
        .map_err(|_| "io")?
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = (
            state,
            workspace,
            email,
            commit,
            branches,
            destination,
            token,
        );
        Err("unsupported")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vand-team-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn seed(dir: &Path) -> Repository {
        let repo = Repository::init(dir).unwrap();
        std::fs::write(dir.join("tracked"), "original").unwrap();
        let mut idx = repo.index().unwrap();
        idx.add_path(Path::new("tracked")).unwrap();
        idx.write().unwrap();
        let sig = git2::Signature::now("test", "test@example.invalid").unwrap();
        repo.commit(
            Some("HEAD"),
            &sig,
            &sig,
            "base",
            &repo.find_tree(idx.write_tree().unwrap()).unwrap(),
            &[],
        )
        .unwrap();
        repo
    }

    #[test]
    fn vand_team_independent_trees_preserve_head_index_dirty_and_untracked() {
        let scratch = Scratch::new();
        let root = scratch.0.join("本地 project");
        let repo = seed(&root);
        let (_, base) = inspect(&root, &scratch.0).unwrap();
        let branch = repo.head().unwrap().name().unwrap().to_owned();
        std::fs::write(root.join("tracked"), "staged").unwrap();
        let mut idx = repo.index().unwrap();
        idx.add_path(Path::new("tracked")).unwrap();
        idx.write().unwrap();
        let index = std::fs::read(repo.path().join("index")).unwrap();
        std::fs::write(root.join("tracked"), "unsaved").unwrap();
        std::fs::write(root.join("draft"), "secret").unwrap();
        let hooks = repo.path().join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        std::fs::write(hooks.join("post-checkout"), "#!/bin/sh\ntouch hook-ran\n").unwrap();
        let first = checkout(&root, &scratch.0, &base.commit, "vand-one").unwrap();
        let second = checkout(&root, &scratch.0, &base.commit, "vand-two").unwrap();
        for tree in [&first, &second] {
            assert_eq!(tree.issue, None, "{tree:?}");
            let path = Path::new(&tree.path);
            assert_eq!(
                std::fs::read_to_string(path.join("tracked")).unwrap(),
                "original"
            );
            assert!(!path.join("draft").exists() && !path.join("hook-ran").exists());
            assert!(inspect(path, &scratch.0).is_err());
            std::fs::write(path.join("tracked"), &tree.branch).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(Path::new(&first.path).join("tracked")).unwrap(),
            "vand-one"
        );
        assert_eq!(repo.head().unwrap().name(), Some(branch.as_str()));
        assert_eq!(std::fs::read(repo.path().join("index")).unwrap(), index);
        assert_eq!(
            std::fs::read_to_string(root.join("tracked")).unwrap(),
            "unsaved"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("draft")).unwrap(),
            "secret"
        );
        assert_eq!(repo.worktrees().unwrap().len(), 2);
    }

    #[test]
    fn vand_team_rejects_unborn_head_nested_destination_drift_and_collisions() {
        let scratch = Scratch::new();
        let root = scratch.0.join("root");
        Repository::init(&root).unwrap();
        assert_eq!(inspect(&root, &scratch.0).err(), Some("noCommit"));
        let repo = seed(&root);
        let (_, base) = inspect(&root, &scratch.0).unwrap();
        assert!(inspect(&root, &root).is_err());
        assert!(inspect(&root.join(".git"), &scratch.0).is_err());
        assert_eq!(
            checkout(&root, &scratch.0, "other", "vand-new").unwrap_err(),
            "changed"
        );
        assert!(!Path::new(&base.directory).exists());
        let commit = repo.head().unwrap().peel_to_commit().unwrap();
        repo.branch("existing", &commit, false).unwrap();
        assert_eq!(
            checkout(&root, &scratch.0, &base.commit, "existing").unwrap_err(),
            "branch"
        );
        let occupied = Path::new(&base.directory).join("occupied");
        std::fs::write(&occupied, "keep").unwrap();
        assert_eq!(
            checkout(&root, &scratch.0, &base.commit, "occupied").unwrap_err(),
            "occupied"
        );
        assert_eq!(std::fs::read_to_string(occupied).unwrap(), "keep");
        assert_eq!(repo.worktrees().unwrap().len(), 0);
    }
}
