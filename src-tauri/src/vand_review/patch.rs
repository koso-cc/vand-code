//! Codex sends a whole-turn git diff and separately acknowledges each file
//! edit. Only accept a reconstruction if both descriptions agree, byte for
//! byte, including line endings. Never consult HEAD or the index.
use super::{Edit, MAX_BYTES};

const ABSENT: &str = "0000000000000000000000000000000000000000";

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct Patch {
    old: String,
    new: String,
    hunks: String,
    pub stamp: Option<String>,
}

impl Patch {
    pub fn parse(block: &str) -> Option<Self> {
        if block.len() > MAX_BYTES || block.contains('\0') {
            return None;
        }
        let (header, body) = block.split_once("\n@@ ")?;
        let (old, new) = header
            .lines()
            .find_map(|s| s.strip_prefix("index "))?
            .split_ascii_whitespace()
            .next()?
            .split_once("..")?;
        if [old, new]
            .iter()
            .any(|s| s.len() != 40 || !s.bytes().all(|c| c.is_ascii_hexdigit()))
            || old == new
        {
            return None;
        }
        Some(Self {
            old: old.into(),
            new: new.into(),
            hunks: format!("@@ {body}"),
            stamp: None,
        })
    }

    pub fn kind(&self) -> &'static str {
        if self.old == ABSENT {
            "added"
        } else if self.new == ABSENT {
            "deleted"
        } else {
            "modified"
        }
    }

    pub fn counts(&self) -> (usize, usize) {
        (
            self.hunks.lines().filter(|l| l.starts_with('+')).count(),
            self.hunks.lines().filter(|l| l.starts_with('-')).count(),
        )
    }

    pub fn display(&self, path: &str) -> String {
        let old = if self.old == ABSENT {
            "/dev/null".into()
        } else {
            format!("a/{path}")
        };
        let new = if self.new == ABSENT {
            "/dev/null".into()
        } else {
            format!("b/{path}")
        };
        format!("--- {old}\n+++ {new}\n{}", self.hunks)
    }

    pub fn before(&self, after: Option<&str>) -> Option<Option<String>> {
        if oid(after)? != self.new {
            return None;
        }
        let text = reverse(&self.hunks, after.unwrap_or(""))?;
        if self.old == ABSENT && !text.is_empty() {
            return None;
        }
        let original = (self.old != ABSENT).then_some(text);
        (oid(original.as_deref())? == self.old).then_some(original)
    }

    pub fn verified(&self, after: Option<&str>, edits: &[Edit]) -> bool {
        let Some(before) = self.before(after) else {
            return false;
        };
        let mut value = after.map(str::to_owned);
        for edit in edits.iter().rev() {
            value = match (edit.kind.as_str(), value.as_deref()) {
                ("add", Some(new)) if new == edit.diff => None,
                ("delete", None) => Some(edit.diff.clone()),
                ("update", Some(new)) => {
                    let Some(old) = reverse(&edit.diff, new) else {
                        return false;
                    };
                    Some(old)
                }
                _ => return false,
            };
        }
        !edits.is_empty() && before == value
    }
}

fn oid(text: Option<&str>) -> Option<String> {
    match text {
        Some(text) => git2::Oid::hash_object(git2::ObjectType::Blob, text.as_bytes())
            .ok()
            .map(|id| id.to_string()),
        None => Some(ABSENT.into()),
    }
}

// A zero-length range uses the line *before* the insertion point.
fn range(s: &str, sign: char) -> Option<(usize, usize)> {
    let s = s.strip_prefix(sign)?;
    let (start, len) = s.split_once(',').unwrap_or((s, "1"));
    let len = len.parse::<usize>().ok()?;
    Some((
        start
            .parse::<usize>()
            .ok()?
            .checked_sub(usize::from(len != 0))?,
        len,
    ))
}

fn reverse(diff: &str, new: &str) -> Option<String> {
    if diff.is_empty() || new.len() > MAX_BYTES {
        return None;
    }
    let mut lines = new.split_inclusive('\n');
    let mut patch = diff.split_inclusive('\n').peekable();
    let (mut old_pos, mut new_pos) = (0, 0);
    let mut out = String::new();
    while let Some(header) = patch.next() {
        let mut fields = header.split_ascii_whitespace();
        if fields.next()? != "@@" {
            return None;
        }
        let (old_at, old_n) = range(fields.next()?, '-')?;
        let (new_at, new_n) = range(fields.next()?, '+')?;
        if fields.next()? != "@@"
            || new_at < new_pos
            || old_at < old_pos
            || new_at - new_pos != old_at - old_pos
        {
            return None;
        }
        for _ in new_pos..new_at {
            out.push_str(lines.next()?);
        }
        old_pos = old_at;
        new_pos = new_at;
        while patch.peek().is_some_and(|l| !l.starts_with("@@ ")) {
            let raw = patch.next()?;
            let op = *raw.as_bytes().first()?;
            if !matches!(op, b' ' | b'+' | b'-') {
                return None;
            }
            let mut value = &raw[1..];
            if patch
                .peek()
                .is_some_and(|s| s.trim_end() == "\\ No newline at end of file")
            {
                patch.next();
                value = value.strip_suffix('\n')?;
            }
            if op != b'-' {
                if lines.next()? != value {
                    return None;
                }
                new_pos += 1;
            }
            if op != b'+' {
                out.push_str(value);
                old_pos += 1;
            }
        }
        if (old_pos - old_at, new_pos - new_at) != (old_n, new_n) {
            return None;
        }
    }
    out.extend(lines);
    (out.len() <= MAX_BYTES).then_some(out)
}
