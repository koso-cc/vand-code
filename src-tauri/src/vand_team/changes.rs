//! Recompute a preview before applying its one-use confirmation token.
use super::{inspect, Preview, PreviewFile, Result};
use git2::{Index, ObjectType, Oid, Repository, Status, StatusOptions, Tree};
use parking_lot::Mutex;
use rusqlite::Connection;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

#[path = "disk.rs"]
mod disk;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

const MAX_FILE_BYTES: usize = 256 * 1024;
const MAX_BATCH_BYTES: usize = 4 * 1024 * 1024;
const MAX_FILES: usize = 100;
const MAX_TOKENS: usize = 64;
const TOKEN_TTL: Duration = Duration::from_secs(10 * 60);
const REGULAR: i32 = 0o100644;
const EXECUTABLE: i32 = 0o100755;

#[derive(Serialize)]
pub(super) struct Request {
    pub(super) workspace: String,
    pub(super) email: String,
    pub(super) commit: String,
    pub(super) branches: Vec<String>,
    pub(super) destination: Option<String>,
}

impl Request {
    fn check(&self) -> Result<()> {
        if !(1..=4).contains(&self.branches.len())
            || self.branches.iter().any(|s| !branch_name(s))
            || self
                .branches
                .iter()
                .enumerate()
                .any(|(i, s)| self.branches[..i].contains(s))
            || self
                .destination
                .as_ref()
                .is_some_and(|s| !branch_name(s) || self.branches.contains(s))
        {
            return Err("branch");
        }
        if self.commit.len() != 40 || !self.commit.bytes().all(lower_hex) {
            return Err("changed");
        }
        Ok(())
    }
}

fn lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}

fn branch_name(branch: &str) -> bool {
    branch
        .strip_prefix("vand-")
        .is_some_and(|suffix| suffix.len() == 16 && suffix.bytes().all(lower_hex))
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Registration {
    parent: String,
    sources: Vec<String>,
    target: Option<String>,
}

fn registered(db: &Connection, request: &Request, directory: &Path) -> Result<Registration> {
    let parent: String = db.query_row(
        "SELECT id FROM workspaces WHERE path=?1 AND kind IS NULL AND (meta IS NULL OR json_type(meta,'$.wsl') IS NULL)",
        [&request.workspace], |row| row.get(0),
    ).map_err(|_| "repository")?;
    let member = |branch: &String| -> Result<String> {
        let path = directory.join(branch);
        db.query_row(
            "SELECT id FROM workspaces WHERE path=?1 AND parent_id=?2 AND kind='worktree'
             AND json_type(meta,'$.wsl') IS NULL AND json_extract(meta,'$.worktree.branch')=?3
             AND json_extract(meta,'$.worktree.baseRef')=?4",
            rusqlite::params![
                path.to_str().ok_or("location")?,
                parent,
                branch,
                request.commit
            ],
            |row| row.get(0),
        )
        .map_err(|_| "register")
    };
    let sources = request
        .branches
        .iter()
        .map(&member)
        .collect::<Result<_>>()?;
    let target = request.destination.as_ref().map(member).transpose()?;
    Ok(Registration {
        parent,
        sources,
        target,
    })
}

struct Checkout {
    root: disk::Root,
    repo: Repository,
    admin: disk::Root,
    _marker: Option<File>,
}

fn head(repo: &Repository, commit: Oid, branch: Option<&str>) -> Result<()> {
    let head = repo.head().map_err(|_| "changed")?;
    if head.target() != Some(commit)
        || branch.is_some_and(|name| head.shorthand() != Some(name) || !head.is_branch())
    {
        return Err("changed");
    }
    if repo.state() != git2::RepositoryState::Clean {
        return Err("changed");
    }
    Ok(())
}

impl Checkout {
    fn main(root: &Path, home: &Path, commit: Oid) -> Result<(Self, PathBuf)> {
        let locked_root = disk::Root::open(root)?;
        let admin = disk::Root::open(&locked_root.path.join(".git"))?;
        let (repo, base) = inspect(root, home)?;
        let root = locked_root;
        head(&repo, commit, None)?;
        Ok((
            Self {
                root,
                repo,
                admin,
                _marker: None,
            },
            PathBuf::from(base.directory),
        ))
    }

    fn member(&self, directory: &Path, branch: &str, commit: Oid) -> Result<Self> {
        let member_path = directory.join(branch);
        let root = disk::Root::open(&member_path)?;
        let marker = disk::marker(&root.path.join(".git"))?;
        let admin = disk::Root::open(&self.admin.path.join("worktrees").join(branch))?;
        let registration = self.repo.find_worktree(branch).map_err(|_| "register")?;
        registration.validate().map_err(|_| "register")?;
        let repo = Repository::open(&member_path).map_err(|_| "repository")?;
        if !repo.is_worktree()
            || registration.path().canonicalize().ok().as_ref() != Some(&root.path)
            || repo.workdir().and_then(|p| p.canonicalize().ok()).as_ref() != Some(&root.path)
            || repo.path().canonicalize().ok().as_ref() != Some(&admin.path)
            || repo.commondir().canonicalize().ok().as_ref() != Some(&self.admin.path)
        {
            return Err("register");
        }
        head(&repo, commit, Some(branch))?;
        Ok(Self {
            root,
            repo,
            admin,
            _marker: Some(marker),
        })
    }
}

fn statuses(repo: &Repository) -> Result<git2::Statuses<'_>> {
    let mut options = StatusOptions::new();
    options
        .include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_ignored(false)
        .include_unreadable(true)
        .include_unmodified(false)
        .update_index(false)
        .renames_head_to_index(false)
        .renames_index_to_workdir(false);
    repo.statuses(Some(&mut options)).map_err(|_| "repository")
}

