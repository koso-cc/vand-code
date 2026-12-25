//! V& Code private feedback. Device credentials stay in the active native session.
use super::{http_client, read_body, AUTH};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::LazyLock;
use uuid::Uuid;

const ENDPOINT: &str = "https://vand.app/api/v1/desktop/feedback";

#[derive(Serialize)]
pub(crate) struct Context {
    session: String,
    scope: String,
}

// An opaque per-authorization namespace. No email, device key or session token
// is saved with diagnostics. A different login always starts opted out.
#[tauri::command]
pub(crate) fn vand_feedback_context() -> Result<Context, &'static str> {
    let auth = AUTH.lock();
    let session = auth
        .session
        .as_ref()
        .filter(|s| s.expires_at > Utc::now())
        .ok_or("auth")?;
    let mut scope = Sha256::new();
    scope.update(b"vand.feedback.scope.v1\0");
    scope.update(session.profile.email.as_bytes());
    scope.update([0]);
    scope.update(session.profile.expires_at.as_bytes());
    Ok(Context {
        session: session.id.to_string(),
        scope: format!("{:x}", scope.finalize()),
    })
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Diagnostic {
    source: String,
    kind: String,
    location: String,
    count: u32,
    first_at: String,
    last_at: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Feedback {
    event_id: String,
    category: String,
    message: String,
    version: String,
    platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    diagnostic: Option<Diagnostic>,
}

#[derive(Deserialize)]
struct Receipt {
    code: i64,
    data: Option<Ticket>,
}
#[derive(Deserialize)]
struct Ticket {
    id: u64,
}

impl Feedback {
    fn valid(&self) -> bool {
        static VERSION: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new(r"^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$").unwrap());
        static POSITION: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(r"^(?:[0-9]{1,8}:[0-9]{1,8}|[0-9a-f]{8,16})$").unwrap()
        });
        static SECRET: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(r"(?i)(?:sk-[a-z0-9_-]{8,}|bearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*\S+)").unwrap()
        });
        if !Uuid::parse_str(&self.event_id).is_ok_and(|v| v.to_string() == self.event_id)
            || !VERSION.is_match(&self.version)
            || !matches!(
                self.platform.as_str(),
                "windows" | "macos" | "linux" | "other"
            )
        {
            return false;
        }
        match self.category.as_str() {
            "automatic" => {
                if self.diagnostic.is_none() || !self.message.is_empty() {
                    return false;
                }
            }
            "bug" | "suggestion" | "other" => {
                if self.message.trim().is_empty()
                    || self.message.chars().count() > 2000
                    || SECRET.is_match(&self.message)
                {
                    return false;
                }
            }
            _ => return false,
        }
        let Some(d) = &self.diagnostic else {
            return true;
        };
        let (Ok(first), Ok(last)) = (
            DateTime::parse_from_rfc3339(&d.first_at),
            DateTime::parse_from_rfc3339(&d.last_at),
        ) else {
            return false;
        };
        first <= last
            && d.first_at.len() <= 30
            && d.last_at.len() <= 30
            && (1..=1_000_000).contains(&d.count)
            && matches!(
                d.source.as_str(),
                "render" | "error" | "unhandledrejection" | "boot" | "native" | "engine"
            )
            && matches!(
                d.kind.as_str(),
                "Error"
                    | "TypeError"
                    | "ReferenceError"
                    | "RangeError"
                    | "SyntaxError"
                    | "URIError"
                    | "EvalError"
                    | "ChunkLoadError"
                    | "BootTimeout"
                    | "EngineError"
                    | "NativePanic"
            )
            && (d.location.is_empty() || POSITION.is_match(&d.location))
    }
}

#[tauri::command]
pub(crate) async fn vand_submit_feedback(
    session: String,
    feedback: Feedback,
) -> Result<u64, &'static str> {
    if !feedback.valid() {
        return Err("invalid");
    }
    let (key, id) = super::current_credential().map_err(|_| "auth")?;
    if session != id.to_string() {
        return Err("auth");
    }
    let response = http_client()
        .map_err(|_| "network")?
        .post(ENDPOINT)
        .bearer_auth(key)
        .json(&feedback)
        .send()
        .await
        .map_err(|_| "network")?;
    match response.status().as_u16() {
        200..=299 => (),
        401 | 403 => return Err("auth"),
        400 | 413 | 422 => return Err("invalid"),
        429 => return Err("limited"),
        _ => return Err("network"),
    }
    let body = read_body(response).await.map_err(|_| "network")?;
    let receipt: Receipt = serde_json::from_slice(&body).map_err(|_| "network")?;
    receipt
        .data
        .filter(|t| receipt.code == 0 && t.id > 0)
        .map(|t| t.id)
        .ok_or("network")
}

// A panic may take down the webview. Leave one empty marker for the next
// startup. Never copy the panic payload, backtrace or file paths into it.
const PANIC_MARKER: &str = "vand-native-panic.flag";
pub(crate) fn install_panic_marker() {
    let path = crate::paths::app_home().join(PANIC_MARKER);
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = std::fs::File::create_new(&path);
        previous(info);
    }));
}
#[tauri::command]
pub(crate) fn vand_take_panic_marker() -> bool {
    std::fs::remove_file(crate::paths::app_home().join(PANIC_MARKER)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn event() -> Value {
        json!({"event_id":Uuid::new_v4().to_string(),"category":"automatic","message":"","version":"1.1.0","platform":"macos",
        "diagnostic":{"source":"render","kind":"TypeError","location":"124:18","count":1,"first_at":"2026-12-24T16:23:00.000Z","last_at":"2026-12-24T16:23:00.000Z"}})
    }
    fn allowed(input: Value) -> bool {
        serde_json::from_value::<Feedback>(input).is_ok_and(|f| f.valid())
    }

    #[test]
    fn vand_feedback_rejects_raw_content_and_unknown_fields() {
        assert!(allowed(event()));
        for (key, value) in [
            ("message", "data"),
            ("platform", "email"),
            ("version", "1.1.0 and more"),
            ("session", "abc"),
        ] {
            let mut sample = event();
            sample[key] = json!(value);
            assert!(!allowed(sample));
        }
        for (key, value) in [
            ("source", "script"),
            ("kind", "other"),
            ("location", "/private/test.js:3"),
            ("stack", "source"),
            ("first_at", "not-a-time"),
        ] {
            let mut sample = event();
            sample["diagnostic"][key] = json!(value);
            assert!(!allowed(sample));
        }
    }
    #[test]
    fn vand_feedback_manual_message_is_bounded() {
        let mut sample = event();
        sample["category"] = json!("suggestion");
        sample["diagnostic"] = Value::Null;
        for s in [
            "  ",
            "sk-example12345",
            "Bearer secret",
            "password=example",
            &"文".repeat(2001),
        ] {
            sample["message"] = json!(s);
            assert!(!allowed(sample.clone()));
        }
        sample["message"] = json!("希望有快捷入口");
        assert!(allowed(sample));
    }
}
