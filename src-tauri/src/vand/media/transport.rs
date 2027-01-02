use super::{valid_task_id, Kind, Result, Status, MAX_IMAGE_BYTES};
use reqwest::{Client, ClientBuilder, StatusCode};
use serde_json::Value;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

const GATEWAY: &str = "https://media-api.vand.app/v1";
const MAX_JSON_BYTES: usize = 256 * 1024;

pub(super) fn client_builder() -> ClientBuilder {
    Client::builder()
        .user_agent(concat!("VandCode/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
}

pub(super) struct Gateway {
    pub(super) client: Client,
    pub(super) base: String,
}

impl Gateway {
    pub(super) fn new() -> Result<Self> {
        Ok(Self {
            client: client_builder()
                .https_only(true)
                .build()
                .map_err(|_| "media_network")?,
            base: GATEWAY.into(),
        })
    }

    pub(super) async fn submit(
        &self,
        key: &str,
        group: i64,
        kind: Kind,
        has_references: bool,
        payload: &Value,
    ) -> Result<String> {
        let suffix = match (kind, has_references) {
            (Kind::Image, false) => "images/generations/async",
            (Kind::Image, true) => "images/edits/async",
            (Kind::Video, _) => "videos",
            (Kind::Audio, false) => "audio/speech",
            (Kind::Music, false) => "music",
            _ => return Err("media_invalid_request"),
        };
        let request = self
            .client
            .post(format!("{}/vand/groups/{group}/{suffix}", self.base))
            .bearer_auth(key)
            .json(payload);
        let audio = matches!(kind, Kind::Audio | Kind::Music);
        let request = if audio {
            request.header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
        } else {
            request
        };
        let response = request.send().await.map_err(|_| "media_submit_uncertain")?;
        let status = response.status();
        let bytes = bounded_body(response, MAX_JSON_BYTES)
            .await
            .map_err(|_| "media_submit_uncertain")?;
        let body = serde_json::from_slice::<Value>(&bytes);
        if audio && (status.is_success() || status == StatusCode::GATEWAY_TIMEOUT) {
            let snapshot = body.map_err(|_| "media_submit_uncertain")?;
            return audio_id(&snapshot, kind)
                .map(str::to_owned)
                .map_err(|_| "media_submit_uncertain");
        }
        if !status.is_success() {
            // Providers can attach acceptance or unknown-outcome evidence to an
            // HTTP rejection. Preserve the signal without returning its text.
            let code = body
                .as_ref()
                .ok()
                .and_then(|body| body.pointer("/error/code"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if body.as_ref().is_ok_and(|body| submitted_id(body).is_ok())
                || code.contains("uncertain")
                || code.contains("outcome_unknown")
                || code.contains("accepted")
            {
                return Err("media_submit_uncertain");
            }
            return Err(submit_status_error(status));
        }
        let body = body.map_err(|_| "media_submit_uncertain")?;
        submitted_id(&body).map(str::to_owned)
    }

    pub(super) async fn poll(&self, key: &str, kind: Kind, id: &str) -> Result<Option<Value>> {
        let resource = match kind {
            Kind::Image => "images/tasks",
            Kind::Video => "videos",
            Kind::Audio => "audio/tasks",
            Kind::Music => "music",
        };
        let response = self
            .client
            .get(format!("{}/{resource}/{id}", self.base))
            .header(reqwest::header::CACHE_CONTROL, "no-store")
            .bearer_auth(key)
            .send()
            .await
            .map_err(|_| "media_network")?;
        if matches!(response.status(), StatusCode::NOT_FOUND | StatusCode::GONE) {
            return Ok(None);
        }
        require_success(response.status())?;
        let bytes = bounded_body(response, MAX_JSON_BYTES).await?;
        let body = serde_json::from_slice(&bytes).map_err(|_| "media_protocol")?;
        if matches!(kind, Kind::Audio | Kind::Music) && audio_id(&body, kind)? != id {
            return Err("media_protocol");
        }
        Ok(Some(body))
    }

    pub(super) async fn video_content(&self, key: &str, id: &str) -> Result<Vec<u8>> {
        let response = self
            .client
            .get(format!("{}/videos/{id}/content", self.base))
            .bearer_auth(key)
            .timeout(Duration::from_secs(180))
            .send()
            .await
            .map_err(|_| "media_download")?;
        require_success(response.status())?;
        bounded_body(response, Kind::Video.byte_limit()).await
    }
}

fn task_body(body: &Value) -> &Value {
    if body.get("status").is_none() && body.get("data").is_some_and(Value::is_object) {
        &body["data"]
    } else {
        body
    }
}

pub(super) fn submitted_id(body: &Value) -> Result<&str> {
    let body = task_body(body);
    let mut found = None;
    for field in ["task_id", "request_id", "id"] {
        if let Some(value) = body.get(field) {
            let id = value
                .as_str()
                .filter(|id| valid_task_id(id))
                .ok_or("media_submit_uncertain")?;
            if found.is_some_and(|previous| previous != id) {
                return Err("media_submit_uncertain");
            }
            found = Some(id);
        }
    }
    found.ok_or("media_submit_uncertain")
}

pub(super) fn task_status(body: &Value) -> Result<Status> {
    match task_body(body).get("status").and_then(Value::as_str) {
        Some("queued" | "pending" | "submitted") => Ok(Status::Queued),
        Some("running" | "processing" | "in_progress") => Ok(Status::Running),
        Some("completed" | "done" | "succeeded" | "success") => Ok(Status::Completed),
        Some("failed" | "error" | "cancelled" | "canceled" | "rejected") => Ok(Status::Failed),
        Some("expired") => Ok(Status::Expired),
        _ => Err("media_protocol"),
    }
}

pub(super) fn audio_id(body: &Value, kind: Kind) -> Result<&str> {
    let body = task_body(body);
    let expected = match kind {
        Kind::Audio => "speech",
        Kind::Music => "music",
        _ => return Err("media_protocol"),
    };
    let id = submitted_id(body).map_err(|_| "media_protocol")?;
    if body["object"] != "audio.task" || body["type"] != expected || body["id"] != id {
        return Err("media_protocol");
    }
    task_status(body)?;
    Ok(id)
}

pub(super) fn audio_urls<'a>(body: &'a Value, kind: Kind, id: &str) -> Result<Vec<&'a str>> {
    let body = task_body(body);
    let (expected, limit) = match kind {
        Kind::Audio => ("speech", 1),
        Kind::Music => ("music", 4),
        _ => return Err("media_protocol"),
    };
    if body["object"] != "audio.task" || body["type"] != expected || body["id"] != id {
        return Err("media_protocol");
    }
    let mut urls = Vec::new();
    for item in body["data"].as_array().ok_or("media_protocol")? {
        if item["kind"] == "text" {
            continue;
        }
        if item["kind"] != "audio" || urls.len() >= limit {
            return Err("media_protocol");
        }
        let url = item["url"].as_str().ok_or("media_protocol")?;
        storage_url(url)?;
        urls.push(url);
    }
    if urls.is_empty() {
        return Err("media_protocol");
    }
    Ok(urls)
}

// Only consume a result from the authenticated poll of this exact task. Raw
// URLs never reach the webview and the pinned asset downloader sends no key.
pub(super) fn video_result<'a>(body: &'a Value, task: &str) -> Result<Option<&'a str>> {
    let body = task_body(body);
    if task_status(body)? != Status::Completed
        || submitted_id(body).map_err(|_| "media_protocol")? != task
    {
        return Err("media_protocol");
    }
    let Some(raw) = body
        .get("video_url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| body.pointer("/data/0/url").and_then(Value::as_str))
    else {
        return Ok(None);
    };
    let url = storage_url(raw)?;
    if url.path().ends_with(&format!("/videos/{task}/content")) {
        return Ok(None);
    }
    Ok(Some(raw))
}

pub(super) fn image_url(body: &Value) -> Result<&str> {
    let body = task_body(body);
    if let Some(data) = body.pointer("/result/data").and_then(Value::as_array) {
        if data.len() != 1 {
            return Err("media_protocol");
        }
        return data[0]
            .get("url")
            .and_then(Value::as_str)
            .ok_or("media_protocol");
    }
    body.get("image_url")
        .and_then(Value::as_str)
        .ok_or("media_protocol")
}

pub(super) fn submit_status_error(status: StatusCode) -> &'static str {
    match status.as_u16() {
        400 | 422 => "media_invalid_request",
        401 => "media_unauthorized",
        402 => "media_payment_required",
        403 => "media_forbidden",
        404 | 405 => "media_endpoint_unavailable",
        413 => "media_too_large",
        429 => "media_rate_limited",
        // A timeout, redirect, conflict or server failure can follow acceptance.
        _ => "media_submit_uncertain",
    }
}

