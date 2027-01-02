//! Native desktop authorization for the V& Code gateway.
//!
//! The browser handles the logged-in user's JWT. This module receives only a
//! one-time PKCE authorization code and keeps the resulting device key inside
//! the native process and platform credential storage.

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use axum::extract::{connect_info::ConnectInfo, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::Html;
use axum::routing::get;
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use uuid::Uuid;

#[cfg(target_os = "macos")]
mod macos_credential;
pub(crate) mod feedback;
pub(crate) mod media;
#[cfg(target_os = "macos")]
use macos_credential::{load_credential, remove_credential, save_credential};

pub(crate) const GATEWAY: &str = "https://text-api.vand.app/v1";

const WEB_AUTHORIZE_URL: &str = "https://vand.app/desktop/authorize";
const TOKEN_URL: &str = "https://vand.app/api/v1/desktop/token";
const REVOKE_URL: &str = "https://vand.app/api/v1/desktop/revoke";
#[cfg(target_os = "macos")]
const DEVICE_NAME: &str = "VandCode-macOS";
#[cfg(not(target_os = "macos"))]
const DEVICE_NAME: &str = "VandCode-Windows";
#[cfg(windows)]
const CREDENTIAL_FILE: &str = "vand-credential.dpapi";
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(180);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const UNAUTHORIZED_PREFIX: &str = "VandUnauthorized: HTTP 401";
#[cfg(windows)]
const DPAPI_ENTROPY: &[u8] = b"VandCode desktop device credential v1";

/// Safe to serialize into the webview. The dedicated gateway key is never a
/// field of this public profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Profile {
    pub email: String,
    pub group_id: i64,
    pub group_name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub group_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub group_names: Vec<String>,
    pub expires_at: String,
}

struct Session {
    id: Uuid,
    api_key: String,
    profile: Profile,
    expires_at: DateTime<Utc>,
}

struct LoginAttempt {
    id: Uuid,
    cancel: watch::Sender<bool>,
}

#[derive(Default)]
struct AuthState {
    session: Option<Session>,
    attempt: Option<LoginAttempt>,
}

static AUTH: LazyLock<Mutex<AuthState>> = LazyLock::new(|| Mutex::new(AuthState::default()));

#[derive(Serialize, Deserialize)]
struct StoredCredential {
    api_key: String,
    profile: Profile,
}

#[derive(Serialize)]
struct TokenRequest<'a> {
    code: &'a str,
    code_verifier: &'a str,
    port: u16,
}

#[derive(Deserialize)]
struct TokenResponse {
    code: i64,
    data: Option<TokenData>,
}

#[derive(Deserialize)]
struct TokenData {
    api_key: String,
    email: String,
    group_id: i64,
    group_name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    group_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    group_names: Vec<String>,
    expires_at: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CallbackQuery {
    code: String,
    state: String,
}

struct CallbackState {
    expected_state: String,
    expected_port: u16,
    result: Mutex<Option<oneshot::Sender<String>>>,
}

struct AbortTask(JoinHandle<()>);

impl Drop for AbortTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

const VAND_USER_AGENT: &str = concat!("VandCode/", env!("CARGO_PKG_VERSION"));

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(VAND_USER_AGENT)
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "VandNetworkError: could not initialize the gateway client".to_string())
}

fn direct_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(VAND_USER_AGENT)
        .no_proxy()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "VandNetworkError: could not initialize the gateway client".to_string())
}

