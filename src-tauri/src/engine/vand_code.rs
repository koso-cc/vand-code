//! The VAND desktop owns its local Codex runtime. Never resolve a VAND
//! credential through the editable provider list, export it over IPC, or
//! forward it through the WSL command-line transport.
use std::path::PathBuf;
use std::sync::OnceLock;
use tokio::process::Command;

static HOME: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn initialize() -> std::io::Result<()> {
    let path = crate::paths::app_home().join("codex");
    std::fs::create_dir_all(&path)?;
    // Before Tauri starts threads. Keep discovery, history and launch in sync.
    std::env::set_var("CODEX_HOME", &path);
    HOME.get_or_init(|| path);
    Ok(())
}

pub(crate) fn home() -> Option<&'static PathBuf> {
    HOME.get()
}

pub(crate) fn manages(engine: &str) -> bool {
    engine == "codex" && home().is_some()
}

pub(crate) fn uses_macos_bundle(engine: &str) -> bool {
    cfg!(target_os = "macos") && manages(engine)
}

#[cfg(windows)]
pub(super) fn bundled_bin() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let path = exe.parent()?.join("codex-runtime/bin/codex.exe");
    path.is_file().then(|| path.to_string_lossy().into_owned())
}

#[cfg(target_os = "macos")]
pub(super) fn bundled_bin() -> Option<String> {
    macos_bundled_bin(&std::env::current_exe().ok()?)?
        .into_os_string()
        .into_string()
        .ok()
}

