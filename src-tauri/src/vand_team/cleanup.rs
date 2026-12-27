//! Clean up only worktrees owned by this collaboration, without forcing Git.
use super::{inspect, is_vand_branch, local, valid_run_id, CleanupIssue, CleanupReport, Result};
use git2::{
    BranchType, IndexEntryExtendedFlag, IndexEntryFlag, Oid, Repository, Status, StatusOptions,
    Worktree, WorktreePruneOptions,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, Metadata};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

struct Batch<'a> {
    repo: Repository,
    directory: PathBuf,
    parent: String,
    workspace: &'a str,
    email: &'a str,
    commit: &'a str,
    base: Oid,
    run_id: &'a str,
}

struct Checked {
    id: String,
    target: PathBuf,
    admin: PathBuf,
    worktree: Worktree,
    tip: Oid,
    files: BTreeMap<PathBuf, Metadata>,
    dirs: Vec<PathBuf>,
}

#[cfg(windows)]
mod windows_disk {
    use super::*;
    use std::fs::{File, OpenOptions};
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        FileDispositionInfo, GetFileInformationByHandle, SetFileInformationByHandle,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES,
    };

    pub(super) fn open_for_removal(path: &Path, dir: bool) -> Result<File> {
        const DELETE_ACCESS: u32 = 0x0001_0000;
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0 | DELETE_ACCESS)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0)
            .open(path)
            .map_err(|e| {
                if matches!(e.raw_os_error(), Some(32 | 33)) {
                    "cleanupBusy"
                } else {
                    "cleanupIo"
                }
            })?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the handle and output buffer live through the call.
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| "cleanupIo")?;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0) != dir
            || (!dir && info.nNumberOfLinks != 1)
        {
            return Err("cleanupUnsupported");
        }
        Ok(file)
    }

    pub(super) fn delete(file: &File) -> Result<()> {
        let disposition = FILE_DISPOSITION_INFO {
            DeleteFile: true.into(),
        };
        // SAFETY: the open handle and correctly sized disposition buffer are valid for this call.
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                (&disposition as *const FILE_DISPOSITION_INFO).cast(),
                std::mem::size_of_val(&disposition) as u32,
            )
        }
        .map_err(|_| "cleanupIo")
    }
}

fn plain(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return false;
        }
    }
    meta.is_file() || meta.is_dir()
}

fn directory(path: &Path) -> Result<PathBuf> {
    let meta = fs::symlink_metadata(path).map_err(|_| "cleanupMismatch")?;
    if !meta.is_dir() || !plain(&meta) {
        return Err("cleanupMismatch");
    }
    local(path).map_err(|_| "cleanupMismatch")?;
    path.canonicalize().map_err(|_| "cleanupMismatch")
}

fn remove_directory(path: &Path) -> Result<()> {
    if directory(path)? != path {
        return Err("cleanupMismatch");
    }
    #[cfg(windows)]
    {
        windows_disk::delete(&windows_disk::open_for_removal(path, true)?)
    }
    #[cfg(unix)]
    {
        fs::remove_dir(path).map_err(|_| "cleanupIo")
    }
}

fn reachable(repo: &Repository, head: Oid, tip: Oid) -> Result<bool> {
    if head == tip {
        return Ok(true);
    }
    repo.graph_descendant_of(head, tip)
        .map_err(|_| "cleanupUnmerged")
}

fn main_tip(repo: &Repository, branch: &str) -> Result<Oid> {
    let head = repo.head().map_err(|_| "cleanupMismatch")?;
    if !head.is_branch()
        || head.shorthand() == Some(branch)
        || repo.state() != git2::RepositoryState::Clean
    {
        return Err("cleanupBusy");
    }
    head.target().ok_or("cleanupMismatch")
}

fn prune_options() -> WorktreePruneOptions {
    let mut options = WorktreePruneOptions::new();
    options.valid(true);
    options
}

fn lock_present(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err("cleanupIo"),
    }
}

