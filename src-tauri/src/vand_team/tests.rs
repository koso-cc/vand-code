use super::*;
use std::fs;

const A: &str = "vand-0000000000000001";
const B: &str = "vand-0000000000000002";
const C: &str = "vand-0000000000000003";

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Fixture {
    db: crate::db::Db,
    root: PathBuf,
    home: PathBuf,
    commit: String,
    _scratch: Scratch,
}

impl Fixture {
    fn new() -> Self {
        let scratch =
            Scratch(std::env::temp_dir().join(format!("vand-team-apply-{}", uuid::Uuid::new_v4())));
        fs::create_dir(&scratch.0).unwrap();
        let root = scratch.0.join("本地 project");
        let home = scratch.0.join("data");
        fs::create_dir(&home).unwrap();
        let db = crate::db::Db::open_at(&home.join("test.db")).unwrap();
        let repo = Repository::init(&root).unwrap();
        repo.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        let mut index = repo.index().unwrap();
        for (path, data) in [
            ("tracked.txt", "original\n"),
            ("remove.txt", "will be removed\n"),
            ("untouched.txt", "untouched\n"),
            (".gitignore", "*.ignored\n"),
        ] {
            fs::write(root.join(path), data).unwrap();
            index.add_path(Path::new(path)).unwrap();
        }
        index.write().unwrap();
        let signature = git2::Signature::now("local", "local@example.invalid").unwrap();
        let commit = repo
            .commit(
                Some("HEAD"),
                &signature,
                &signature,
                "base",
                &repo.find_tree(index.write_tree().unwrap()).unwrap(),
                &[],
            )
            .unwrap()
            .to_string();
        db.0.lock().execute(
            "INSERT INTO workspaces (id, path, name, last_opened_at) VALUES ('project', ?1, 'project', 0)",
            [root.to_str().unwrap()],
        ).unwrap();
        for branch in [A, B, C] {
            let tree = super::super::checkout(&root, &home, &commit, branch).unwrap();
            assert_eq!(tree.issue, None, "{tree:?}");
            let meta =
                serde_json::json!({"worktree": {"branch": branch, "baseRef": commit}}).to_string();
            db.0.lock()
                .execute(
                    "INSERT INTO workspaces (id, path, name, last_opened_at, kind, parent_id, meta)
                 VALUES (?1, ?2, ?1, 0, 'worktree', 'project', ?3)",
                    rusqlite::params![branch, tree.path, meta],
                )
                .unwrap();
        }
        Self {
            db,
            root,
            home,
            commit,
            _scratch: scratch,
        }
    }

    fn worktree(&self, branch: &str) -> PathBuf {
        self.home.join("worktrees").join(branch)
    }

    fn request(&self, branches: &[&str], destination: Option<&str>) -> Request {
        Request {
            workspace: self.root.to_string_lossy().into_owned(),
            email: "local@example.invalid".into(),
            commit: self.commit.clone(),
            branches: branches.iter().map(|s| (*s).to_owned()).collect(),
            destination: destination.map(str::to_owned),
        }
    }

    fn preview(&self, branches: &[&str], destination: Option<&str>) -> Result<Preview> {
        run(
            &self.db,
            self.request(branches, destination),
            &self.home,
            None,
        )
    }

    fn apply(&self, branches: &[&str], destination: Option<&str>, token: &str) -> Result<Preview> {
        run(
            &self.db,
            self.request(branches, destination),
            &self.home,
            Some(token.to_owned()),
        )
    }
}