fn random_token_43() -> Result<String, String> {
    let mut random_bytes = [0u8; 32];
    getrandom::fill(&mut random_bytes)
        .map_err(|_| "VandRandomError: system random-number generation failed".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(random_bytes))
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn equal_state(received: &str, expected: &str) -> bool {
    if received.len() != 43 || expected.len() != 43 {
        return false;
    }
    received
        .bytes()
        .zip(expected.bytes())
        .fold(0u8, |difference, (left, right)| difference | (left ^ right))
        == 0
}

impl Profile {
    // The old client persisted only a display label and the first ID, even for
    // multi-group devices. Never treat that first ID as the routing scope.
    fn normalize_groups(&mut self) -> Result<(), String> {
        if self.group_ids.is_empty() && self.group_names.is_empty() {
            if self.group_name.starts_with("多分组") {
                return Ok(());
            }
            self.group_ids.push(self.group_id);
            self.group_names.push(self.group_name.clone());
        }
        let mut seen = std::collections::HashSet::new();
        if self.group_ids.len() != self.group_names.len()
            || self.group_ids.first() != Some(&self.group_id)
            || self
                .group_ids
                .iter()
                .any(|id| *id <= 0 || *id > 9_007_199_254_740_991 || !seen.insert(*id))
            || self.group_names.iter().any(|name| {
                name.trim().is_empty() || name.len() > 256 || name.chars().any(char::is_control)
            })
        {
            return Err("VandProtocolError: 设备授权分组无效，请重新授权。".into());
        }
        Ok(())
    }
}

fn validate_credential(data: TokenData) -> Result<(StoredCredential, DateTime<Utc>), String> {
    if data.api_key.is_empty()
        || data.api_key.len() > 8192
        || data.api_key.chars().any(char::is_control)
        || data.email.is_empty()
        || data.email.len() > 320
        || data.email.chars().any(char::is_control)
        || data.group_id <= 0
        || data.group_name.is_empty()
        || data.group_name.len() > 256
        || data.group_name.chars().any(char::is_control)
    {
        return Err("VandProtocolError: invalid token response fields".to_string());
    }

    let expires_at = DateTime::parse_from_rfc3339(&data.expires_at)
        .map_err(|_| "VandProtocolError: invalid credential expiration".to_string())?
        .with_timezone(&Utc);
    if expires_at <= Utc::now() {
        return Err("VandProtocolError: credential has expired".to_string());
    }

    let mut profile = Profile {
        email: data.email,
        group_ids: data.group_ids,
        group_names: data.group_names,
        group_id: data.group_id,
        group_name: data.group_name,
        expires_at: data.expires_at,
    };
    profile.normalize_groups()?;
    Ok((
        StoredCredential {
            api_key: data.api_key,
            profile,
        },
        expires_at,
    ))
}

fn make_login_url(port: u16, state: &str, challenge: &str) -> Result<String, String> {
    let mut url = tauri::Url::parse(WEB_AUTHORIZE_URL)
        .map_err(|_| "VandProtocolError: invalid authorization URL".to_string())?;
    url.query_pairs_mut()
        .append_pair("port", &port.to_string())
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("device", DEVICE_NAME);
    Ok(url.to_string())
}

async fn callback_handler(
    State(state): State<Arc<CallbackState>>,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<CallbackQuery>,
) -> (StatusCode, Html<&'static str>) {
    let expected_host = format!("127.0.0.1:{}", state.expected_port);
    let actual_host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    if !peer.ip().is_loopback()
        || actual_host != Some(expected_host.as_str())
        || !equal_state(&query.state, &state.expected_state)
        || query.code.is_empty()
        || query.code.len() > 4096
        || query.code.chars().any(|character| {
            character.is_control() || character.is_whitespace() || !character.is_ascii()
        })
    {
        return (
            StatusCode::BAD_REQUEST,
            Html("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>授权失败</title><body>授权回调无效。请返回 V&amp; Code 重试。</body></html>"),
        );
    }

    let sender = state.result.lock().take();
    let Some(sender) = sender else {
        return (
            StatusCode::GONE,
            Html("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>授权完成</title><body>此授权回调已处理。请返回 V&amp; Code。</body></html>"),
        );
    };
    if send_callback_code(sender, query.code) {
        (
            StatusCode::OK,
            Html("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>授权完成</title><body>授权完成，请返回 V&amp; Code。</body></html>"),
        )
    } else {
        (
            StatusCode::GONE,
            Html("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>授权完成</title><body>此授权回调已处理。请返回 V&amp; Code。</body></html>"),
        )
    }
}

fn send_callback_code(sender: oneshot::Sender<String>, code: String) -> bool {
    sender.send(code).is_ok()
}

async fn request_access_token(
    client: &reqwest::Client,
    code: &str,
    verifier: &str,
    port: u16,
) -> Result<(StoredCredential, DateTime<Utc>), String> {
    let response = client
        .post(TOKEN_URL)
        .json(&TokenRequest {
            code,
            code_verifier: verifier,
            port,
        })
        .send()
        .await
        .map_err(|_| "VandNetworkError: token exchange failed".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(http_status_error(status));
    }
    let body = read_body(response).await?;
    let envelope: TokenResponse = serde_json::from_slice(&body)
        .map_err(|_| "VandProtocolError: invalid token response".to_string())?;
    if envelope.code != 0 {
        if envelope.code == 401 {
            return Err(UNAUTHORIZED_PREFIX.to_string());
        }
        return Err(format!("VandApiError: application code {}", envelope.code));
    }
    validate_credential(
        envelope
            .data
            .ok_or_else(|| "VandProtocolError: token response is missing data".to_string())?,
    )
}

async fn login_flow(
    window: tauri::WebviewWindow,
) -> Result<(StoredCredential, DateTime<Utc>), String> {
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|_| "VandCallbackError: could not start the local callback".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "VandCallbackError: could not read the local callback port".to_string())?
        .port();
    let state = random_token_43()?;
    let verifier = random_token_43()?;
    let challenge = pkce_challenge(&verifier);
    let (callback_sender, callback_receiver) = oneshot::channel();
    let callback_state = Arc::new(CallbackState {
        expected_state: state.clone(),
        expected_port: port,
        result: Mutex::new(Some(callback_sender)),
    });
    let app = Router::new()
        .route("/callback", get(callback_handler))
        .with_state(callback_state);
    let callback_task = AbortTask(tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await;
    }));

    let url = make_login_url(port, &state, &challenge)?;
    window
        .app_handle()
        .opener()
        .open_url(url, None::<String>)
        .map_err(|_| "VandBrowserError: could not open the system browser".to_string())?;

    let code = timeout(CALLBACK_TIMEOUT, callback_receiver)
        .await
        .map_err(|_| "VandTimeout: browser authorization timed out".to_string())?
        .map_err(|_| "VandCallbackError: local callback closed".to_string())?;
    drop(callback_task);

    let client = http_client()?;
    request_access_token(&client, &code, &verifier, port).await
}