#[derive(Default)]
struct Fingerprint(Sha256);

impl Fingerprint {
    fn field(&mut self, value: impl Serialize) -> Result<()> {
        let bytes = serde_json::to_vec(&value).map_err(|_| "io")?;
        self.0.update((bytes.len() as u64).to_le_bytes());
        self.0.update(bytes);
        Ok(())
    }

    fn checkout(&mut self, checkout: &Checkout) -> Result<()> {
        self.field((
            &checkout.root.path,
            &checkout.root.ids,
            &checkout.admin.ids,
            checkout.repo.head().map_err(|_| "changed")?.name(),
        ))
    }

    fn finish(self) -> [u8; 32] {
        self.0.finalize().into()
    }
}

#[derive(Default)]
struct Budget(usize);

impl Budget {
    fn count(&mut self, bytes: usize) -> Result<()> {
        self.0 += bytes;
        if self.0 > MAX_BATCH_BYTES {
            Err("limit")
        } else {
            Ok(())
        }
    }
}

fn validate_text(bytes: &[u8]) -> Result<()> {
    let text = std::str::from_utf8(bytes).map_err(|_| "unsupported")?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || text.starts_with("version https://git-lfs.github.com/spec/v1\n")
    {
        return Err("unsupported");
    }
    if text
        .lines()
        .any(|line| line.contains("-----BEGIN ") && line.contains("PRIVATE KEY-----"))
    {
        return Err("sensitive");
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct IndexFile {
    oid: String,
    mode: u32,
    special: bool,
}

fn index_at(index: &Index, path: &Path) -> Result<Option<IndexFile>> {
    if (1..=3).any(|stage| index.get_path(path, stage).is_some()) {
        return Err("index");
    }
    let entry = index.get_path(path, 0);
    if entry
        .as_ref()
        .is_some_and(|entry| entry.path != path.to_string_lossy().as_bytes())
    {
        return Err("index");
    }
    Ok(entry.map(|entry| IndexFile {
        oid: entry.id.to_string(),
        mode: entry.mode,
        special: entry.flags & 0x8000 != 0 || entry.flags_extended != 0,
    }))
}

struct BaseFile {
    entry: Option<(Oid, i32)>,
    bytes: Option<Vec<u8>>,
}

fn base_entry(tree: &Tree<'_>, path: &Path) -> Result<Option<(Oid, i32)>> {
    match tree.get_path(path) {
        Ok(entry) => Ok(Some((entry.id(), entry.filemode()))),
        Err(error) if error.code() == git2::ErrorCode::NotFound => Ok(None),
        Err(_) => Err("repository"),
    }
}

fn load_base(
    repo: &Repository,
    entry: Option<(Oid, i32)>,
    budget: &mut Budget,
) -> Result<BaseFile> {
    let bytes = if let Some((oid, mode)) = entry {
        if !matches!(mode, REGULAR | EXECUTABLE) {
            return Err("unsupported");
        }
        let odb = repo.odb().map_err(|_| "repository")?;
        let (size, kind) = odb.read_header(oid).map_err(|_| "repository")?;
        if kind != ObjectType::Blob {
            return Err("unsupported");
        }
        if size > MAX_FILE_BYTES {
            return Err("limit");
        }
        budget.count(size)?;
        let blob = repo.find_blob(oid).map_err(|_| "repository")?;
        validate_text(blob.content())?;
        Some(blob.content().to_vec())
    } else {
        None
    };
    Ok(BaseFile { entry, bytes })
}

fn same_index(index: &Option<IndexFile>, base: Option<(Oid, i32)>) -> bool {
    match (index, base) {
        (Some(idx), Some((oid, mode))) => {
            !idx.special && idx.mode == mode as u32 && idx.oid == oid.to_string()
        }
        (None, None) => true,
        _ => false,
    }
}

#[derive(Debug, PartialEq, Eq)]
struct Candidate {
    branch: usize,
    path: String,
    status: Status,
}

fn display_path(path: &str) -> String {
    path.chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(1024)
        .collect()
}

fn candidates(sources: &[Checkout]) -> Result<BTreeMap<String, Vec<Candidate>>> {
    let mut paths = BTreeMap::<String, Vec<Candidate>>::new();
    for (branch, source) in sources.iter().enumerate() {
        let list = statuses(&source.repo)?;
        if list.len() > MAX_FILES {
            return Err("limit");
        }
        for entry in list.iter() {
            let status = entry.status();
            if status.is_empty() || status == Status::IGNORED {
                continue;
            }
            let path = entry.path().ok_or("unsupported")?;
            paths
                .entry(path.trim_end_matches('/').to_uppercase())
                .or_default()
                .push(Candidate {
                    branch,
                    path: path.to_owned(),
                    status,
                });
        }
        if paths.len() > MAX_FILES {
            return Err("limit");
        }
    }
    Ok(paths)
}

fn colliding_paths(
    groups: &BTreeMap<String, Vec<Candidate>>,
) -> std::collections::BTreeSet<String> {
    let mut collisions = std::collections::BTreeSet::new();
    let mut directories = BTreeMap::<String, (&str, &str)>::new();
    for (key, group) in groups {
        for candidate in group {
            for (index, _) in candidate.path.match_indices('/') {
                let parent = &candidate.path[..index];
                let folded = parent.to_uppercase();
                if groups.contains_key(&folded) && &folded != key {
                    collisions.insert(key.clone());
                    collisions.insert(folded.clone());
                }
                let (previous_parent, previous_key) =
                    directories.entry(folded).or_insert((parent, key));
                if *previous_parent != parent {
                    collisions.insert(key.clone());
                    collisions.insert((*previous_key).to_owned());
                }
            }
        }
    }
    collisions
}

fn source_file(
    source: &Checkout,
    index: &Index,
    candidate: &Candidate,
    base: &BaseFile,
    fingerprint: &mut Fingerprint,
    budget: &mut Budget,
) -> Result<disk::CheckedFile> {
    let path = Path::new(&candidate.path);
    let flags = candidate.status;
    if flags.contains(Status::CONFLICTED) {
        return Err("index");
    }
    if flags.intersects(Status::WT_TYPECHANGE | Status::INDEX_TYPECHANGE | Status::WT_UNREADABLE) {
        return Err("unsupported");
    }
    let idx = index_at(index, path)?;
    fingerprint.field(&idx)?;
    if idx.as_ref().is_some_and(|index| {
        index.special
            || (index.mode != REGULAR as u32
                && base.entry.map(|(_, mode)| mode as u32) != Some(index.mode))
    }) || matches!((base.entry, idx.as_ref()), (Some((_, mode)), Some(idx)) if mode as u32 != idx.mode)
    {
        return Err("unsupported");
    }
    let disk = disk::CheckedFile::read(&source.root, &candidate.path)?;
    budget.count(disk.snapshot.bytes.as_ref().map_or(0, Vec::len))?;
    fingerprint.field(&disk.snapshot)?;
    if disk.snapshot.bytes == base.bytes && !same_index(&idx, base.entry) {
        // Staged content overwritten or removed in the source is ambiguous.
        return Err("index");
    }
    Ok(disk)
}

fn file_kind(before: bool, after: bool) -> &'static str {
    match (before, after) {
        (false, true) => "add",
        (true, false) => "delete",
        _ => "modify",
    }
}

fn kind_from_status(status: Status) -> &'static str {
    if status.intersects(Status::WT_DELETED | Status::INDEX_DELETED) {
        "delete"
    } else if status.intersects(Status::WT_NEW | Status::INDEX_NEW) {
        "add"
    } else {
        "modify"
    }
}