fn check_reflog(repo: &Repository, name: &str, path: &Path, main: Oid) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if plain(&meta) && meta.is_file() => (),
        Ok(_) => return Err("cleanupUnsupported"),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("cleanupIo"),
    }
    directory(path.parent().ok_or("cleanupMismatch")?)?;
    for entry in repo.reflog(name).map_err(|_| "cleanupIo")?.iter() {
        for oid in [entry.id_old(), entry.id_new()] {
            if !oid.is_zero() && !reachable(repo, main, oid)? {
                return Err("cleanupUnmerged");
            }
        }
    }
    Ok(())
}

fn check_admin(admin: &Path) -> Result<()> {
    let entries = fs::read_dir(admin).map_err(|_| "cleanupMismatch")?;
    for entry in entries {
        let entry = entry.map_err(|_| "cleanupIo")?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|_| "cleanupIo")?;
        if !plain(&meta) {
            return Err("cleanupUnsupported");
        }
        match entry.file_name().to_str() {
            Some("gitdir" | "commondir" | "HEAD" | "index") if meta.is_file() => (),
            Some("logs") if meta.is_dir() => {
                for log in fs::read_dir(&path).map_err(|_| "cleanupIo")? {
                    let log = log.map_err(|_| "cleanupIo")?;
                    let meta = fs::symlink_metadata(log.path()).map_err(|_| "cleanupIo")?;
                    if log.file_name() != "HEAD" || !plain(&meta) || !meta.is_file() {
                        return Err("cleanupUnsupported");
                    }
                    #[cfg(windows)]
                    windows_disk::open_for_removal(&log.path(), false)?;
                }
            }
            Some(name) if name == "locked" || name.ends_with(".lock") => return Err("cleanupBusy"),
            _ => return Err("cleanupUnsupported"),
        }
        #[cfg(windows)]
        windows_disk::open_for_removal(&path, meta.is_dir())?;
    }
    Ok(())
}