fn http_status_error(status: reqwest::StatusCode) -> String {
    if status == reqwest::StatusCode::UNAUTHORIZED {
        UNAUTHORIZED_PREFIX.to_string()
    } else {
        format!("VandHttpError: HTTP {}", status.as_u16())
    }
}

async fn read_body(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err("VandProtocolError: gateway response is too large".to_string());
    }
    let mut body = Vec::new();
    loop {
        let chunk = response
            .chunk()
            .await
            .map_err(|_| "VandNetworkError: could not read gateway response".to_string())?;
        match chunk {
            Some(chunk) if body.len().saturating_add(chunk.len()) <= MAX_RESPONSE_BYTES => {
                body.extend_from_slice(&chunk);
            }
            Some(_) => {
                return Err("VandProtocolError: gateway response is too large".to_string());
            }
            None => return Ok(body),
        }
    }
}

async fn gateway_json(path: &str) -> Result<Value, String> {
    let (api_key, _) = current_credential()?;
    let client = http_client()?;
    let response = client
        .get(format!("{GATEWAY}{path}"))
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|_| "VandNetworkError: gateway request failed".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(http_status_error(status));
    }
    serde_json::from_slice(&read_body(response).await?)
        .map_err(|_| "VandProtocolError: invalid gateway JSON response".to_string())
}

pub(crate) fn current_credential() -> Result<(String, Uuid), String> {
    let state = AUTH.lock();
    let Some(session) = state.session.as_ref() else {
        return Err("VandNotLoggedIn: no active desktop session".to_string());
    };
    if session.expires_at <= Utc::now() {
        return Err("VandUnauthorized: device key has expired".to_string());
    }
    Ok((session.api_key.clone(), session.id))
}

fn finish_attempt(id: Uuid) {
    let mut state = AUTH.lock();
    if state
        .attempt
        .as_ref()
        .is_some_and(|attempt| attempt.id == id)
    {
        state.attempt = None;
    }
}

