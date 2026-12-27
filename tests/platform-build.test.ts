import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("Windows MSVC embeds the manifest for library tests as well as the application", () => {
  const build = read("src-tauri/build.rs");
  assert.match(build, /CARGO_CFG_TARGET_OS/);
  assert.match(build, /CARGO_CFG_TARGET_ENV/);
  assert.match(build, /new_without_app_manifest\(\)/);
  assert.match(build, /cargo:rustc-link-arg=\/MANIFEST:EMBED/);
  assert.match(build, /cargo:rustc-link-arg=\/MANIFESTINPUT:/);
  assert.match(build, /cargo:rerun-if-changed=/);
  assert.doesNotMatch(build, /rustc-link-arg-(?:bins|tests)=/);
  const manifest = read("src-tauri/windows-app-manifest.xml");
  assert.match(manifest, /name="Microsoft.Windows.Common-Controls"/);
  assert.match(manifest, /version="6\.0\.0\.0"/);
  assert.match(manifest, /processorArchitecture="\*"/);
  assert.match(manifest, /publicKeyToken="6595b64144ccf1df"/);
});

test("Windows artifact workflow compiles every Rust target and emits the installer and portable ZIP", () => {
  // The manually dispatched artifact workflow is the current Windows package
  // path. Compile all test targets because the computer-use test EXEs do not
  // load on windows-latest, and never hide a failed compile.
  const artifact = read(".github/workflows/build-windows-artifact.yml");
  assert.match(artifact, /run: cargo test --manifest-path src-tauri\/Cargo\.toml --tests --no-run/);
  assert.match(artifact, /VandCode-\$version-windows-x64\.zip/);
  assert.match(artifact, /Compress-Archive/);
  for (const resource of ["codex-runtime/bin/codex.exe", "licenses/CC-GUI.txt", "licenses/Codex-LICENSE.txt", "agent-catalogs/agency-agents/manifest.json"]) {
    assert.ok(artifact.includes(resource), `Missing portable resource: ${resource}`);
  }
  assert.match(artifact, /SHA256SUMS\.txt/);
  assert.doesNotMatch(artifact, /continue-on-error: true/);
});

test("Windows portable ZIP stages configured resources and Mac artifacts carry SHA-256 files", () => {
  const artifact = read(".github/workflows/build-windows-artifact.yml");
  assert.match(artifact, /Get-Content "src-tauri\/tauri\.conf\.json"/);
  assert.match(artifact, /Get-Content "src-tauri\/tauri\.windows\.conf\.json"/);
  assert.match(artifact, /Get-ChildItem -LiteralPath \$source/);
  assert.match(artifact, /codex-runtime\/bin\/codex\.exe/);
  const mac = read(".github/workflows/macos.yml");
  assert.match(mac, /shasum -a 256 artifacts\/VandCode-\*-macos-/);
  assert.match(mac, /SHA256SUMS-macos-/);
  assert.match(mac, /path:\s*\|\s*artifacts\/VandCode-/);
});

// Packaged builds apply their CSP plus a build step that tags every inline
// <style>/<script> in index.html with a __TAURI_*_NONCE__ token (tauri-codegen
// inject_nonce_token) and appends the nonce to the matching directive at
// runtime (tauri replace_csp_nonce). A nonce cancels 'unsafe-inline' in the
// same directive, so a single inline <style> in index.html makes the webview
// refuse every stylesheet created at runtime — plugin styles.css bundles and
// ctx.theme.injectCss included — with no JS error to surface. v1.0.9 shipped
// the boot splash inline and silently lost all plugin styling in packaged
// builds only (dev is unaffected: the dev HTML never gets the token). Keep
// boot assets external and 'unsafe-inline' in style-src.
test("index.html keeps boot assets external so Tauri's CSP nonce can't disable runtime-injected plugin CSS", () => {
  // Comments may name the tags they forbid; only real elements count.
  const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
  assert.doesNotMatch(html, /<style[\s>]/, "inline <style> would nonce style-src and block every plugin stylesheet");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, "inline <script> would nonce script-src");
  assert.match(html, /<link rel="stylesheet" href="\/boot\.css"\s*\/?>/, "boot.css must be linked");
  assert.match(read("public/boot.css"), /#boot-splash\b/);
  assert.match(read("src-tauri/tauri.conf.json"), /style-src 'self' 'unsafe-inline'/, "plugin runtime CSS relies on style-src 'unsafe-inline'");
});

// tauri-bundler 2.10.3 fetches NSIS with one unretried GET; release run
// 42564996572 died with `http status: 504` after the app had compiled. Both
// workflows must seed the cache tauri-bundler validates (%LOCALAPPDATA%\tauri
// \NSIS) before bundling, and the script must pin the same artifacts/hashes as
// the bundler. Keep the constants in sync with @tauri-apps/cli upgrades.
test("Windows bundling seeds the NSIS cache instead of relying on tauri-bundler's single download", () => {
  const script = read("scripts/prefetch-tauri-nsis.ps1");
  assert.match(script, /releases\/download\/nsis-3\.13\/nsis-3\.13\.zip/);
  assert.match(script, /DB14F8AF2EA346B786C6AE19343F61AAF5E09B8E/);
  assert.match(script, /nsis_tauri_utils-v0\.5\.3\/nsis_tauri_utils\.dll/);
  assert.match(script, /75197FEE3C6A814FE035788D1C34EAD39349B860/);
  assert.match(script, /Join-Path \$env:LOCALAPPDATA 'tauri'/);
  assert.match(script, /Plugins\\x86-unicode\\additional\\nsis_tauri_utils\.dll/);

  const workflow = read(".github/workflows/build-windows-artifact.yml");
  const prefetch = workflow.indexOf("scripts/prefetch-tauri-nsis.ps1");
  const bundle = workflow.indexOf("--bundles nsis");
  assert.ok(prefetch > 0, "build-windows-artifact.yml must run scripts/prefetch-tauri-nsis.ps1");
  assert.ok(bundle > prefetch, "build-windows-artifact.yml must seed NSIS before the bundling step");
});