impl Batch<'_> {
    fn check(&self, db: &Connection, branch: &str) -> Result<Checked> {
        let target = self.directory.join(branch);
        let id = db.query_row(
            "SELECT child.id FROM workspaces AS child JOIN workspaces AS parent ON parent.id=child.parent_id
             WHERE child.path=?1 AND parent.id=?2 AND child.kind='worktree'
             AND json_type(child.meta,'$.wsl') IS NULL AND json_extract(child.meta,'$.worktree.branch')=?3
             AND json_extract(child.meta,'$.worktree.baseRef')=?4 AND json_extract(child.meta,'$.worktree.vandRun')=?5
             AND json_extract(child.meta,'$.worktree.vandOwner')=?6 AND parent.path=?7 AND parent.kind IS NULL
             AND (parent.meta IS NULL OR json_type(parent.meta,'$.wsl') IS NULL)",
            params![target.to_str().ok_or("location")?, self.parent, branch, self.commit, self.run_id, self.email, self.workspace],
            |row| row.get(0),
        ).optional().map_err(|_| "cleanupRegistry")?.ok_or("cleanupMismatch")?;

        directory(&self.directory)?;
        let root = directory(&target)?;
        let common = directory(self.repo.path())?;
        if directory(self.repo.commondir())? != common {
            return Err("cleanupMismatch");
        }
        let admin = directory(&common.join("worktrees").join(branch))?;
        for name in ["gitdir", "commondir", "HEAD", "index"] {
            let meta = fs::symlink_metadata(admin.join(name)).map_err(|_| "cleanupMismatch")?;
            if !meta.is_file() || !plain(&meta) {
                return Err("cleanupMismatch");
            }
        }
        let marker = fs::symlink_metadata(root.join(".git")).map_err(|_| "cleanupMismatch")?;
        if !marker.is_file() || !plain(&marker) || marker.len() > 4096 {
            return Err("cleanupMismatch");
        }
        let worktree = self
            .repo
            .find_worktree(branch)
            .map_err(|_| "cleanupMismatch")?;
        worktree.validate().map_err(|_| "cleanupMismatch")?;
        if directory(worktree.path())? != root {
            return Err("cleanupMismatch");
        }
        if lock_present(&admin.join("locked"))?
            || lock_present(&admin.join("index.lock"))?
            || lock_present(&admin.join("HEAD.lock"))?
            || lock_present(&common.join(format!("refs/heads/{branch}.lock")))?
            || lock_present(&common.join("packed-refs.lock"))?
            || !worktree
                .is_prunable(Some(&mut prune_options()))
                .map_err(|_| "cleanupIo")?
        {
            return Err("cleanupBusy");
        }

        let child = Repository::open(&target).map_err(|_| "cleanupMismatch")?;
        let refname = format!("refs/heads/{branch}");
        let head = child
            .find_reference("HEAD")
            .map_err(|_| "cleanupMismatch")?;
        let tip = self
            .repo
            .find_branch(branch, BranchType::Local)
            .map_err(|_| "cleanupMismatch")?
            .get()
            .target()
            .ok_or("cleanupMismatch")?;
        if !child.is_worktree()
            || child.workdir().and_then(|p| directory(p).ok()) != Some(root.clone())
            || directory(child.path())? != admin
            || directory(child.commondir())? != common
            || head.symbolic_target() != Some(refname.as_str())
            || child.head().ok().and_then(|r| r.target()) != Some(tip)
        {
            return Err("cleanupMismatch");
        }
        if child.state() != git2::RepositoryState::Clean {
            return Err("cleanupBusy");
        }
        check_admin(&admin)?;
        self.check_other_checkouts(branch, &refname, &common)?;
        let main = main_tip(&self.repo, branch)?;
        if !reachable(&self.repo, tip, self.base)? || !reachable(&self.repo, main, tip)? {
            return Err("cleanupUnmerged");
        }
        // Deleting the ref and Git's worktree metadata also deletes their reflogs.
        check_reflog(
            &self.repo,
            &refname,
            &common.join("logs").join(&refname),
            main,
        )?;
        check_reflog(&child, "HEAD", &admin.join("logs/HEAD"), main)?;
        let (mut files, dirs) = clean_files(&child, &root)?;
        files.insert(root.join(".git"), marker);
        #[cfg(windows)]
        {
            windows_disk::open_for_removal(&admin, true)?;
            for path in &dirs {
                windows_disk::open_for_removal(path, true)?;
            }
            for path in files.keys() {
                windows_disk::open_for_removal(path, false)?;
            }
        }
        Ok(Checked {
            id,
            target: root,
            admin,
            worktree,
            tip,
            files,
            dirs,
        })
    }

    fn check_other_checkouts(&self, branch: &str, refname: &str, common: &Path) -> Result<()> {
        let registered = self.repo.worktrees().map_err(|_| "cleanupIo")?;
        for name in registered.iter() {
            let name = name.ok_or("cleanupMismatch")?;
            if name == branch {
                continue;
            }
            let admin = directory(&common.join("worktrees").join(name))?;
            let head_file = admin.join("HEAD");
            let meta = fs::symlink_metadata(&head_file).map_err(|_| "cleanupMismatch")?;
            if !meta.is_file() || !plain(&meta) || meta.len() > 4096 {
                return Err("cleanupMismatch");
            }
            let head = fs::read(&head_file).map_err(|_| "cleanupIo")?;
            if head.trim_ascii().strip_prefix(b"ref: ") == Some(refname.as_bytes()) {
                return Err("cleanupBusy");
            }
        }
        Ok(())
    }
}