#[test]
fn preview_apply_preserve_unrelated_changes_index_and_head() {
    let fixture = Fixture::new();
    let a = fixture.worktree(A);
    let b = fixture.worktree(B);
    fs::write(a.join("tracked.txt"), "updated\n").unwrap();
    fs::remove_file(a.join("remove.txt")).unwrap();
    fs::create_dir(a.join("nested")).unwrap();
    fs::write(a.join("nested/空.txt"), "").unwrap();
    fs::write(b.join("new.txt"), "hello\n").unwrap();
    fs::write(b.join("generated.ignored"), "ignore me\n").unwrap();
    let repo = Repository::open(&fixture.root).unwrap();
    let mut index = repo.index().unwrap();
    fs::write(fixture.root.join("untouched.txt"), "staged\n").unwrap();
    index.add_path(Path::new("untouched.txt")).unwrap();
    index.write().unwrap();
    fs::write(fixture.root.join("untouched.txt"), "dirty\n").unwrap();
    fs::write(fixture.root.join("draft.txt"), "draft\n").unwrap();
    let index_path = repo.path().join("index");
    let old_index = fs::read(&index_path).unwrap();
    let main_head = fs::read(repo.path().join("HEAD")).unwrap();

    let preview = fixture.preview(&[A, B], None).unwrap();
    assert!(!preview.blocked, "{preview:?}");
    assert_eq!(
        preview
            .files
            .iter()
            .map(|f| (f.path.as_str(), f.kind))
            .collect::<Vec<_>>(),
        [
            ("nested/空.txt", "add"),
            ("new.txt", "add"),
            ("remove.txt", "delete"),
            ("tracked.txt", "modify")
        ]
    );
    assert!(preview.files[3].diff.contains("+updated"));
    assert!(!fixture.root.join("nested").exists());
    assert_eq!(
        fs::read(fixture.root.join("tracked.txt")).unwrap(),
        b"original\n"
    );
    assert_eq!(
        fixture.apply(&[A, B], None, &preview.token).unwrap(),
        preview
    );
    assert_eq!(
        fixture.apply(&[A, B], None, &preview.token).unwrap_err(),
        "changed"
    );
    assert_eq!(
        fs::read(fixture.root.join("tracked.txt")).unwrap(),
        b"updated\n"
    );
    assert_eq!(fs::read(fixture.root.join("new.txt")).unwrap(), b"hello\n");
    assert!(fixture.root.join("nested/空.txt").is_file());
    assert!(!fixture.root.join("remove.txt").exists());
    assert!(!fixture.root.join("generated.ignored").exists());
    assert_eq!(
        fs::read(fixture.root.join("untouched.txt")).unwrap(),
        b"dirty\n"
    );
    assert_eq!(
        fs::read(fixture.root.join("draft.txt")).unwrap(),
        b"draft\n"
    );
    assert_eq!(fs::read(index_path).unwrap(), old_index);
    assert_eq!(fs::read(repo.path().join("HEAD")).unwrap(), main_head);
}

#[test]
fn divergent_sources_block_the_batch_and_identical_sources_coalesce() {
    let fixture = Fixture::new();
    let a = fixture.worktree(A);
    let b = fixture.worktree(B);
    fs::write(a.join("tracked.txt"), "first\n").unwrap();
    fs::write(b.join("tracked.txt"), "second\n").unwrap();
    fs::write(a.join("independent"), "text\n").unwrap();
    let preview = fixture.preview(&[A, B], None).unwrap();
    assert!(preview.blocked);
    let conflict = preview
        .files
        .iter()
        .find(|file| file.path == "tracked.txt")
        .unwrap();
    assert_eq!(conflict.conflict, Some("sourceConflict"));
    assert_eq!(conflict.branches, [A, B]);
    assert!(conflict.diff.contains("+first") && conflict.diff.contains("+second"));
    assert_eq!(
        fixture.apply(&[A, B], None, &preview.token).unwrap(),
        preview
    );
    assert!(!fixture.root.join("independent").exists());
    fs::write(b.join("tracked.txt"), "first\n").unwrap();
    let preview = fixture.preview(&[A, B], None).unwrap();
    assert!(!preview.blocked, "{preview:?}");
    assert_eq!(
        preview
            .files
            .iter()
            .find(|file| file.path == "tracked.txt")
            .unwrap()
            .branches,
        [A, B]
    );
}