fn require_success(status: StatusCode) -> Result<()> {
    if status == StatusCode::OK {
        return Ok(());
    }
    Err(match status.as_u16() {
        401 => "media_unauthorized",
        403 => "media_forbidden",
        429 => "media_rate_limited",
        404 | 410 => "media_task_expired",
        _ => "media_gateway",
    })
}

pub(super) async fn bounded_body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err("media_too_large");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "media_download")? {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return Err("media_too_large");
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) fn storage_url(raw: &str) -> Result<reqwest::Url> {
    if raw.len() > 8192 {
        return Err("media_unsafe_download");
    }
    let url = reqwest::Url::parse(raw).map_err(|_| "media_unsafe_download")?;
    let host = url.host_str().ok_or("media_unsafe_download")?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
        || url.fragment().is_some()
        || host.ends_with('.')
        || !host.contains('.')
        || host.parse::<IpAddr>().is_ok()
        || host.starts_with('[')
    {
        return Err("media_unsafe_download");
    }
    Ok(url)
}

pub(super) fn validate_video_input_url(raw: &str) -> Result<()> {
    let (_, url_tail) = raw.split_once("://").ok_or("media_invalid_request")?;
    let authority = url_tail.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty()
        || authority.contains('@')
        || raw
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\')
    {
        return Err("media_invalid_request");
    }
    // The gateway must validate where the URL resolves before upstream fetches it.
    // The desktop only checks the URL syntax and never fetches these inputs.
    storage_url(raw)
        .map(|_| ())
        .map_err(|_| "media_invalid_request")
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)) || (b == 88 && c == 99)))
        || (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
        || (a == 203 && b == 0 && c == 113))
}

