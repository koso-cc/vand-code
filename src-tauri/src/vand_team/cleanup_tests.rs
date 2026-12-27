use super::*;
use crate::db::Db;
use std::cell::Cell;

const A: &str = "vand-0000000000000001";
const B: &str = "vand-0000000000000002";
const EMAIL: &str = "test@example.invalid";
const RUN: &str = "00000000-0000-4000-8000-000000000001";
const OTHER: &str = "00000000-0000-4000-8000-000000000002";

struct Fixture {
    db: Db,
    root: PathBuf,
    base: Oid,
    sandbox: Scratch,
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Fixture {
    fn new() -> Self {
        let sandbox =
            std::env::temp_dir().join(format!("vand-team-cleanup-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&sandbox).unwrap();
        let sandbox =
            PathBuf::from(crate::vand_team::plain_path(&sandbox.canonicalize().unwrap()).unwrap());
        let root = sandbox.join("project");
        let repo = Repository::init(&root).unwrap();
        repo.set_head("refs/heads/main").unwrap();
        repo.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        fs::write(root.join(".gitignore"), "*.ignored\n").unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/file"), "tracked\n").unwrap();
        let mut index = repo.index().unwrap();
        for path in [".gitignore", "nested/file"] {
            index.add_path(Path::new(path)).unwrap();
        }
        index.write().unwrap();
        let sig = git2::Signature::now("test", EMAIL).unwrap();
        let base = repo
            .commit(
                Some("HEAD"),
                &sig,
                &sig,
                "base",
                &repo.find_tree(index.write_tree().unwrap()).unwrap(),
                &[],
            )
            .unwrap();
        let db = Db::open_at(&sandbox.join("test.db")).unwrap();
        db.0.lock()
            .execute(
                "INSERT INTO workspaces(id,path,name) VALUES('main',?1,'main')",
                [root.to_str().unwrap()],
            )
            .unwrap();
        for branch in [A, B] {
            let tree =
                crate::vand_team::checkout(&root, &sandbox, &base.to_string(), branch).unwrap();
            assert_eq!(tree.issue, None, "{tree:?}");
            let meta = serde_json::json!({"worktree": {"branch": branch, "baseRef": base.to_string(), "vandRun": RUN, "vandOwner": EMAIL}});
            db.0.lock().execute("INSERT INTO workspaces(id,path,name,kind,parent_id,meta) VALUES(?1,?2,?1,'worktree','main',?3)",
                params![branch, tree.path, meta.to_string()]).unwrap();
        }
        Self {
            sandbox: Scratch(sandbox),
            root,
            db,
            base,
        }
    }

    fn tree(&self, branch: &str) -> PathBuf {
        self.sandbox.0.join("worktrees").join(branch)
    }
    fn repo(&self) -> Repository {
        Repository::open(&self.root).unwrap()
    }
    fn exists(&self, branch: &str) -> bool {
        self.db
            .read()
            .query_row("SELECT 1 FROM workspaces WHERE id=?1", [branch], |row| {
                row.get::<_, i32>(0)
            })
            .is_ok()
    }
    fn cleanup(&self, branches: &[&str], busy: impl Fn() -> bool) -> Result<CleanupReport> {
        run(
            &self.db,
            &self.root,
            &self.sandbox.0,
            EMAIL,
            &self.base.to_string(),
            RUN,
            &branches.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            busy,
        )
    }
    fn assert_preserved(&self, branch: &str) {
        let repo = self.repo();
        assert!(self.tree(branch).is_dir());
        assert!(repo.find_worktree(branch).is_ok());
        assert!(repo.find_branch(branch, BranchType::Local).is_ok());
        assert!(self.exists(branch));
    }
}

#[test]
fn dirty_or_ignored_member_blocks_entire_batch() {
    let fixture = Fixture::new();
    let target = fixture.tree(B);
    for (name, reason) in [
        ("nested/file", "cleanupDirty"),
        ("draft", "cleanupDirty"),
        ("local.ignored", "cleanupIgnored"),
    ] {
        let path = target.join(name);
        fs::write(&path, "retain local output\n").unwrap();
        let report = fixture.cleanup(&[A, B], || false).unwrap();
        assert!(report.removed.is_empty(), "{report:?}");
        assert_eq!(
            (
                report.issues[0].branch.as_str(),
                report.issues[0].reason,
                report.issues[0].stage
            ),
            (B, reason, "preflight")
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "retain local output\n");
        fixture.assert_preserved(A);
        fixture.assert_preserved(B);
        if name == "nested/file" {
            fs::write(&path, "tracked\n").unwrap();
        } else {
            fs::remove_file(path).unwrap();
        }
    }
    fs::write(target.join("staged"), "pending index\n").unwrap();
    let child = Repository::open(&target).unwrap();
    let mut index = child.index().unwrap();
    index.add_path(Path::new("staged")).unwrap();
    index.write().unwrap();
    assert_eq!(
        fixture.cleanup(&[A, B], || false).unwrap().issues[0].reason,
        "cleanupDirty"
    );
    fixture.assert_preserved(A);
}

#[test]
fn different_run_locked_and_repurposed_tree_stay_registered() {
    let fixture = Fixture::new();
    fixture
        .db
        .0
        .lock()
        .execute(
            "UPDATE workspaces SET meta=json_set(meta,'$.worktree.vandRun',?1) WHERE id=?2",
            params![OTHER, B],
        )
        .unwrap();
    assert_eq!(
        fixture.cleanup(&[A, B], || false).unwrap().issues[0].reason,
        "cleanupMismatch"
    );
    fixture
        .db
        .0
        .lock()
        .execute(
            "UPDATE workspaces SET meta=json_set(meta,'$.worktree.vandRun',?1) WHERE id=?2",
            params![RUN, B],
        )
        .unwrap();
    let repo = fixture.repo();
    let worktree = repo.find_worktree(B).unwrap();
    worktree.lock(Some("busy")).unwrap();
    assert_eq!(
        fixture.cleanup(&[A, B], || false).unwrap().issues[0].reason,
        "cleanupBusy"
    );
    worktree.unlock().unwrap();
    let other = fixture.tree(B).with_extension("moved");
    fs::rename(fixture.tree(B), &other).unwrap();
    fs::create_dir(fixture.tree(B)).unwrap();
    fs::write(fixture.tree(B).join("keep"), "unrelated").unwrap();
    assert_eq!(
        fixture.cleanup(&[A, B], || false).unwrap().issues[0].reason,
        "cleanupMismatch"
    );
    assert_eq!(
        fs::read_to_string(fixture.tree(B).join("keep")).unwrap(),
        "unrelated"
    );
    fixture.assert_preserved(A);
    assert!(fixture.exists(B));
}

#[test]
fn unique_commits_are_preserved_until_current_project_branch_contains_them() {
    let fixture = Fixture::new();
    let child = Repository::open(fixture.tree(B)).unwrap();
    let base = child.find_commit(fixture.base).unwrap();
    let sig = git2::Signature::now("test", EMAIL).unwrap();
    let unique = child
        .commit(
            Some("HEAD"),
            &sig,
            &sig,
            "unique",
            &base.tree().unwrap(),
            &[&base],
        )
        .unwrap();
    let report = fixture.cleanup(&[A, B], || false).unwrap();
    assert!(report.removed.is_empty());
    assert_eq!(report.issues[0].reason, "cleanupUnmerged");
    fixture.assert_preserved(A);
    fixture.assert_preserved(B);
    let repo = fixture.repo();
    repo.find_reference("refs/heads/main")
        .unwrap()
        .set_target(unique, "integrate")
        .unwrap();
    let report = fixture.cleanup(&[A, B], || false).unwrap();
    assert!(report.issues.is_empty(), "{report:?}");
    assert_eq!(report.removed, [A, B]);
    assert_eq!(repo.head().unwrap().target(), Some(unique));
    for branch in [A, B] {
        assert!(!fixture.tree(branch).exists());
        assert!(repo.find_worktree(branch).is_err());
        assert!(repo.find_branch(branch, BranchType::Local).is_err());
        assert!(!fixture.exists(branch));
    }
    assert_eq!(
        fs::read_to_string(fixture.root.join("nested/file")).unwrap(),
        "tracked\n"
    );
}

#[test]
fn recheck_reports_completed_members_before_a_late_blocker() {
    let fixture = Fixture::new();
    let calls = Cell::new(0);
    let report = fixture
        .cleanup(&[A, B], || {
            calls.set(calls.get() + 1);
            calls.get() >= 3
        })
        .unwrap();
    assert_eq!(report.removed, [A], "{report:?}");
    assert_eq!(
        (
            report.issues[0].branch.as_str(),
            report.issues[0].reason,
            report.issues[0].stage
        ),
        (B, "cleanupBusy", "recheck")
    );
    assert!(!fixture.exists(A));
    fixture.assert_preserved(B);
}

#[test]
fn a_commit_reachable_only_from_the_reflog_blocks_cleanup() {
    let fixture = Fixture::new();
    let child = Repository::open(fixture.tree(B)).unwrap();
    let base = child.find_commit(fixture.base).unwrap();
    let sig = git2::Signature::now("test", EMAIL).unwrap();
    child
        .commit(
            Some("HEAD"),
            &sig,
            &sig,
            "later reset",
            &base.tree().unwrap(),
            &[&base],
        )
        .unwrap();
    child
        .head()
        .unwrap()
        .set_target(fixture.base, "restore original tip")
        .unwrap();
    let report = fixture.cleanup(&[A, B], || false).unwrap();
    assert!(report.removed.is_empty(), "{report:?}");
    assert_eq!(report.issues[0].reason, "cleanupUnmerged");
    fixture.assert_preserved(A);
    fixture.assert_preserved(B);
}

#[cfg(windows)]
#[test]
fn open_handle_denies_deletion_for_the_entire_batch() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let fixture = Fixture::new();
    let _open = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(fixture.tree(B).join("nested/file"))
        .unwrap();
    let report = fixture.cleanup(&[A, B], || false).unwrap();
    assert!(report.removed.is_empty(), "{report:?}");
    assert_eq!(report.issues[0].reason, "cleanupBusy");
    fixture.assert_preserved(A);
    fixture.assert_preserved(B);
}

#[test]
fn parked_git_state_is_not_recursively_removed() {
    let fixture = Fixture::new();
    let child = Repository::open(fixture.tree(B)).unwrap();
    fs::write(
        child.path().join("private-backup"),
        "unverified git metadata",
    )
    .unwrap();
    let report = fixture.cleanup(&[A, B], || false).unwrap();
    assert!(report.removed.is_empty(), "{report:?}");
    assert_eq!(report.issues[0].reason, "cleanupUnsupported");
    assert!(child.path().join("private-backup").exists());
    fixture.assert_preserved(A);
    fixture.assert_preserved(B);
}

#[test]
fn registration_failure_is_reported_before_deleting_the_checkout() {
    let fixture = Fixture::new();
    fixture
        .db
        .0
        .lock()
        .execute_batch(
            "CREATE TRIGGER deny_cleanup BEFORE DELETE ON workspaces
         WHEN OLD.kind='worktree' BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
        )
        .unwrap();
    let report = fixture.cleanup(&[A, B], || false).unwrap();
    assert!(report.removed.is_empty(), "{report:?}");
    assert_eq!(report.issues[0].reason, "cleanupRegistry");
    assert_eq!(report.issues[0].stage, "recheck");
    fixture.assert_preserved(A);
    fixture.assert_preserved(B);
}