fn patch(path: &str, before: Option<&[u8]>, after: Option<&[u8]>) -> Result<String> {
    let name = Path::new(path);
    let mut options = git2::DiffOptions::new();
    options.force_text(true).context_lines(3);
    let mut patch = git2::Patch::from_buffers(
        before.unwrap_or_default(),
        before.map(|_| name),
        after.unwrap_or_default(),
        after.map(|_| name),
        Some(&mut options),
    )
    .map_err(|_| "diff")?;
    let buf = patch.to_buf().map_err(|_| "diff")?;
    let text = std::str::from_utf8(&buf).map_err(|_| "diff")?;
    if text.is_empty() {
        return Ok(format!(
            "--- {}\n+++ {}\n",
            if before.is_some() {
                format!("a/{path}")
            } else {
                "/dev/null".into()
            },
            if after.is_some() {
                format!("b/{path}")
            } else {
                "/dev/null".into()
            }
        ));
    }
    Ok(text.to_owned())
}

fn clean_bytes(
    before: Option<&[u8]>,
    base: Option<&[u8]>,
    target: &Repository,
    path: &Path,
) -> bool {
    if before == base {
        return true;
    }
    match (before, base) {
        (Some(before), Some(base)) => {
            before.windows(2).any(|pair| pair == b"\r\n")
                && before
                    .iter()
                    .enumerate()
                    .filter_map(|(i, b)| {
                        (*b != b'\r' || before.get(i + 1) != Some(&b'\n')).then_some(b)
                    })
                    .eq(base)
                && target
                    .status_file(path)
                    .is_ok_and(|status| status.is_empty())
        }
        _ => false,
    }
}