#[tauri::command]
pub(crate) async fn vand_login(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Profile, String> {
    let id = Uuid::new_v4();
    let (cancel_sender, mut cancel_receiver) = watch::channel(false);
    {
        if window.label() != "main" || app.get_webview_window(window.label()).is_none() {
            return Err("VandWindowError: login must be started from the main window".to_string());
        }
        let mut state = AUTH.lock();
        if state.attempt.is_some() {
            return Err("VandLoginInProgress: a login is already running".to_string());
        }
        if state
            .session
            .as_ref()
            .is_some_and(|session| session.expires_at > Utc::now())
        {
            return Err("VandAlreadyLoggedIn: a desktop session is active".to_string());
        }
        state.session = None;
        state.attempt = Some(LoginAttempt {
            id,
            cancel: cancel_sender,
        });
    }

    let result = tokio::select! {
        changed = cancel_receiver.changed() => {
            let _ = changed;
            Err("VandCancelled: login was cancelled".to_string())
        }
        result = timeout(CALLBACK_TIMEOUT + REQUEST_TIMEOUT, login_flow(window)) => {
            match result {
                Ok(result) => result,
                Err(_) => Err("VandTimeout: desktop login timed out".to_string()),
            }
        }
    };

    let result = match result {
        Ok((credential, expires_at)) => {
            let mut state = AUTH.lock();
            if *cancel_receiver.borrow()
                || state
                    .attempt
                    .as_ref()
                    .is_none_or(|attempt| attempt.id != id)
            {
                Err("VandCancelled: login was cancelled".to_string())
            } else {
                match save_credential(&credential) {
                    Ok(()) => {
                        let profile = credential.profile.clone();
                        state.session = Some(Session {
                            id,
                            api_key: credential.api_key,
                            profile: profile.clone(),
                            expires_at,
                        });
                        Ok(profile)
                    }
                    Err(error) => Err(error),
                }
            }
        }
        Err(error) => Err(error),
    };
    finish_attempt(id);
    result
}

#[tauri::command]
pub(crate) fn vand_cancel_login() {
    if let Some(attempt) = AUTH.lock().attempt.as_ref() {
        let _ = attempt.cancel.send(true);
    }
}

#[tauri::command]
pub(crate) fn vand_profile() -> Result<Option<Profile>, String> {
    let state = AUTH.lock();
    Ok(state
        .session
        .as_ref()
        .filter(|session| session.expires_at > Utc::now())
        .map(|session| session.profile.clone()))
}

#[tauri::command]
pub(crate) fn vand_can_restore() -> bool {
    #[cfg(windows)]
    {
        credential_path().is_file()
    }
    #[cfg(target_os = "macos")]
    {
        macos_credential::can_restore()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        false
    }
}

#[tauri::command]
pub(crate) async fn vand_restore() -> Result<Option<Profile>, String> {
    tokio::task::spawn_blocking(restore_credential)
        .await
        .map_err(|_| "VandCredentialError: credential restore did not complete".to_string())?
}

fn restore_credential() -> Result<Option<Profile>, String> {
    let mut state = AUTH.lock();
    if let Some(session) = state.session.as_ref() {
        return Ok((session.expires_at > Utc::now()).then(|| session.profile.clone()));
    }
    if state.attempt.is_some() {
        return Err("VandLoginInProgress: a login is already running".to_string());
    }
    let Some(credential) = load_credential()? else {
        return Ok(None);
    };
    let expires_at = DateTime::parse_from_rfc3339(&credential.profile.expires_at)
        .map_err(|_| "VandCredentialError: invalid stored expiration".to_string())?
        .with_timezone(&Utc);
    if expires_at <= Utc::now() {
        remove_credential()?;
        return Ok(None);
    }
    if credential.api_key.is_empty() || credential.api_key.chars().any(char::is_control) {
        return Err("VandCredentialError: invalid stored credential".to_string());
    }

    let mut profile = credential.profile.clone();
    profile.normalize_groups()?;
    state.session = Some(Session {
        id: Uuid::new_v4(),
        api_key: credential.api_key,
        profile: profile.clone(),
        expires_at,
    });
    Ok(Some(profile))
}

async fn confirm_logout(window: &tauri::WebviewWindow, email: &str) -> bool {
    use tauri_plugin_dialog::{
        DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
    };
    let approve = "退出并撤销授权";
    let message = format!(
        "将退出账号 {email} 并撤销当前设备的 VAND 授权密钥。\n\n撤销后原设备密钥立即失效，如需继续使用需重新授权。"
    );
    let dialog = window
        .dialog()
        .message(message)
        .title("确认退出并撤销授权")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            "保留登录".into(),
            approve.into(),
            "取消".into(),
        ));
    #[cfg(desktop)]
    let dialog = dialog.parent(window);
    let (tx, rx) = oneshot::channel();
    dialog.show_with_result(move |result| {
        let _ = tx.send(matches!(result, MessageDialogResult::Custom(label) if label == approve));
    });
    rx.await.unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn vand_logout(window: tauri::WebviewWindow) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("VandWindowError: logout must be initiated from the main window".to_string());
    }
    let (session_id, credential) = {
        let state = AUTH.lock();
        let Some(session) = state.session.as_ref() else {
            drop(state);
            let mut state = AUTH.lock();
            if let Some(attempt) = state.attempt.take() {
                let _ = attempt.cancel.send(true);
            }
            remove_credential()?;
            return Ok(true);
        };
        (
            session.id,
            StoredCredential {
                api_key: session.api_key.clone(),
                profile: session.profile.clone(),
            },
        )
    };

    if !confirm_logout(&window, &credential.profile.email).await {
        return Ok(false);
    }

    {
        let mut state = AUTH.lock();
        if let Some(attempt) = state.attempt.take() {
            let _ = attempt.cancel.send(true);
        }
        if !state
            .session
            .as_ref()
            .is_some_and(|session| session.id == session_id)
        {
            return Ok(true);
        }
    }

    let client = http_client()?;
    let response = client
        .post(REVOKE_URL)
        .bearer_auth(credential.api_key)
        .send()
        .await
        .map_err(|_| "VandNetworkError: device-key revocation failed".to_string())?;
    if !response.status().is_success() && response.status() != reqwest::StatusCode::UNAUTHORIZED {
        return Err(http_status_error(response.status()));
    }

    {
        let mut state = AUTH.lock();
        if state
            .session
            .as_ref()
            .is_some_and(|session| session.id == session_id)
        {
            state.session = None;
            remove_credential()?;
        }
    }
    Ok(true)
}