fn clean_files(
    repo: &Repository,
    root: &Path,
) -> Result<(BTreeMap<PathBuf, Metadata>, Vec<PathBuf>)> {
    let mut index = repo.index().map_err(|_| "cleanupIo")?;
    index.read(true).map_err(|_| "cleanupIo")?;
    if index.has_conflicts() {
        return Err("cleanupDirty");
    }
    let mut tracked = BTreeSet::new();
    let mut parents = BTreeSet::new();
    for entry in index.iter() {
        if IndexEntryFlag::from_bits_truncate(entry.flags).is_valid()
            || IndexEntryExtendedFlag::from_bits_truncate(entry.flags_extended).is_skip_worktree()
            || !matches!(entry.mode, 0o100644 | 0o100755)
        {
            return Err("cleanupUnsupported");
        }
        let name = std::str::from_utf8(&entry.path).map_err(|_| "cleanupUnsupported")?;
        let relative = Path::new(name);
        if name.is_empty()
            || name.contains(['\\', ':'])
            || !relative
                .components()
                .all(|p| matches!(p, Component::Normal(_)))
        {
            return Err("cleanupUnsupported");
        }
        let path = root.join(relative);
        parents.extend(
            path.ancestors()
                .skip(1)
                .take_while(|p| *p != root)
                .map(Path::to_owned),
        );
        tracked.insert(path);
    }

    // Only delete explicit tracked files. This also catches paths omitted by
    // Git status and prevents deleting files that arrive after the scan.
    let mut dirs = vec![root.to_owned()];
    let mut cursor = 0;
    let mut files = BTreeMap::new();
    while cursor < dirs.len() {
        let dir = dirs[cursor].clone();
        cursor += 1;
        for entry in fs::read_dir(&dir).map_err(|_| "cleanupIo")? {
            let entry = entry.map_err(|_| "cleanupIo")?;
            let path = entry.path();
            if dir == root && entry.file_name() == ".git" {
                continue;
            }
            let meta = fs::symlink_metadata(&path).map_err(|_| "cleanupIo")?;
            if !plain(&meta) {
                return Err("cleanupUnsupported");
            }
            if meta.is_dir() && parents.contains(&path) {
                dirs.push(path);
            } else if meta.is_file() && tracked.contains(&path) {
                files.insert(path, meta);
            } else {
                let relative = path.strip_prefix(root).map_err(|_| "cleanupMismatch")?;
                return Err(
                    if repo
                        .status_should_ignore(relative)
                        .map_err(|_| "cleanupIo")?
                    {
                        "cleanupIgnored"
                    } else {
                        "cleanupDirty"
                    },
                );
            }
        }
    }
    if files.len() != tracked.len() {
        return Err("cleanupDirty");
    }
    let mut options = StatusOptions::new();
    options
        .include_untracked(true)
        .include_ignored(true)
        .include_unreadable(true)
        .update_index(false);
    let statuses = repo.statuses(Some(&mut options)).map_err(|_| "cleanupIo")?;
    if statuses
        .iter()
        .any(|e| e.status().intersects(Status::IGNORED))
    {
        return Err("cleanupIgnored");
    }
    if !statuses.is_empty() {
        return Err("cleanupDirty");
    }
    Ok((files, dirs))
}

fn remove_file(path: &Path, before: &Metadata) -> Result<()> {
    let parent = path.parent().ok_or("cleanupMismatch")?;
    if directory(parent)? != parent {
        return Err("cleanupMismatch");
    }
    #[cfg(windows)]
    let handle = windows_disk::open_for_removal(path, false)?;
    #[cfg(windows)]
    let now = handle.metadata().map_err(|_| "cleanupIo")?;
    #[cfg(unix)]
    let now = fs::symlink_metadata(path).map_err(|_| "cleanupIo")?;
    if !now.is_file()
        || !plain(&now)
        || now.len() != before.len()
        || now.modified().map_err(|_| "cleanupIo")? != before.modified().map_err(|_| "cleanupIo")?
    {
        return Err("cleanupDirty");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (now.dev(), now.ino(), now.ctime(), now.ctime_nsec())
            != (
                before.dev(),
                before.ino(),
                before.ctime(),
                before.ctime_nsec(),
            )
        {
            return Err("cleanupDirty");
        }
        fs::remove_file(path).map_err(|_| "cleanupIo")
    }
    #[cfg(windows)]
    {
        if now.created().map_err(|_| "cleanupIo")? != before.created().map_err(|_| "cleanupIo")? {
            return Err("cleanupDirty");
        }
        windows_disk::delete(&handle)
    }
}

impl Checked {
    fn remove_checkout(&self) -> Result<()> {
        let marker = self.target.join(".git");
        for (file, before) in &self.files {
            if file != &marker {
                remove_file(file, before)?;
            }
        }
        for dir in self.dirs.iter().skip(1).rev() {
            remove_directory(dir)?;
        }
        if fs::read_dir(&self.target).map_err(|_| "cleanupIo")?.count() != 1 {
            return Err("cleanupDirty");
        }
        remove_file(&marker, &self.files[&marker])?;
        remove_directory(&self.target)?;
        if lock_present(&self.target)? {
            return Err("cleanupIo");
        }
        Ok(())
    }
}