#[test]
fn dependency_target_must_be_clean_and_remains_unstaged_after_apply() {
    let fixture = Fixture::new();
    let a = fixture.worktree(A);
    let b = fixture.worktree(B);
    fs::write(a.join("tracked.txt"), "dependency\n").unwrap();
    fs::write(b.join("untouched.txt"), "dirty\n").unwrap();
    let dirty = fixture.preview(&[A], Some(B)).unwrap();
    assert_eq!(dirty.files[0].conflict, Some("destinationDirty"));
    fs::write(b.join("untouched.txt"), "untouched\n").unwrap();
    let preview = fixture.preview(&[A], Some(B)).unwrap();
    assert!(!preview.blocked, "{preview:?}");
    let repo = Repository::open(&b).unwrap();
    let old_index = fs::read(repo.path().join("index")).unwrap();
    assert_eq!(
        fixture.apply(&[A], Some(B), &preview.token).unwrap(),
        preview
    );
    assert_eq!(fs::read(b.join("tracked.txt")).unwrap(), b"dependency\n");
    assert_eq!(
        fs::read(fixture.root.join("tracked.txt")).unwrap(),
        b"original\n"
    );
    assert_eq!(fs::read(repo.path().join("index")).unwrap(), old_index);
    assert_eq!(repo.head().unwrap().shorthand(), Some(B));
    assert_eq!(
        repo.head().unwrap().target().unwrap().to_string(),
        fixture.commit
    );
    fs::write(b.join("tracked.txt"), "downstream\n").unwrap();
    assert!(fixture.preview(&[A, B], None).unwrap().blocked);
    assert!(!fixture.preview(&[B], None).unwrap().blocked);
}

#[test]
fn stale_source_target_selection_and_unregistered_members_are_rejected() {
    let fixture = Fixture::new();
    let a = fixture.worktree(A);
    fs::write(a.join("tracked.txt"), "change one\n").unwrap();
    let preview = fixture.preview(&[A], None).unwrap();
    fs::write(a.join("tracked.txt"), "change two\n").unwrap();
    assert_eq!(
        fixture.apply(&[A], None, &preview.token).unwrap_err(),
        "changed"
    );
    let preview = fixture.preview(&[A], Some(B)).unwrap();
    assert_eq!(
        fixture.apply(&[A], Some(C), &preview.token).unwrap_err(),
        "changed"
    );
    let preview = fixture.preview(&[A, B], None).unwrap();
    assert_eq!(
        fixture.apply(&[B, A], None, &preview.token).unwrap_err(),
        "changed"
    );
    let preview = fixture.preview(&[A], None).unwrap();
    fs::write(fixture.root.join("tracked.txt"), "local\n").unwrap();
    assert_eq!(
        fixture.apply(&[A], None, &preview.token).unwrap_err(),
        "changed"
    );
    assert_eq!(
        fs::read(fixture.root.join("tracked.txt")).unwrap(),
        b"local\n"
    );
    assert_eq!(
        fixture.preview(&[A], None).unwrap().files[0].conflict,
        Some("destinationConflict")
    );
    fixture
        .db
        .0
        .lock()
        .execute("DELETE FROM workspaces WHERE id=?1", [A])
        .unwrap();
    assert_eq!(fixture.preview(&[A], None).unwrap_err(), "register");
    for invalid in [
        vec![],
        vec!["../other"],
        vec![B, B],
        vec!["vand-ABCDEF1234567890"],
    ] {
        assert_eq!(fixture.preview(&invalid, None).unwrap_err(), "branch");
    }
    assert_eq!(fixture.preview(&[B], Some(B)).unwrap_err(), "branch");
}

#[test]
fn sensitive_binary_hard_link_and_oversized_files_block_the_batch() {
    let fixture = Fixture::new();
    let a = fixture.worktree(A);
    fs::write(a.join(".env.local"), "DO_NOT_EXPOSE=secret").unwrap();
    fs::write(a.join("binary.dat"), [0x00, 0x01, 0xff]).unwrap();
    fs::write(a.join("large.txt"), vec![b'x'; MAX_FILE_BYTES + 1]).unwrap();
    fs::hard_link(fixture.root.join("untouched.txt"), a.join("linked.txt")).unwrap();
    fs::write(a.join("safe.txt"), "safe\n").unwrap();
    let preview = fixture.preview(&[A], None).unwrap();
    assert!(preview.blocked);
    for (path, reason) in [
        (".env.local", "sensitive"),
        ("binary.dat", "unsupported"),
        ("large.txt", "limit"),
        ("linked.txt", "unsupported"),
    ] {
        let file = preview.files.iter().find(|f| f.path == path).unwrap();
        assert_eq!(file.conflict, Some(reason));
        assert!(file.diff.is_empty());
    }
    fixture.apply(&[A], None, &preview.token).unwrap();
    assert!(!fixture.root.join("safe.txt").exists());
    assert_eq!(
        fs::read(fixture.root.join("untouched.txt")).unwrap(),
        b"untouched\n"
    );
}