fn public_v6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    // Only globally routed unicast, excluding transition/documentation ranges.
    (segments[0] & 0xe000) == 0x2000
        && !(segments[0] == 0x2001 && (segments[1] < 0x0200 || segments[1] == 0x0db8))
        && segments[0] != 0x2002
        && !(segments[0] == 0x3fff && segments[1] < 0x1000)
}

pub(super) fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => public_v6(ip),
    }
}

pub(super) async fn download_image(raw: &str) -> Result<Vec<u8>> {
    download_asset(raw, MAX_IMAGE_BYTES).await
}

pub(super) async fn download_asset(raw: &str, limit: usize) -> Result<Vec<u8>> {
    let url = storage_url(raw)?;
    let host = url.host_str().ok_or("media_unsafe_download")?;
    let addresses: Vec<_> = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::net::lookup_host((host, 443)),
    )
    .await
    .map_err(|_| "media_download")?
    .map_err(|_| "media_download")?
    .take(32)
    .collect();
    if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
        return Err("media_unsafe_download");
    }
    // Pin the validated DNS answers and bypass proxies so rebinding cannot send
    // downloads to loopback/private networks. Never attach the device key here.
    let client = client_builder()
        .https_only(true)
        .no_proxy()
        .resolve_to_addrs(host, &addresses)
        .build()
        .map_err(|_| "media_download")?;
    let response = client.get(url).send().await.map_err(|_| "media_download")?;
    require_success(response.status())?;
    bounded_body(response, limit).await
}