#[tauri::command]
pub(crate) async fn vand_usage() -> Result<Value, String> {
    // A single request covers every day in the current calendar month.
    gateway_json("/usage?days=31").await
}

#[tauri::command]
pub(crate) async fn vand_models() -> Result<Value, String> {
    models_for_engine().await
}

fn parse_plaza_body(bytes: &[u8]) -> Result<Value, String> {
    let mut body: Value = serde_json::from_slice(bytes)
        .map_err(|_| "VandProtocolError: 模型广场数据错误".to_string())?;
    if !body["data"]["groups"].is_array() {
        return Err("VandProtocolError: 模型广场数据不完整".into());
    }
    Ok(body["data"].take())
}

async fn fetch_plaza_with(client: &reqwest::Client) -> Result<Value, String> {
    // Public pricing uses no device credential. Never follow redirects or
    // attach a gateway key to a request to the website.
    let response = client
        .get("https://vand.app/api/v1/model-plaza")
        .send()
        .await
        .map_err(|_| "VandNetworkError: 无法连接模型广场".to_string())?;
    if !response.status().is_success() {
        return Err(http_status_error(response.status()));
    }
    parse_plaza_body(&read_body(response).await?)
}

#[tauri::command]
pub(crate) async fn vand_plaza() -> Result<Value, String> {
    match fetch_plaza_with(&http_client()?).await {
        Ok(plaza) => Ok(plaza),
        Err(err)
            if err.starts_with("VandNetworkError:")
                && !crate::settings::read_settings()
                    .map(|settings| settings.system_proxy_enabled)
                    .unwrap_or(false) =>
        {
            fetch_plaza_with(&direct_http_client()?).await
        }
        Err(err) => Err(err),
    }
}

#[tauri::command]
pub(crate) async fn vand_diagnose() -> Result<Value, String> {
    let client = http_client()?;
    let key = current_credential().ok();
    let site = client
        .get(WEB_AUTHORIZE_URL)
        .timeout(CONNECT_TIMEOUT)
        .send();
    let mut probe = client
        .get(format!("{GATEWAY}/models?format=codex"))
        .timeout(CONNECT_TIMEOUT);
    if let Some((credential, _)) = key.as_ref() {
        probe = probe.bearer_auth(credential);
    }
    let (site, models) = tokio::join!(site, probe.send());
    let status = models.as_ref().ok().map(|r| r.status());
    let authorized = match status {
        _ if key.is_none() => Some(false),
        Some(s) if s.is_success() => Some(true),
        Some(reqwest::StatusCode::UNAUTHORIZED) => Some(false),
        _ => None,
    };
    Ok(serde_json::json!({
        "site": site.is_ok_and(|r| r.status().is_success() || r.status().is_redirection()),
        "gateway": status.is_some_and(|s| s.is_success() || matches!(s.as_u16(), 401 | 402 | 403 | 429)),
        "authorized": authorized,
    }))
}

