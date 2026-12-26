//! Local Codex review history. This is intentionally independent of Git
//! staging and of the chat transcript. Only acknowledged fileChange paths
//! can enter the journal. We never walk or snapshot the working directory.
mod disk;
mod journal;
mod patch;
#[cfg(not(windows))]
mod unix_seal;
#[cfg(test)]
mod tests;

use parking_lot::Mutex;
use patch::Patch;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, LazyLock,
};

type Result<T> = std::result::Result<T, &'static str>;
const MAX_BYTES: usize = 256 * 1024;
const TURN_BYTES: usize = 4 * 1024 * 1024;
const MAX_FILES: usize = 100;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    id: String,
    session_id: String,
    started_at: i64,
    ended_at: i64,
    model: String,
    status: String,
    partial: bool,
    files: Vec<ReviewFile>,
}
#[derive(Serialize, Deserialize)]
struct ReviewFile {
    path: String,
    kind: String,
    added: usize,
    removed: usize,
    decision: String,
    reason: Option<String>,
}

struct Project {
    root: PathBuf,
    root_id: String,
    scope: String,
}
fn slashes(s: &str) -> String {
    let s = s.replace('\\', "/");
    s.strip_prefix("//?/")
        .unwrap_or(&s)
        .trim_end_matches('/')
        .to_owned()
}

impl Project {
    fn current(workspace: &Path) -> Result<Self> {
        let user = crate::vand::vand_profile()
            .map_err(|_| "unavailable")?
            .ok_or("unavailable")?;
        Self::open(workspace, &user.email)
    }

    fn open(workspace: &Path, email: &str) -> Result<Self> {
        let path = slashes(workspace.to_str().ok_or("unavailable")?);
        #[cfg(windows)]
        let valid_prefix = !path.starts_with("//") && matches!(path.as_bytes().get(1..3), Some(b":/"));
        #[cfg(not(windows))]
        let valid_prefix = path.starts_with('/') && !path.starts_with("//");
        if !workspace.is_absolute() || !valid_prefix {
            return Err("unavailable");
        }
        let root = workspace.canonicalize().map_err(|_| "unavailable")?;
        let canonical = slashes(root.to_str().ok_or("unavailable")?);
        #[cfg(windows)]
        let matches_canonical = canonical.eq_ignore_ascii_case(&path);
        #[cfg(not(windows))]
        let matches_canonical = canonical == path;
        if !matches_canonical {
            return Err("unavailable");
        }
        let root_id = disk::root_id(&root)?;
        let scope = format!(
            "{:x}",
            Sha256::digest(format!("{email}\0{canonical}\0{root_id}"))
        );
        Ok(Self {
            root,
            root_id,
            scope,
        })
    }

    fn relative(&self, raw: &str) -> Option<String> {
        let name = slashes(raw);
        let prefix = format!("{}/", slashes(self.root.to_str()?));
        let relative = if name
            .get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(&prefix))
        {
            name.get(prefix.len()..)?
        } else {
            &name
        };
        disk::allowed(relative).then(|| relative.to_owned())
    }
}

// A second turn in the same or nested checkout makes attribution ambiguous.
// Keep the exclusion in native code even when two app windows are open.
struct Active {
    root: PathBuf,
    overlap: Arc<AtomicBool>,
}
static ACTIVE: LazyLock<Mutex<HashMap<String, Active>>> = LazyLock::new(Default::default);
fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

pub(crate) struct Capture {
    project: Project,
    task: Task,
    overlap: Arc<AtomicBool>,
    changes: BTreeMap<String, Vec<Edit>>,
    budget: usize,
    aggregate: String,
}
struct Edit {
    kind: String,
    diff: String,
}

impl Drop for Capture {
    fn drop(&mut self) {
        ACTIVE.lock().remove(&self.task.id);
    }
}