pub(super) fn run(
    db: &crate::db::Db,
    workspace: &Path,
    home: &Path,
    email: &str,
    commit: &str,
    run_id: &str,
    branches: &[String],
    busy: impl Fn() -> bool,
) -> Result<CleanupReport> {
    if branches.is_empty()
        || branches.len() > 8
        || branches
            .iter()
            .enumerate()
            .any(|(i, branch)| !is_vand_branch(branch) || branches[..i].contains(branch))
    {
        return Err("branch");
    }
    if !valid_run_id(run_id) || commit.len() != 40 {
        return Err("cleanupMismatch");
    }
    if busy() {
        return Err("cleanupBusy");
    }
    let base = Oid::from_str(commit).map_err(|_| "cleanupMismatch")?;
    let (repo, locations) = inspect(workspace, home)?;
    let workspace = workspace.to_str().ok_or("location")?;
    let directory = PathBuf::from(locations.directory);
    let mut report = CleanupReport::default();
    let batch = {
        let conn = db.read();
        let parent = conn.query_row(
            "SELECT id FROM workspaces WHERE path=?1 AND kind IS NULL AND (meta IS NULL OR json_type(meta,'$.wsl') IS NULL)",
            [workspace], |row| row.get(0),
        ).optional().map_err(|_| "cleanupRegistry")?.ok_or("cleanupMismatch")?;
        let batch = Batch {
            repo,
            directory,
            parent,
            workspace,
            email,
            commit,
            base,
            run_id,
        };
        for branch in branches {
            if let Err(reason) = batch.check(&conn, branch) {
                report.issues.push(CleanupIssue {
                    branch: branch.clone(),
                    reason,
                    stage: "preflight",
                });
            }
        }
        batch
    };
    if !report.issues.is_empty() {
        return Ok(report);
    }

    for branch in branches {
        match remove(db, &batch, branch, &busy) {
            Ok(()) => report.removed.push(branch.clone()),
            Err((reason, stage)) => {
                report.issues.push(CleanupIssue {
                    branch: branch.clone(),
                    reason,
                    stage,
                });
                break;
            }
        }
    }
    Ok(report)
}

fn remove(
    db: &crate::db::Db,
    batch: &Batch<'_>,
    branch: &str,
    busy: &impl Fn() -> bool,
) -> std::result::Result<(), (&'static str, &'static str)> {
    let mut conn = db.0.lock();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| ("cleanupRegistry", "recheck"))?;
    let checked = batch
        .check(&tx, branch)
        .map_err(|reason| (reason, "recheck"))?;
    if busy() {
        return Err(("cleanupBusy", "recheck"));
    }
    let mut reference = batch
        .repo
        .find_branch(branch, BranchType::Local)
        .map_err(|_| ("cleanupMismatch", "recheck"))?;
    if reference.get().target() != Some(checked.tip) {
        return Err(("cleanupUnmerged", "recheck"));
    }

    let deleted = tx
        .execute("DELETE FROM workspaces WHERE id=?1", [&checked.id])
        .map_err(|_| ("cleanupRegistry", "recheck"))?;
    if deleted != 1 {
        return Err(("cleanupRegistry", "recheck"));
    }
    checked
        .remove_checkout()
        .map_err(|reason| (reason, "worktree"))?;
    if directory(&checked.admin).ok().as_ref() != Some(&checked.admin) {
        return Err(("cleanupMismatch", "git"));
    }
    check_admin(&checked.admin).map_err(|reason| (reason, "git"))?;
    checked
        .worktree
        .prune(None)
        .map_err(|_| ("cleanupIo", "git"))?;
    if lock_present(&checked.admin).map_err(|reason| (reason, "git"))? {
        return Err(("cleanupIo", "git"));
    }
    let main = main_tip(&batch.repo, branch).map_err(|reason| (reason, "branch"))?;
    if !reachable(&batch.repo, main, checked.tip).map_err(|reason| (reason, "branch"))? {
        return Err(("cleanupUnmerged", "branch"));
    }
    reference.delete().map_err(|_| ("cleanupIo", "branch"))?;
    tx.commit().map_err(|_| ("cleanupRegistry", "registry"))?;
    Ok(())
}

#[cfg(test)]
#[path = "cleanup_tests.rs"]
mod tests;