/// Model catalog used directly by the native Rust engine.
pub(crate) async fn models_for_engine() -> Result<Value, String> {
    gateway_json("/models?format=codex").await
}

/// Native engine access to the current device key. The key is read only from
/// the in-memory session, never from disk or returned through IPC.
pub(crate) fn active_key(group: Option<i64>) -> Result<String, String> {
    active_key_for(group, None)
}

fn active_key_for(group: Option<i64>, email: Option<&str>) -> Result<String, String> {
    let state = AUTH.lock();
    let session = state
        .session
        .as_ref()
        .filter(|session| session.expires_at > Utc::now())
        .ok_or("设备授权已失效，请在账户中心重新授权。")?;
    if email.is_some_and(|expected| expected != session.profile.email) {
        return Err("VandUnauthorized: desktop account changed".into());
    }
    if group.is_some_and(|id| !session.profile.group_ids.contains(&id)) {
        return Err("此会话的分组不在当前设备授权范围内，请重新选择分组或重新授权。".into());
    }
    Ok(session.api_key.clone())
}

/// Use the active account's device key on the selected Codex Responses route.
pub(crate) async fn team_plan_response(
    email: &str,
    group: Option<i64>,
    payload: &Value,
) -> Result<reqwest::Response, String> {
    let api_key = active_key_for(group, Some(email))?;
    let url = match group {
        Some(id) => format!("{GATEWAY}/vand/groups/{id}/responses"),
        None => format!("{GATEWAY}/responses"),
    };
    let response = http_client()?
        .post(url)
        .bearer_auth(api_key)
        .json(payload)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "VandTimeout: planner request timed out"
            } else {
                "VandNetworkError: planner request failed"
            }
        })?;
    if !response.status().is_success() {
        return Err(http_status_error(response.status()));
    }
    Ok(response)
}

#[cfg(windows)]
fn credential_path() -> std::path::PathBuf {
    crate::paths::app_home().join(CREDENTIAL_FILE)
}

#[cfg(windows)]
fn save_credential(credential: &StoredCredential) -> Result<(), String> {
    let plaintext = serde_json::to_vec(credential)
        .map_err(|_| "VandCredentialError: could not encode credential".to_string())?;
    let encrypted = dpapi_protect(&plaintext)?;
    let mut encoded = String::from("v1:");
    encoded.push_str(&base64::engine::general_purpose::STANDARD_NO_PAD.encode(encrypted));
    crate::settings::atomic_write(&credential_path(), &encoded)
        .map_err(|_| "VandCredentialError: could not save protected credential".to_string())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn save_credential(_credential: &StoredCredential) -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
fn load_credential() -> Result<Option<StoredCredential>, String> {
    use base64::engine::general_purpose::STANDARD_NO_PAD;

    let path = credential_path();
    let metadata = match std::fs::metadata(&path) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= 1_500_000 => metadata,
        Ok(_) => {
            return Err("VandCredentialError: invalid protected credential".to_string());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("VandCredentialError: could not read protected credential".to_string());
        }
    };
    let _ = metadata;
    let encoded = match std::fs::read_to_string(path) {
        Ok(encoded) => encoded,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("VandCredentialError: could not read protected credential".to_string())
        }
    };
    let payload = encoded
        .strip_prefix("v1:")
        .filter(|payload| !payload.is_empty() && payload.len() <= 1_500_000)
        .ok_or_else(|| "VandCredentialError: invalid protected credential".to_string())?;
    let encrypted = STANDARD_NO_PAD
        .decode(payload)
        .map_err(|_| "VandCredentialError: invalid protected credential".to_string())?;
    let plaintext = dpapi_unprotect(&encrypted)?;
    serde_json::from_slice(&plaintext)
        .map(Some)
        .map_err(|_| "VandCredentialError: invalid protected credential".to_string())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn load_credential() -> Result<Option<StoredCredential>, String> {
    Ok(None)
}