impl Capture {
    pub(crate) fn start(workspace: &Path, session: &str, model: &str) -> Option<Self> {
        let project = Project::current(workspace).ok()?;
        Some(Self::new(project, session, model))
    }

    fn new(project: Project, session: &str, model: &str) -> Self {
        let id = uuid::Uuid::new_v4().to_string();
        let overlap = Arc::new(AtomicBool::new(false));
        let mut active = ACTIVE.lock();
        for other in active.values().filter(|a| overlaps(&a.root, &project.root)) {
            overlap.store(true, Ordering::Release);
            other.overlap.store(true, Ordering::Release);
        }
        active.insert(
            id.clone(),
            Active {
                root: project.root.clone(),
                overlap: overlap.clone(),
            },
        );
        Self {
            project,
            overlap,
            task: Task {
                id,
                session_id: session.chars().take(192).collect(),
                started_at: chrono::Utc::now().timestamp_millis(),
                ended_at: 0,
                status: "failed".into(),
                model: model
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(128)
                    .collect(),
                partial: false,
                files: vec![],
            },
            changes: BTreeMap::new(),
            aggregate: String::new(),
            budget: TURN_BYTES,
        }
    }

    pub(crate) fn aggregate(&mut self, diff: Option<&str>) {
        self.aggregate.clear();
        if let Some(s) = diff.filter(|s| s.len() <= TURN_BYTES) {
            self.aggregate.push_str(s);
        } else {
            self.task.partial = true;
        }
    }

    pub(crate) fn receipt(&mut self, item: &Value) {
        if item["status"] != "completed" {
            if item["status"] != "declined" {
                self.task.partial = true;
            }
            return;
        }
        let Some(changes) = item["changes"].as_array() else {
            self.task.partial = true;
            return;
        };
        for change in changes {
            let Some(path) = change["path"]
                .as_str()
                .and_then(|raw| self.project.relative(raw))
            else {
                self.task.partial = true;
                continue;
            };
            if self.changes.len() >= MAX_FILES && !self.changes.contains_key(&path) {
                self.task.partial = true;
                continue;
            }
            let edits = self.changes.entry(path).or_default();
            if edits.last().is_some_and(|e| e.kind == "unknown") {
                continue;
            }
            let kind = &change["kind"];
            let mode = kind["type"].as_str().unwrap_or("");
            let text = change["diff"].as_str();
            if !kind["move_path"].is_null()
                || !kind["movePath"].is_null()
                || !matches!(mode, "add" | "update" | "delete")
                || edits.len() >= 64
                || !text.is_some_and(|s| s.len() <= MAX_BYTES.min(self.budget) && !s.contains('\0'))
            {
                self.task.partial = true;
                edits.push(Edit {
                    kind: "unknown".into(),
                    diff: String::new(),
                });
                continue;
            }
            let diff = text.unwrap_or("");
            self.budget -= diff.len();
            edits.push(Edit {
                kind: mode.into(),
                diff: diff.into(),
            });
        }
    }

    pub(crate) fn terminal(&mut self, status: Option<&str>) {
        self.task.status = match status {
            Some("completed") => "completed",
            Some("interrupted") => "interrupted",
            _ => "failed",
        }
        .into();
    }