struct Change {
    path: String,
    before: disk::Snapshot,
    after: Option<Vec<u8>>,
    index: Option<IndexFile>,
}

struct Plan {
    files: Vec<PreviewFile>,
    writes: Vec<Change>,
    digest: [u8; 32],
    source_statuses: BTreeMap<String, Vec<Candidate>>,
    _source_files: Vec<disk::CheckedFile>,
}

impl Plan {
    fn blocked(&self) -> bool {
        self.files.iter().any(|file| file.conflict.is_some())
    }

    fn result(self, token: String) -> Preview {
        let blocked = self.blocked();
        Preview {
            token,
            files: self.files,
            blocked,
        }
    }
}

fn plan(
    request: &Request,
    main: &Checkout,
    sources: &[Checkout],
    target: &Checkout,
    registrations: &Registration,
    commit: Oid,
) -> Result<Plan> {
    let mut fingerprint = Fingerprint::default();
    fingerprint.field(request)?;
    fingerprint.field(registrations)?;
    fingerprint.checkout(main)?;
    fingerprint.checkout(target)?;
    for source in sources {
        fingerprint.checkout(source)?;
    }
    let groups = candidates(sources)?;
    for candidate in groups.values().flatten() {
        fingerprint.field((candidate.branch, &candidate.path, candidate.status.bits()))?;
    }
    let colliding = colliding_paths(&groups);
    let tree = main
        .repo
        .find_commit(commit)
        .and_then(|commit| commit.tree())
        .map_err(|_| "changed")?;
    let source_indices = sources
        .iter()
        .map(|source| source.repo.index().map_err(|_| "index"))
        .collect::<Result<Vec<_>>>()?;
    let target_index = target.repo.index().map_err(|_| "index")?;
    let target_dirty = request.destination.is_some() && !statuses(&target.repo)?.is_empty();
    let mut plan = Plan {
        files: Vec::new(),
        writes: Vec::new(),
        digest: [0; 32],
        source_statuses: BTreeMap::new(),
        _source_files: Vec::new(),
    };
    let mut content = Budget::default();
    let mut diffs = Budget::default();
    for (key, group) in &groups {
        let first = &group[0];
        let path = Path::new(&first.path);
        let mut file = PreviewFile {
            path: display_path(&first.path),
            kind: kind_from_status(first.status),
            branches: group
                .iter()
                .map(|candidate| request.branches[candidate.branch].clone())
                .collect(),
            diff: String::new(),
            conflict: None,
        };
        file.branches.dedup();
        let mut variants = Vec::new();
        let outcome = (|| -> Result<()> {
            if group.iter().any(|item| item.path != first.path) || colliding.contains(key) {
                return Err("pathConflict");
            }
            if disk::sensitive(&first.path) {
                return Err("sensitive");
            }
            if !disk::path_allowed(&first.path) {
                return Err("unsupported");
            }
            let base = load_base(&main.repo, base_entry(&tree, path)?, &mut content)?;
            for candidate in group {
                let disk = source_file(
                    &sources[candidate.branch],
                    &source_indices[candidate.branch],
                    candidate,
                    &base,
                    &mut fingerprint,
                    &mut content,
                )?;
                if disk.snapshot.bytes != base.bytes {
                    variants.push((candidate.branch, disk.snapshot.bytes.clone()));
                }
                plan._source_files.push(disk);
            }
            let Some((_, after)) = variants.first() else {
                return Ok(());
            };
            let before = base.bytes.as_deref();
            file.kind = file_kind(before.is_some(), after.is_some());
            if variants.iter().any(|(_, bytes)| bytes != after) {
                for (branch, bytes) in &variants {
                    let diff = patch(&first.path, before, bytes.as_deref())?;
                    diffs.count(diff.len() + 32)?;
                    file.diff
                        .push_str(&format!("{}\n{}\n", request.branches[*branch], diff));
                }
                return Err("sourceConflict");
            }
            let diff = patch(&first.path, before, after.as_deref())?;
            diffs.count(diff.len())?;
            file.diff = diff;
            let idx = index_at(&target_index, path)?;
            fingerprint.field(&idx)?;
            if !same_index(&idx, base.entry) {
                return Err("destinationConflict");
            }
            if base.entry.is_none()
                && target
                    .repo
                    .status_should_ignore(path)
                    .map_err(|_| "repository")?
            {
                return Err("destinationConflict");
            }
            let checked = disk::CheckedFile::read(&target.root, &first.path)?;
            let snapshot = checked.snapshot;
            content.count(snapshot.bytes.as_ref().map_or(0, Vec::len))?;
            fingerprint.field(&snapshot)?;
            if !clean_bytes(snapshot.bytes.as_deref(), before, &target.repo, path) {
                return Err("destinationConflict");
            }
            if target_dirty {
                return Err("destinationDirty");
            }
            // Show the exact destination bytes where checkout converted line endings.
            if snapshot.bytes.as_deref() != before {
                let diff = patch(&first.path, snapshot.bytes.as_deref(), after.as_deref())?;
                diffs.count(diff.len())?;
                file.diff = diff;
            }
            plan.writes.push(Change {
                path: first.path.clone(),
                before: snapshot,
                after: after.clone(),
                index: idx,
            });
            Ok(())
        })();
        if content.0 > MAX_BATCH_BYTES || diffs.0 > MAX_BATCH_BYTES {
            return Err("limit");
        }
        if let Err(reason) = outcome {
            file.conflict = Some(reason);
        }
        if !variants.is_empty() || file.conflict.is_some() {
            fingerprint.field(&file)?;
            plan.files.push(file);
        }
    }
    if target_dirty && plan.files.is_empty() {
        return Err("destinationDirty");
    }
    plan.source_statuses = groups;
    plan.digest = fingerprint.finish();
    Ok(plan)
}