#[cfg(target_os = "macos")]
fn macos_bundled_bin(exe: &std::path::Path) -> Option<PathBuf> {
    use std::ffi::OsStr;
    use std::os::unix::fs::PermissionsExt;

    let exe = exe.canonicalize().ok()?;
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    if macos.file_name()? != "MacOS"
        || contents.file_name()? != "Contents"
        || contents.parent()?.extension() != Some(OsStr::new("app"))
    {
        return None;
    }

    let path = contents.join("Resources/codex-runtime/bin/codex");
    // Reject a runtime redirected outside its location by a symlink.
    if path.canonicalize().ok()? != path {
        return None;
    }
    let metadata = path.metadata().ok()?;
    (metadata.is_file() && metadata.permissions().mode() & 0o111 != 0).then_some(path)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn bundled_bin() -> Option<String> {
    None
}

pub(super) fn required_bundled_bin() -> Result<String, String> {
    bundled_bin().ok_or_else(|| "V& Code 缺少配套的 Codex 引擎，请重新安装。".into())
}

// Codex on Windows can silently turn workspace-write into read-only when
// no Windows sandbox has been selected. Scope the client default to our own
// worktrees and an explicit auto send. Preserve every existing sandbox choice.
// Only inspect the VAND-managed configuration, never the project's config.
#[cfg(windows)]
pub(super) fn team_sandbox_default(command: &mut Command, req: &super::SendRequest) {
    if let Some(dir) = home() {
        configure_team_sandbox(command, dir, &req.workspace, req.permission.as_deref());
    }
}

#[cfg(windows)]
fn configure_team_sandbox(
    command: &mut Command,
    dir: &std::path::Path,
    workspace: &std::path::Path,
    permission: Option<&str>,
) {
    let Some(parent) = dir.parent() else {
        return;
    };
    let Some(id) = workspace
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix("vand-"))
    else {
        return;
    };
    if permission != Some("auto")
        || workspace.parent() != Some(parent.join("worktrees").as_path())
        || id.len() != 16
        || !id.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return;
    }
    let config = dir.join("config.toml");
    match config.symlink_metadata() {
        Ok(meta) if meta.is_file() && !meta.is_symlink() && meta.len() <= 1024 * 1024 => {
            let Some(value) = std::fs::read_to_string(config)
                .ok()
                .and_then(|s| toml::from_str::<toml::Value>(&s).ok())
            else {
                return;
            };
            if value
                .get("windows")
                .and_then(|w| w.get("sandbox"))
                .is_some()
                || value.get("profile").is_some()
            {
                return;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        _ => return,
    }
    command.args(["-c", r#"windows.sandbox="unelevated""#]);
}

// Persist a non-secret selector via the existing per-thread channel field.
// A malformed or revoked selection has to stop here, before starting Codex.
fn selected_group(provider: Option<&str>) -> Result<Option<i64>, String> {
    let Some(raw) = provider.and_then(|id| id.strip_prefix("vand-group-")) else {
        return Ok(None);
    };
    let id = raw
        .parse::<i64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == raw)
        .ok_or("分组编号无效，请重新选择会话分组。")?;
    Ok(Some(id))
}

pub(super) fn configure(command: &mut Command, provider: Option<&str>) -> Result<(), String> {
    // macOS bundles and Windows releases give the key only to their packaged runtime.
    if cfg!(any(
        target_os = "macos",
        all(windows, not(debug_assertions))
    )) {
        let bin = required_bundled_bin()?;
        if command.as_std().get_program() != std::ffi::OsStr::new(&bin) {
            return Err("V& Code 的引擎路径不匹配。".into());
        }
    }
    let group = selected_group(provider)?;
    let key = crate::vand::active_key(group)?;
    use_key(command, &key, group);
    Ok(())
}

fn use_key(command: &mut Command, key: &str, group: Option<i64>) {
    let gateway = crate::vand::GATEWAY;
    let url = group
        .map(|id| format!("{gateway}/vand/groups/{id}"))
        .unwrap_or_else(|| gateway.to_owned());
    // The API key belongs only to the child handling this turn. In particular
    // do not copy it into settings, transcript data or a command-line flag.
    #[cfg(target_os = "macos")]
    command
        .args(["-c", r#"cli_auth_credentials_store="file""#])
        .args(["-c", r#"mcp_oauth_credentials_store="file""#]);
    command.env_remove("OPENAI_API_KEY")
        .env_remove("OPENAI_BASE_URL")
        .env_remove("CODEX_API_KEY")
        .env("VAND_CODE_API_KEY", key)
        .args(["-c", r#"model_provider="vand""#])
        .args(["-c", "features.api_key_model_discovery=true"])
        .args(["-c", r#"shell_environment_policy.exclude=["VAND_CODE_API_KEY"]"#])
        .arg("-c")
        .arg(format!(r#"model_providers.vand={{name="VAND.APP",base_url="{url}",model_catalog_url="{gateway}/models?format=codex",env_key="VAND_CODE_API_KEY",wire_api="responses",requires_openai_auth=false,supports_websockets=false}}"#));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_codex_requires_the_packaged_executable() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let scratch = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let contents = scratch.join("V& Code.app/Contents");
        let exe = contents.join("MacOS/V& Code");
        let runtime = contents.join("Resources/codex-runtime");
        let bin = runtime.join("bin/codex");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&exe, "").unwrap();
        let old_bin = runtime.join("codex");
        std::fs::write(&old_bin, "").unwrap();
        std::fs::set_permissions(&old_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(macos_bundled_bin(&exe).is_none());

        std::fs::write(&bin, "").unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(macos_bundled_bin(&exe).is_none());
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(macos_bundled_bin(&exe), Some(bin.canonicalize().unwrap()));

        let outside = scratch.join("codex");
        std::fs::rename(&bin, &outside).unwrap();
        symlink(&outside, &bin).unwrap();
        assert!(macos_bundled_bin(&exe).is_none());
        assert!(macos_bundled_bin(&outside).is_none());
        std::fs::remove_dir_all(scratch).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn vand_team_sandbox_is_scoped_to_managed_auto_and_preserves_explicit_settings() {
        let base = std::env::temp_dir().join(format!("vand-sandbox-{}", uuid::Uuid::new_v4()));
        let dir = base.join("codex");
        std::fs::create_dir_all(&dir).unwrap();
        let tree = base.join("worktrees").join("vand-0123456789abcdef");
        let args = |path: &std::path::Path, mode| {
            let mut command = Command::new("codex");
            configure_team_sandbox(&mut command, &dir, path, mode);
            command
                .as_std()
                .get_args()
                .map(|v| v.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        let expected = ["-c", r#"windows.sandbox="unelevated""#];
        assert_eq!(args(&tree, Some("auto")), expected);
        assert!(args(&base, Some("auto")).is_empty());
        for mode in [Some("manual"), Some("bypass"), Some("plan"), None] {
            assert!(args(&tree, mode).is_empty());
        }
        let file = dir.join("config.toml");
        std::fs::write(&file, "[projects.demo]\ntrust_level = 'trusted'\n").unwrap();
        assert_eq!(args(&tree, Some("auto")), expected);
        for text in [
            "[windows]\nsandbox = 'elevated'",
            "[windows]\nsandbox = 'unelevated'",
            "invalid !",
        ] {
            std::fs::write(&file, text).unwrap();
            assert!(args(&tree, Some("auto")).is_empty());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        }
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
        std::fs::remove_dir(base).unwrap();
    }

    #[test]
    fn vand_independent_group_routes_with_shared_device_catalog() {
        let mut first = Command::new("codex");
        let mut second = Command::new("codex");
        use_key(
            &mut first,
            "fixture",
            selected_group(Some("vand-group-35")).unwrap(),
        );
        use_key(
            &mut second,
            "fixture",
            selected_group(Some("vand-group-21")).unwrap(),
        );
        for (cmd, id) in [(first, 35), (second, 21)] {
            let arg = cmd.as_std().get_args().last().unwrap().to_string_lossy();
            let config: toml::Value = toml::from_str(&arg).unwrap();
            let provider = &config["model_providers"]["vand"];
            assert_eq!(
                provider["base_url"].as_str().unwrap(),
                format!("{}/vand/groups/{id}", crate::vand::GATEWAY)
            );
            assert_eq!(
                provider["model_catalog_url"].as_str(),
                Some("https://text-api.vand.app/v1/models?format=codex")
            );
        }
        for id in [
            "vand-group-0",
            "vand-group--1",
            "vand-group-1/x",
            "vand-group-00035",
        ] {
            assert!(selected_group(Some(id)).is_err());
        }
        assert_eq!(selected_group(Some("vand-auto")).unwrap(), None);
        assert_eq!(selected_group(None).unwrap(), None);
    }

    #[test]
    fn vand_provider_is_explicit_and_key_never_appears_in_arguments() {
        let mut child = Command::new("codex");
        use_key(&mut child, "test-only-device-credential", None);
        let cmd = child.as_std();
        let args = cmd
            .get_args()
            .map(|a| a.to_string_lossy())
            .collect::<Vec<_>>();
        assert!(!args
            .iter()
            .any(|a| a.contains("test-only-device-credential")));
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "VAND_CODE_API_KEY"
                && v == Some("test-only-device-credential".as_ref())));
        let config = args
            .chunks_exact(2)
            .map(|pair| pair[1].as_ref())
            .collect::<Vec<_>>()
            .join("\n");
        let values: toml::Value = toml::from_str(&config).unwrap();
        assert_eq!(values["model_provider"].as_str(), Some("vand"));
        #[cfg(target_os = "macos")]
        for field in ["cli_auth_credentials_store", "mcp_oauth_credentials_store"] {
            assert_eq!(values[field].as_str(), Some("file"));
        }
        let provider = &values["model_providers"]["vand"];
        assert_eq!(
            provider["base_url"].as_str(),
            Some("https://text-api.vand.app/v1")
        );
        assert_eq!(provider["wire_api"].as_str(), Some("responses"));
        assert_eq!(provider["requires_openai_auth"].as_bool(), Some(false));
        assert_eq!(provider["supports_websockets"].as_bool(), Some(false));
        assert_eq!(provider["env_key"].as_str(), Some("VAND_CODE_API_KEY"));
        let excluded = values["shell_environment_policy"]["exclude"]
            .as_array()
            .expect("shell_environment_policy.exclude must be pinned");
        assert!(excluded
            .iter()
            .any(|v| v.as_str() == Some("VAND_CODE_API_KEY")));
    }
}