    fn summarize(&mut self, failed: bool, killed: bool) -> Vec<(String, Patch)> {
        self.task.ended_at = chrono::Utc::now().timestamp_millis();
        if killed {
            self.terminal(Some("interrupted"));
        } else if failed && self.task.status != "interrupted" {
            self.task.status = "failed".into();
        }
        // Codex may report paths relative to a parent Git worktree, even
        // when the opened workspace is a subdirectory. Never use a diff
        // header as a disk path. Match it to a verified receipt instead.
        let mut blocks = HashMap::new();
        let offsets: Vec<_> = self
            .aggregate
            .match_indices("diff --git ")
            .map(|(i, _)| i)
            .filter(|i| *i == 0 || self.aggregate.as_bytes()[i - 1] == b'\n')
            .take(MAX_FILES * 2)
            .chain(std::iter::once(self.aggregate.len()))
            .collect();
        for pair in offsets.windows(2) {
            let block = &self.aggregate[pair[0]..pair[1]];
            let Some((line, _)) = block.split_once('\n') else {
                continue;
            };
            if blocks.insert(line, Some(block)).is_some() {
                blocks.insert(line, None);
            }
        }
        let mut result = vec![];
        for (path, edits) in &self.changes {
            let absolute = format!("{}/{}", slashes(&self.project.root.to_string_lossy()), path);
            let names = std::iter::once(absolute.as_str())
                .chain(absolute.match_indices('/').map(|(i, _)| &absolute[i + 1..]));
            let mut candidates = names
                .take(128)
                .filter(|name| name.len() >= path.len())
                .filter_map(|name| {
                    blocks
                        .get(format!("diff --git a/{name} b/{name}").as_str())
                        .copied()
                        .flatten()
                });
            let mut patch = candidates.next().and_then(Patch::parse);
            if candidates.next().is_some() || edits.iter().any(|e| e.kind == "unknown") {
                patch = None;
            }
            let mut row = ReviewFile {
                path: path.clone(),
                kind: "unknown".into(),
                added: 0,
                removed: 0,
                decision: "pending".into(),
                reason: Some("unsupported".into()),
            };
            if let Some(mut p) = patch {
                row.kind = p.kind().into();
                (row.added, row.removed) = p.counts();
                let reason = if self.overlap.load(Ordering::Acquire) {
                    Some("concurrent")
                } else if self.task.status != "completed"
                    || disk::capture(
                        &self.project.root,
                        &self.project.root_id,
                        path,
                        &mut p,
                        edits,
                    )
                    .is_err()
                {
                    Some("unverified")
                } else {
                    None
                };
                row.reason = reason.map(str::to_owned);
                result.push((path.clone(), p));
            }
            self.task.partial |= row.reason.is_some();
            self.task.files.push(row);
        }
        result
    }

    pub(crate) fn finish(mut self, failed: bool, killed: bool) -> Result<()> {
        let mut db = journal::open()?;
        // Serialize capture completion with new turn registration and undo.
        let _guard = ACTIVE.lock();
        let patches = self.summarize(failed, killed);
        journal::save(&mut db, &self.project, &self.task, patches)
    }
}

#[tauri::command]
pub(crate) async fn vand_review_list(workspace: String) -> Result<Vec<Task>> {
    tokio::task::spawn_blocking(move || {
        let project = Project::current(Path::new(&workspace))?;
        journal::list(&journal::open()?, &project)
    })
    .await
    .map_err(|_| "io")?
}

#[tauri::command]
pub(crate) async fn vand_review_diff(
    workspace: String,
    task_id: String,
    path: String,
) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        let project = Project::current(Path::new(&workspace))?;
        Ok(journal::patch(&journal::open()?, &project, &task_id, &path)?.display(&path))
    })
    .await
    .map_err(|_| "io")?
}

#[tauri::command]
pub(crate) async fn vand_review_decide(
    workspace: String,
    task_id: String,
    path: String,
    decision: String,
) -> Result<()> {
    tokio::task::spawn_blocking(move || {
        let project = Project::current(Path::new(&workspace))?;
        journal::decide(&mut journal::open()?, &project, &task_id, &path, &decision)
    })
    .await
    .map_err(|_| "io")?
}

#[tauri::command]
pub(crate) async fn vand_review_checkpoint(
    workspace: String,
    task_id: String,
    paths: Vec<String>,
    apply: bool,
) -> Result<Vec<String>> {
    tokio::task::spawn_blocking(move || {
        let project = Project::current(Path::new(&workspace))?;
        journal::checkpoint(&mut journal::open()?, &project, &task_id, &paths, apply)
    })
    .await
    .map_err(|_| "io")?
}