#[cfg(windows)]
fn remove_credential() -> Result<(), String> {
    match std::fs::remove_file(credential_path()) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("VandCredentialError: could not remove protected credential".to_string()),
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn remove_credential() -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    protect_bytes(plaintext, DPAPI_ENTROPY)
}

#[cfg(windows)]
pub(crate) fn protect_bytes(plaintext: &[u8], domain: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if plaintext.is_empty() || plaintext.len() > MAX_RESPONSE_BYTES {
        return Err("VandCredentialError: credential size is invalid".to_string());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: domain.len() as u32,
        pbData: domain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let protected = unsafe {
        CryptProtectData(
            &input,
            windows::core::PCWSTR::null(),
            Some(&entropy),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if protected.is_err()
        || output.pbData.is_null()
        || output.cbData == 0
        || output.cbData as usize > MAX_RESPONSE_BYTES
    {
        if !output.pbData.is_null() {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
            }
        }
        return Err("VandCredentialError: Windows could not protect the credential".to_string());
    }
    let encrypted =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
    }
    Ok(encrypted)
}

#[cfg(windows)]
fn dpapi_unprotect(encrypted: &[u8]) -> Result<Vec<u8>, String> {
    unprotect_bytes(encrypted, DPAPI_ENTROPY)
}

#[cfg(windows)]
pub(crate) fn unprotect_bytes(encrypted: &[u8], domain: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if encrypted.is_empty() || encrypted.len() > 1_000_000 {
        return Err("VandCredentialError: protected credential size is invalid".to_string());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: encrypted.len() as u32,
        pbData: encrypted.as_ptr() as *mut u8,
    };
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: domain.len() as u32,
        pbData: domain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let unprotected = unsafe {
        CryptUnprotectData(
            &input,
            None,
            Some(&entropy),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if unprotected.is_err()
        || output.pbData.is_null()
        || output.cbData == 0
        || output.cbData as usize > MAX_RESPONSE_BYTES
    {
        if !output.pbData.is_null() {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
            }
        }
        return Err("VandCredentialError: Windows could not restore the credential".to_string());
    }
    let plaintext =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
    }
    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn vand_windows_protected_storage_roundtrip() {
        let data = b"local-test-credential";
        let protected = dpapi_protect(data).unwrap();
        assert_ne!(protected, data);
        assert_eq!(dpapi_unprotect(&protected).unwrap(), data);
    }

    #[test]
    fn state_and_pkce_challenge_use_protocol_encoding() {
        let state = random_token_43().unwrap();
        let verifier = random_token_43().unwrap();
        let challenge = pkce_challenge(&verifier);

        assert_eq!(state.len(), 43);
        assert_eq!(verifier.len(), 43);
        assert_eq!(challenge.len(), 43);
        assert!(state
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'));
        assert!(equal_state(&state, &state));
        assert!(!equal_state(&state, &verifier));
        assert!(!equal_state("short", &state));
        assert_ne!(verifier, challenge);
    }

    #[test]
    fn browser_url_uses_the_fixed_origin_and_required_parameters() {
        let state = random_token_43().unwrap();
        let challenge = random_token_43().unwrap();
        let url = tauri::Url::parse(&make_login_url(43210, &state, &challenge).unwrap()).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("vand.app"));
        assert_eq!(url.path(), "/desktop/authorize");
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(query.get("port").map(String::as_str), Some("43210"));
        assert_eq!(query.get("state"), Some(&state));
        assert_eq!(query.get("code_challenge"), Some(&challenge));
        let expected_device = if cfg!(target_os = "macos") {
            "VandCode-macOS"
        } else {
            "VandCode-Windows"
        };
        assert_eq!(
            query.get("device").map(String::as_str),
            Some(expected_device)
        );
    }

    #[test]
    fn desktop_v010_accepts_explicit_multi_group_token() {
        let envelope: TokenResponse = serde_json::from_value(serde_json::json!({
            "code": 0,
            "data": {
                "api_key": "test-device-key",
                "email": "user@example.com",
                "group_id": 35,
                "group_name": "多分组（7）",
                "group_ids": [35, 12, 62, 21, 37, 15, 24],
                "group_names": ["国模系列", "Grok系列", "Gemini企业", "ChatGPT企业",
                                "GPT Luna系列", "多媒体-特价", "Claude MAX号池"],
                "expires_at": (Utc::now() + chrono::Duration::days(30)).to_rfc3339()
            }
        }))
        .unwrap();
        let (credential, _) = validate_credential(envelope.data.unwrap()).unwrap();
        assert_eq!(credential.profile.group_name, "多分组（7）");
        assert_eq!(credential.api_key, "test-device-key");
        assert_eq!(credential.profile.group_ids, [35, 12, 62, 21, 37, 15, 24]);
        assert_eq!(credential.profile.group_names[6], "Claude MAX号池");
    }

    #[test]
    fn vand_legacy_and_invalid_scopes() {
        let mut p: Profile = serde_json::from_value(serde_json::json!({
            "email":"a@example.org", "group_id":35, "group_name":"多分组（7）",
            "expires_at":"2030-01-01T00:00:00Z"
        }))
        .unwrap();
        p.normalize_groups().unwrap();
        assert!(p.group_ids.is_empty());
        p.group_name = "国模系列".into();
        p.normalize_groups().unwrap();
        assert_eq!(p.group_ids, [35]);
        p.group_names.push("other".into());
        assert!(p.normalize_groups().is_err());
        for ids in [[35, 35], [35, -1], [12, 35]] {
            p.group_ids = ids.to_vec();
            assert!(p.normalize_groups().is_err());
        }
    }

    #[test]
    fn profile_serializes_with_snake_case_fields_and_no_key() {
        let profile = Profile {
            email: "user@example.com".to_string(),
            group_id: 42,
            group_ids: vec![],
            group_names: vec![],
            group_name: "Personal".to_string(),
            expires_at: "2030-01-01T00:00:00Z".to_string(),
        };
        let value = serde_json::to_value(profile).unwrap();
        assert_eq!(value["email"], "user@example.com");
        assert_eq!(value["group_id"], 42);
        assert_eq!(value["group_name"], "Personal");
        assert_eq!(value["expires_at"], "2030-01-01T00:00:00Z");
        assert_eq!(value.as_object().unwrap().len(), 4);
    }

    #[test]
    fn unauthorized_status_keeps_a_stable_ui_error_type() {
        assert_eq!(
            http_status_error(reqwest::StatusCode::UNAUTHORIZED),
            UNAUTHORIZED_PREFIX
        );
        assert_eq!(
            http_status_error(reqwest::StatusCode::FORBIDDEN),
            "VandHttpError: HTTP 403"
        );
    }

    #[tokio::test]
    async fn callback_rejects_wrong_state_and_consumes_valid_code_once() {
        let expected_state = random_token_43().unwrap();
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let (sender, receiver) = oneshot::channel();
        let state = Arc::new(CallbackState {
            expected_state: expected_state.clone(),
            expected_port: address.port(),
            result: Mutex::new(Some(sender)),
        });
        let app = Router::new()
            .route("/callback", get(callback_handler))
            .with_state(state);
        let server = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await;
        });
        let client = reqwest::Client::new();
        let base = format!("http://{address}/callback");

        let invalid = client
            .get(&base)
            .query(&[("code", "first"), ("state", "invalid")])
            .send()
            .await
            .unwrap();
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

        let accepted = client
            .get(&base)
            .query(&[
                ("code", "one-time-code"),
                ("state", expected_state.as_str()),
            ])
            .send()
            .await
            .unwrap();
        assert_eq!(accepted.status(), StatusCode::OK);
        assert_eq!(receiver.await.unwrap(), "one-time-code");

        let replay = client
            .get(&base)
            .query(&[("code", "replay"), ("state", expected_state.as_str())])
            .send()
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::GONE);
        server.abort();
    }

    #[test]
    fn plaza_clients_and_body_validation() {
        assert!(http_client().is_ok());
        assert!(direct_http_client().is_ok());
        let parsed = parse_plaza_body(br#"{"code":0,"data":{"groups":[{"id":15}]}}"#).unwrap();
        assert!(parsed["groups"].is_array());
        assert_eq!(parsed["groups"][0]["id"], 15);
        assert!(parse_plaza_body(br#"{"code":0,"data":{}}"#)
            .unwrap_err()
            .starts_with("VandProtocolError:"));
        assert!(parse_plaza_body(b"not-json")
            .unwrap_err()
            .starts_with("VandProtocolError:"));
    }
}
