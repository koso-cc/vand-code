//! Native Canvas media. Only opaque task/asset IDs and validated media bytes cross IPC.
//! Device keys and gateway responses stay native. Prompts are never persisted or logged.

pub(crate) mod director;
mod speech;
pub(crate) mod store;
#[cfg(test)]
mod tests;
mod transport;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::future::Future;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;

type Result<T> = std::result::Result<T, &'static str>;
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES: usize = 64 * 1024 * 1024;
const MAX_AUDIO_BYTES: usize = 20 * 1024 * 1024;
const MAX_REFERENCES: usize = 4;
const MAX_PROMPT_BYTES: usize = 32 * 1024;
// Bound concurrent buffering, decoding, IPC reads and uploads across all accounts.
static OPERATIONS: Semaphore = Semaphore::const_new(2);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Image,
    Video,
    Audio,
    Music,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Video => "video",
            Self::Audio => "audio",
            Self::Music => "music",
        }
    }

    fn byte_limit(self) -> usize {
        match self {
            Self::Image => MAX_IMAGE_BYTES,
            Self::Video => MAX_VIDEO_BYTES,
            Self::Audio | Self::Music => MAX_AUDIO_BYTES,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioOptions {
    voice: Option<String>,
    format: Option<String>,
    instrumental: Option<bool>,
}

#[derive(Deserialize)]
#[serde(
    tag = "mode",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum VideoOptions {
    Extend {
        previous_video_url: String,
    },
    FirstLastFrame {
        first_frame_url: String,
        last_frame_url: Option<String>,
    },
}

// Deliberately has no Debug implementation, to keep prompts out of diagnostics.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MediaRequest {
    group: i64,
    kind: Kind,
    model: String,
    prompt: String,
    size: Option<String>,
    resolution: Option<String>,
    duration: Option<u32>,
    aspect_ratio: Option<String>,
    references: Vec<String>,
    audio_options: Option<AudioOptions>,
    video_options: Option<VideoOptions>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Asset {
    id: String,
    mime: String,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Submitted {
    task_id: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Queued,
    Running,
    Completed,
    Failed,
    Expired,
}

#[derive(Debug, Serialize)]
pub(crate) struct PollResult {
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    asset: Option<Asset>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tracks: Vec<Asset>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
}

impl PollResult {
    fn completed(asset: Asset) -> Self {
        Self {
            status: Status::Completed,
            asset: Some(asset),
            tracks: Vec::new(),
            error: None,
        }
    }

    fn status(status: Status) -> Self {
        let error = match status {
            Status::Failed => Some("media_task_failed"),
            Status::Expired => Some("media_task_expired"),
            _ => None,
        };
        Self {
            status,
            asset: None,
            tracks: Vec::new(),
            error,
        }
    }
}

fn authorize(email: &str, group: Option<i64>) -> Result<String> {
    if email.is_empty() || email.len() > 320 || email.chars().any(char::is_control) {
        return Err("media_unauthorized");
    }
    super::active_key_for(group, Some(email)).map_err(|_| "media_unauthorized")
}

fn valid_task_id(id: &str) -> bool {
    (1..=200).contains(&id.len())
        && id
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'-')
}

impl MediaRequest {
    fn validate(&self) -> Result<()> {
        if !(1..=9_007_199_254_740_991).contains(&self.group)
            || self.model.is_empty()
            || self.model.len() > 200
            || !self
                .model
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b"-_.:/".contains(&ch))
            || self.prompt.trim().is_empty()
            || self.prompt.len() > MAX_PROMPT_BYTES
            || self.prompt.contains('\0')
            || self.references.len() > MAX_REFERENCES
            || self.references.iter().any(|id| !store::valid_asset_id(id))
        {
            return Err("media_invalid_request");
        }
        if let Some(options) = &self.video_options {
            self.validate_video_options(options)?;
        }
        if matches!(self.kind, Kind::Audio | Kind::Music) {
            let options = self.audio_options.as_ref().ok_or("media_invalid_request")?;
            let allowed = match self.kind {
                Kind::Audio => {
                    self.model == "muse-tts"
                        && self.prompt.chars().count() <= 1000
                        && matches!(
                            options.voice.as_deref(),
                            Some(
                                "alloy"
                                    | "aria"
                                    | "coral"
                                    | "nova"
                                    | "shimmer"
                                    | "sage"
                                    | "echo"
                                    | "helio"
                                    | "onyx"
                                    | "fable"
                            )
                        )
                        && matches!(options.format.as_deref(), Some("mp3" | "wav"))
                        && options.instrumental.is_none()
                }
                Kind::Music => {
                    matches!(
                        self.model.as_str(),
                        "suno-v6" | "suno-v6-mini" | "suno-v6-wild"
                    ) && self.prompt.chars().count() <= 3000
                        && options.instrumental.is_some()
                        && options.voice.is_none()
                        && options.format.is_none()
                }
                _ => false,
            };
            if !allowed
                || self.group != 15
                || !self.references.is_empty()
                || self.size.is_some()
                || self.resolution.is_some()
                || self.aspect_ratio.is_some()
                || self.duration.is_some()
            {
                return Err("media_invalid_request");
            }
            return Ok(());
        }
        if self.audio_options.is_some() {
            return Err("media_invalid_request");
        }
        for value in [&self.size, &self.resolution, &self.aspect_ratio]
            .into_iter()
            .flatten()
        {
            if value.is_empty()
                || value.len() > 32
                || !value
                    .bytes()
                    .all(|ch| ch.is_ascii_alphanumeric() || b"-_:x.".contains(&ch))
            {
                return Err("media_invalid_request");
            }
        }
        if self
            .duration
            .is_some_and(|duration| !(1..=60).contains(&duration))
            || (self.kind == Kind::Image && self.duration.is_some())
        {
            return Err("media_invalid_request");
        }
        Ok(())
    }

    fn validate_video_options(&self, options: &VideoOptions) -> Result<()> {
        if self.kind != Kind::Video
            || self.group != 15
            || !self.references.is_empty()
            || self.size.is_some()
        {
            return Err("media_invalid_request");
        }
        match options {
            VideoOptions::Extend { previous_video_url }
                if self.model == "muse-video-2.0"
                    && self.resolution.is_none()
                    && self
                        .duration
                        .is_some_and(|seconds| (4..=15).contains(&seconds))
                    && matches!(
                        self.aspect_ratio.as_deref(),
                        None | Some("16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9")
                    ) =>
            {
                transport::validate_video_input_url(previous_video_url)
            }
            VideoOptions::FirstLastFrame {
                first_frame_url,
                last_frame_url,
            } if self.model == "sd14-seedance-2.0-fast"
                && matches!(self.resolution.as_deref(), Some("480p" | "720p"))
                && self
                    .duration
                    .is_some_and(|seconds| (4..=15).contains(&seconds))
                && self.aspect_ratio.is_none() =>
            {
                transport::validate_video_input_url(first_frame_url)?;
                if let Some(last_frame_url) = last_frame_url {
                    transport::validate_video_input_url(last_frame_url)?;
                }
                Ok(())
            }
            _ => Err("media_invalid_request"),
        }
    }

    fn payload(&self, references: Vec<String>) -> Value {
        if let Some(options) = &self.audio_options {
            if self.kind == Kind::Audio {
                return json!({"model":self.model,"input":self.prompt,"voice":options.voice,"response_format":options.format,"async":true});
            }
            return json!({"model":self.model,"prompt":self.prompt,"instrumental":options.instrumental,"async":true});
        }
        let mut body = json!({"model": self.model, "prompt": self.prompt});
        if self.kind == Kind::Image {
            body["n"] = json!(1);
        }
        for (name, value) in [
            ("size", &self.size),
            ("resolution", &self.resolution),
            ("aspect_ratio", &self.aspect_ratio),
        ] {
            if let Some(value) = value {
                body[name] = json!(value);
            }
        }
        if let Some(duration) = self.duration {
            body["duration"] = json!(duration);
        }
        match &self.video_options {
            Some(VideoOptions::Extend { previous_video_url }) => {
                body["previous_video"] = json!(previous_video_url);
            }
            Some(VideoOptions::FirstLastFrame {
                first_frame_url,
                last_frame_url,
            }) => {
                body["first_image_url"] = json!(first_frame_url);
                if let Some(last_frame_url) = last_frame_url {
                    body["last_image_url"] = json!(last_frame_url);
                }
            }
            None => {}
        }
        if !references.is_empty() {
            // Both gateway image edits and video creation accept this JSON field.
            body["images"] = json!(references);
        }
        body
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| "media_internal")?
}

async fn account_result<T>(email: &str, work: impl Future<Output = Result<T>>) -> Result<T> {
    let result = work.await?;
    // A late response must not disclose the previous account's media after a switch.
    authorize(email, None)?;
    Ok(result)
}

fn reference_images(store: &store::MediaStore, ids: &[String]) -> Result<Vec<String>> {
    let mut total = 0usize;
    let mut references = Vec::with_capacity(ids.len());
    for id in ids {
        let (asset, bytes) = store.read(id)?;
        if !asset.mime.starts_with("image/") {
            return Err("media_reference_not_image");
        }
        total = total.checked_add(bytes.len()).ok_or("media_too_large")?;
        if total > MAX_IMAGE_BYTES {
            return Err("media_too_large");
        }
        references.push(format!(
            "data:{};base64,{}",
            asset.mime,
            STANDARD.encode(bytes)
        ));
    }
    Ok(references)
}

#[tauri::command]
pub(crate) async fn vand_media_submit(email: String, request: MediaRequest) -> Result<Submitted> {
    let _permit = OPERATIONS.try_acquire().map_err(|_| "media_busy")?;
    request.validate()?;
    authorize(&email, Some(request.group))?;
    let store = store::MediaStore::for_account(&email)?;
    let ids = request.references.clone();
    let references = blocking(move || reference_images(&store, &ids)).await?;
    let has_references = !references.is_empty();
    let payload = request.payload(references);
    let key = authorize(&email, Some(request.group))?;
    let gateway = transport::Gateway::new()?;
    // Paid submissions run exactly once. Even a successful remote acceptance can
    // be followed by a lost response, so every post-send ambiguity is explicit.
    let task_id = gateway
        .submit(&key, request.group, request.kind, has_references, &payload)
        .await?;
    // Preserve the accepted ID even if the active account changed while submitting.
    Ok(Submitted { task_id })
}

#[tauri::command]
pub(crate) async fn vand_media_poll(
    email: String,
    kind: Kind,
    task_id: String,
    video_workflow: Option<bool>,
) -> Result<PollResult> {
    let _permit = OPERATIONS.try_acquire().map_err(|_| "media_busy")?;
    if !valid_task_id(&task_id) {
        return Err("media_invalid_task_id");
    }
    let audio = matches!(kind, Kind::Audio | Kind::Music);
    let key = authorize(&email, audio.then_some(15))?;
    account_result(&email, async {
        let store = store::MediaStore::for_account(&email)?;
        let cached_store = store.clone();
        let cached_id = task_id.clone();
        if audio {
            if let Some(tracks) =
                blocking(move || cached_store.completed_audio(kind, &cached_id)).await?
            {
                return audio_result(tracks);
            }
        } else if let Some(asset) =
            blocking(move || cached_store.completed(kind, &cached_id)).await?
        {
            return Ok(PollResult::completed(asset));
        }
        let gateway = transport::Gateway::new()?;
        let Some(body) = gateway.poll(&key, kind, &task_id).await? else {
            return Ok(PollResult::status(Status::Expired));
        };
        let status = transport::task_status(&body)?;
        if status != Status::Completed {
            return Ok(PollResult::status(status));
        }
        let bytes = match kind {
            Kind::Image => transport::download_image(transport::image_url(&body)?).await?,
            Kind::Video if video_workflow == Some(true) => {
                match transport::video_result(&body, &task_id)? {
                    Some(url) => transport::download_asset(url, MAX_VIDEO_BYTES).await?,
                    None => gateway.video_content(&key, &task_id).await?,
                }
            }
            Kind::Video => gateway.video_content(&key, &task_id).await?,
            Kind::Audio | Kind::Music => {
                let mut tracks = Vec::new();
                let mut total = 0;
                for url in transport::audio_urls(&body, kind, &task_id)? {
                    let bytes = transport::download_asset(url, MAX_AUDIO_BYTES).await?;
                    total += bytes.len();
                    if total > MAX_VIDEO_BYTES {
                        return Err("media_too_large");
                    }
                    tracks.push(bytes);
                }
                return audio_result(
                    blocking(move || store.save_audio(kind, &task_id, &tracks)).await?,
                );
            }
        };
        let asset = blocking(move || store.save_completed(kind, &task_id, &bytes)).await?;
        Ok(PollResult::completed(asset))
    })
    .await
}

fn audio_result(tracks: Vec<Asset>) -> Result<PollResult> {
    let mut result = PollResult::completed(tracks.first().ok_or("media_protocol")?.clone());
    result.tracks = tracks;
    Ok(result)
}

// Only invoked from local audio tools. Never route local speech through a paid gateway.
#[tauri::command]
pub(crate) async fn vand_media_voices(email: String) -> Result<Vec<speech::Voice>> {
    authorize(&email, None)?;
    account_result(&email, blocking(speech::voices)).await
}

fn validate_speech(text: &str, voice: &str, rate: f64) -> Result<()> {
    if text.trim().is_empty()
        || text.chars().count() > 1000
        || text.contains('\0')
        || voice.len() > 1024
        || voice.chars().any(char::is_control)
        || !(0.5..=2.).contains(&rate)
    {
        return Err("media_invalid_request");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn vand_media_speech(
    email: String,
    text: String,
    voice: String,
    rate: f64,
) -> Result<Asset> {
    let _permit = OPERATIONS.try_acquire().map_err(|_| "media_busy")?;
    validate_speech(&text, &voice, rate)?;
    authorize(&email, None)?;
    let store = store::MediaStore::for_account(&email)?;
    account_result(
        &email,
        blocking(move || {
            let bytes = speech::render(&text, &voice, rate)?;
            store.save(&bytes, Some(Kind::Audio))
        }),
    )
    .await
}

// Binary IPC avoids serialising every PCM sample as a JSON number. A two-byte
// big-endian length prefixes the UTF-8 account name. No path or MIME is trusted.
fn capture_parts(packet: &[u8]) -> Result<(&str, Kind, &[u8])> {
    let [hi, lo, rest @ ..] = packet else {
        return Err("media_invalid_request");
    };
    let len = u16::from_be_bytes([*hi, *lo]) as usize;
    if !(1..=320).contains(&len) || rest.len() <= len {
        return Err("media_invalid_request");
    }
    let (owner, data) = rest.split_at(len);
    let email = std::str::from_utf8(owner).map_err(|_| "media_invalid_request")?;
    let kind = if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE") {
        Kind::Audio
    } else if data.starts_with(&[0xff, 0xd8, 0xff]) {
        Kind::Image
    } else {
        return Err("media_invalid_format");
    };
    if data.len() > kind.byte_limit() {
        return Err("media_too_large");
    }
    Ok((email, kind, data))
}

#[tauri::command]
pub(crate) async fn vand_media_capture(request: tauri::ipc::Request<'_>) -> Result<Asset> {
    let _permit = OPERATIONS.try_acquire().map_err(|_| "media_busy")?;
    let tauri::ipc::InvokeBody::Raw(packet) = request.body() else {
        return Err("media_invalid_request");
    };
    let (email, kind, data) = capture_parts(packet)?;
    authorize(email, None)?;
    let store = store::MediaStore::for_account(email)?;
    let bytes = data.to_vec();
    account_result(email, blocking(move || store.save(&bytes, Some(kind)))).await
}

#[tauri::command]
pub(crate) async fn vand_media_import<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    email: String,
) -> Result<Option<Asset>> {
    let _permit = OPERATIONS.try_acquire().map_err(|_| "media_busy")?;
    authorize(&email, None)?;
    let selected = blocking(move || {
        app.dialog()
            .file()
            .add_filter(
                "Media",
                &["png", "jpg", "jpeg", "webp", "mp4", "mp3", "wav"],
            )
            .blocking_pick_file()
            .map(|file| file.into_path().map_err(|_| "media_invalid_path"))
            .transpose()
    })
    .await?;
    let Some(path) = selected else {
        return Ok(None);
    };
    authorize(&email, None)?;
    account_result(&email, async {
        let store = store::MediaStore::for_account(&email)?;
        blocking(move || store.import(&path).map(Some)).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn vand_media_read(email: String, id: String) -> Result<tauri::ipc::Response> {
    let _permit = OPERATIONS.acquire().await.map_err(|_| "media_internal")?;
    authorize(&email, None)?;
    account_result(&email, async {
        let store = store::MediaStore::for_account(&email)?;
        let (_, bytes) = blocking(move || store.read(&id)).await?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub(crate) async fn vand_media_export<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    email: String,
    id: String,
) -> Result<bool> {
    let _permit = OPERATIONS.acquire().await.map_err(|_| "media_internal")?;
    authorize(&email, None)?;
    let store = store::MediaStore::for_account(&email)?;
    let (asset, bytes) = blocking(move || store.read(&id)).await?;
    let extension = store::extension(&asset.mime)?;
    let selected = blocking(move || {
        app.dialog()
            .file()
            .add_filter("Media", &[extension])
            .set_file_name(format!("vand-{}.{}", &asset.id[..12], extension))
            .blocking_save_file()
            .map(|file| file.into_path().map_err(|_| "media_invalid_path"))
            .transpose()
    })
    .await?;
    let Some(path) = selected else {
        return Ok(false);
    };
    authorize(&email, None)?;
    blocking(move || store::export(&path, extension, &bytes)).await?;
    Ok(true)
}