#[test]
fn windows_paths_and_cross_member_directory_casing_are_conservative() {
    for path in [
        "../escape",
        "a/../escape",
        "/absolute",
        "directory/Foo:ads",
        "a\\escape",
        "NUL.txt",
        "a/COM¹.log",
        "PROGRA~1/something",
        "with space /file",
        "trailing.",
        "double//slash",
    ] {
        assert!(!disk::path_allowed(path), "{path}");
    }
    assert!(disk::sensitive("a/.GiT/config"));
    let fixture = Fixture::new();
    let a = fixture.worktree(A).join("Dir");
    let b = fixture.worktree(B).join("dir");
    fs::create_dir(&a).unwrap();
    fs::create_dir(&b).unwrap();
    fs::write(a.join("a.txt"), "a\n").unwrap();
    fs::write(b.join("b.txt"), "b\n").unwrap();
    let preview = fixture.preview(&[A, B], None).unwrap();
    assert_eq!(preview.files.len(), 2);
    assert!(preview
        .files
        .iter()
        .all(|f| f.conflict == Some("pathConflict")));
}

#[test]
fn rollback_restores_modified_and_deleted_files_and_removes_new_files() {
    let fixture = Fixture::new();
    let root = disk::Root::open(&fixture.root).unwrap();
    let spec: [(&str, Option<&[u8]>); 4] = [
        ("tracked.txt", Some(b"changed\n")),
        ("remove.txt", None),
        ("new/sub/one.txt", Some(b"new\n")),
        ("new/sub/two.txt", Some(b"never written\n")),
    ];
    let snapshots = spec
        .iter()
        .map(|(path, _)| disk::CheckedFile::read(&root, path).unwrap().snapshot)
        .collect::<Vec<_>>();
    let writes = spec
        .iter()
        .zip(&snapshots)
        .map(|((path, after), before)| disk::Write {
            path,
            before,
            after: *after,
        });
    let result = disk::apply(
        &root,
        writes,
        || Ok(()),
        |i| if i == 3 { Err("io") } else { Ok(()) },
    );
    assert_eq!(result, Err("io"));
    assert_eq!(
        fs::read(fixture.root.join("tracked.txt")).unwrap(),
        b"original\n"
    );
    assert_eq!(
        fs::read(fixture.root.join("remove.txt")).unwrap(),
        b"will be removed\n"
    );
    assert!(!fixture.root.join("new").exists());
}

#[test]
fn a_late_destination_collision_preflights_the_whole_batch() {
    let fixture = Fixture::new();
    let root = disk::Root::open(&fixture.root).unwrap();
    let before = disk::CheckedFile::read(&root, "tracked.txt")
        .unwrap()
        .snapshot;
    let missing = disk::CheckedFile::read(&root, "new.txt").unwrap().snapshot;
    fs::write(fixture.root.join("new.txt"), "concurrent\n").unwrap();
    let result = disk::apply(
        &root,
        [
            disk::Write {
                path: "tracked.txt",
                before: &before,
                after: Some(b"changed\n"),
            },
            disk::Write {
                path: "new.txt",
                before: &missing,
                after: Some(b"new\n"),
            },
        ],
        || Ok(()),
        |_| Ok(()),
    );
    assert_eq!(result, Err("changed"));
    assert_eq!(
        fs::read(fixture.root.join("tracked.txt")).unwrap(),
        b"original\n"
    );
    assert_eq!(
        fs::read(fixture.root.join("new.txt")).unwrap(),
        b"concurrent\n"
    );
}