struct Confirmation {
    token: String,
    digest: [u8; 32],
    at: Instant,
}

#[derive(Default)]
struct Confirmations(VecDeque<Confirmation>);

impl Confirmations {
    fn issue(&mut self, digest: [u8; 32]) -> String {
        self.0.retain(|item| item.at.elapsed() < TOKEN_TTL);
        if self.0.len() == MAX_TOKENS {
            self.0.pop_front();
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        self.0.push_back(Confirmation {
            token: token.clone(),
            digest,
            at: Instant::now(),
        });
        token
    }

    fn take(&mut self, token: &str) -> Result<[u8; 32]> {
        self.0.retain(|item| item.at.elapsed() < TOKEN_TTL);
        let index = self
            .0
            .iter()
            .position(|item| item.token == token)
            .ok_or("changed")?;
        self.0
            .remove(index)
            .map(|item| item.digest)
            .ok_or("changed")
    }
}

// Serialize team operations in this process. Existing target files are checked
// again on exclusive handles before any edit, including the first one.
static CONFIRMATIONS: LazyLock<Mutex<Confirmations>> = LazyLock::new(Mutex::default);

pub(super) fn run(
    db: &crate::db::Db,
    request: Request,
    home: &Path,
    token: Option<String>,
) -> Result<Preview> {
    request.check()?;
    let mut confirmations = CONFIRMATIONS.lock();
    let expected = token
        .as_deref()
        .map(|token| confirmations.take(token))
        .transpose()?;
    let commit = Oid::from_str(&request.commit).map_err(|_| "changed")?;
    let (main, directory) = Checkout::main(Path::new(&request.workspace), home, commit)?;
    let _home = disk::Root::open(&directory)?;
    let registration = registered(&db.read(), &request, &directory)?;
    let sources = request
        .branches
        .iter()
        .map(|branch| main.member(&directory, branch, commit))
        .collect::<Result<Vec<_>>>()?;
    let destination = request
        .destination
        .as_deref()
        .map(|branch| main.member(&directory, branch, commit))
        .transpose()?;
    let target = destination.as_ref().unwrap_or(&main);
    let plan = plan(&request, &main, &sources, target, &registration, commit)?;
    if let (Some(token), Some(expected)) = (token, expected) {
        if plan.digest != expected {
            return Err("changed");
        }
        if !plan.blocked() && !plan.writes.is_empty() {
            disk::apply(
                &target.root,
                plan.writes.iter().map(|change| disk::Write {
                    path: &change.path,
                    before: &change.before,
                    after: change.after.as_deref(),
                }),
                || {
                    if registered(&db.read(), &request, &directory)? != registration {
                        return Err("changed");
                    }
                    head(&main.repo, commit, None)?;
                    for (source, branch) in sources.iter().zip(&request.branches) {
                        head(&source.repo, commit, Some(branch))?;
                    }
                    head(&target.repo, commit, request.destination.as_deref())?;
                    if candidates(&sources)? != plan.source_statuses {
                        return Err("changed");
                    }
                    let mut index = target.repo.index().map_err(|_| "index")?;
                    index.read(true).map_err(|_| "index")?;
                    for change in &plan.writes {
                        if index_at(&index, Path::new(&change.path))? != change.index {
                            return Err("changed");
                        }
                    }
                    Ok(())
                },
                |_| Ok(()),
            )?;
        }
        Ok(plan.result(token))
    } else {
        let token = confirmations.issue(plan.digest);
        Ok(plan.result(token))
    }
}
