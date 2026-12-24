//! Read-only release discovery. A feed cannot choose a download URL, invoke an
//! installer, modify a workspace or acquire the signed-in device's credentials.
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const FEED_URL: &str = "https://raw.githubusercontent.com/koso-cc/vand-code/main/updates/macos-arm64/latest.json";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const FEED_URL: &str = "https://raw.githubusercontent.com/koso-cc/vand-code/main/updates/macos-x64/latest.json";
#[cfg(not(target_os = "macos"))]
const FEED_URL: &str = "https://raw.githubusercontent.com/koso-cc/vand-code/main/updates/windows-x64/latest.json";
const MAX_BYTES: usize = 16 * 1024;
const INVALID: &str = "VandReleaseInvalid";
const UNAVAILABLE: &str = "VandReleaseUnavailable";

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Release {
    version: String,
    published: bool,
    signed: bool,
    notes: Vec<String>,
    size: u64,
    sha256: String,
    #[serde(skip_deserializing)]
    newer: bool,
}

// Use the stable platform channel only. A non-canonical or prerelease version
// cannot supersede a stable build.
fn version_parts(s: &str) -> Result<[u32; 3], &'static str> {
    let mut numbers = [0; 3];
    let mut parts = s.split('.');
    for target in &mut numbers {
        let part = parts.next().ok_or(INVALID)?;
        *target = part.parse().map_err(|_| INVALID)?;
        if target.to_string() != part {
            return Err(INVALID);
        }
    }
    if parts.next().is_some() {
        return Err(INVALID);
    }
    Ok(numbers)
}

fn parse_release(bytes: &[u8], current: &str) -> Result<Release, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err(INVALID);
    }
    let mut release: Release = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let version = version_parts(&release.version)?;
    release.newer = version > version_parts(current)?;
    if release.notes.len() > 12
        || release.notes.iter().any(|s| {
            s.trim().is_empty()
                || s.chars().count() > 240
                || s.chars().any(|c| {
                    c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                })
        })
    {
        return Err(INVALID);
    }
    if release.published {
        // V& Code builds before 1.0 are private. A stale or misconfigured
        // manifest must never advertise one as a public download.
        if version[0] == 0
            || !(1..=4_294_967_295).contains(&release.size)
            || release.sha256.len() != 64
            || !release.sha256.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(INVALID);
        }
    } else if release.size != 0 || release.signed || !release.sha256.is_empty() {
        return Err(INVALID);
    }
    Ok(release)
}

#[tauri::command]
pub(crate) async fn vand_check_update() -> Result<Release, &'static str> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(9))
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let mut response = client
        .get(FEED_URL)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(UNAVAILABLE);
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or("");
    // GitHub raw serves .json as text/plain. Still validate the complete strict JSON schema.
    if !["application/json", "text/plain"].iter().any(|mime| content_type.trim().eq_ignore_ascii_case(mime))
        || response
            .content_length()
            .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err(INVALID);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > MAX_BYTES - body.len() {
            return Err(INVALID);
        }
        body.extend_from_slice(&chunk);
    }
    parse_release(&body, env!("CARGO_PKG_VERSION"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn manifest() -> serde_json::Value {
        json!({"version":"1.10.1","published":true,"signed":true,"notes":["优化分组"],"size":124,"sha256":"a".repeat(64)})
    }

    #[test]
    fn vand_release_orders_versions_numerically() {
        let body = manifest().to_string();
        for (installed, newer) in [("1.9.9", true), ("1.10.1", false), ("2.0.0", false)] {
            assert_eq!(
                parse_release(body.as_bytes(), installed).unwrap().newer,
                newer
            );
        }
        for malformed in [
            "1.0",
            "1.01.1",
            "v1.0.0",
            "1.0.0-beta",
            "1.0.0.0",
            "1.-1.0",
            "1.4294967296.0",
        ] {
            assert!(version_parts(malformed).is_err());
        }
    }

    #[test]
    fn vand_release_keeps_previews_private() {
        let mut value = manifest();
        value["version"] = json!("0.3.0");
        assert!(parse_release(value.to_string().as_bytes(), "0.2.0").is_err());
        value["published"] = json!(false);
        value["size"] = json!(0);
        value["signed"] = json!(false);
        value["sha256"] = json!("");
        let checked = parse_release(value.to_string().as_bytes(), "0.2.0").unwrap();
        assert!(!checked.published && checked.newer);
        value["size"] = json!(5);
        assert!(parse_release(value.to_string().as_bytes(), "0.2.0").is_err());
    }

    #[test]
    fn vand_release_rejects_invalid_and_unexpected_data() {
        for (field, bad) in [
            ("url", json!("https://example.test/")),
            ("newer", json!(true)),
            ("sha256", json!("g".repeat(64))),
            ("sha256", json!("1234")),
            ("size", json!(0)),
            ("size", json!(4_294_967_296u64)),
            ("notes", json!(["A\u{202e}B"])),
            ("notes", json!(["a".repeat(241)])),
            ("notes", json!(vec!["abc"; 13])),
        ] {
            let mut input = manifest();
            input[field] = bad;
            assert!(
                parse_release(input.to_string().as_bytes(), "0.3.0").is_err(),
                "{field}"
            );
        }
        let mut body = manifest().to_string();
        body.push_str(&" ".repeat(MAX_BYTES));
        assert!(parse_release(body.as_bytes(), "0.3.0").is_err());
        assert!(parse_release(b"<html>", "0.3.0").is_err());
    }
}
