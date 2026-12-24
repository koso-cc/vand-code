#!/usr/bin/env bash
# A macOS host can also cross-compile the Apple Silicon bundle from Intel.
set -euo pipefail
cd "$(dirname "$0")/.."
machine=${VAND_MAC_TARGET:-$(uname -m)}
case "$machine" in
  arm64)
    arch=arm64
    target=aarch64-apple-darwin
    hash='JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==' ;;
  x86_64)
    arch=x64
    target=x86_64-apple-darwin
    hash='k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ==' ;;
  *) exit 1 ;;
esac
test "$(uname -s)" = Darwin
version=$(node -p "require('./package.json').version")
test "$version" = "$(node -p "require('./src-tauri/tauri.conf.json').version")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fLsS --retry 3 "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-darwin-$arch.tgz" -o "$tmp/codex.tgz"
test "$(openssl dgst -sha512 -binary "$tmp/codex.tgz" | openssl base64 -A)" = "$hash"
tar -xzf "$tmp/codex.tgz" -C "$tmp"
runtime=src-tauri/resources/codex-runtime
mkdir -p "$runtime"
for item in bin/codex bin/codex-code-mode-host codex-path/rg codex-package.json; do
  mkdir -p "$runtime/$(dirname "$item")"
  cp -p "$tmp/package/vendor/$target/$item" "$runtime/$item"
done
export MACOSX_DEPLOYMENT_TARGET=12.0
if [[ "$machine" == "$(uname -m)" ]]; then
  "$runtime/bin/codex" --version | grep -F '0.179.0'
  pnpm exec tauri build --bundles app --ci
  output=src-tauri/target/release
else
  test "$machine" = arm64
  rustup target add "$target"
  pnpm exec tauri build --target "$target" --bundles app --ci
  output="src-tauri/target/$target/release"
fi
app="$output/bundle/macos/V& Code.app"
bin="$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$app/Contents/Info.plist")"
engine="$app/Contents/Resources/codex-runtime/bin/codex"
test -x "$bin" && test -x "$engine"
test -f "$app/Contents/Resources/licenses/Codex-LICENSE.txt"
test -f "$app/Contents/Resources/licenses/CC-GUI.txt"
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version"
for file in "$bin" "$engine"; do
  lipo "$file" -verify_arch "$machine"
done
if otool -L "$bin" | grep -E '/opt/homebrew/|/usr/local/'; then exit 1; fi
# Ad hoc signature for local code integrity. This is not a Developer ID or notarization.
codesign --force --sign - "$app"
codesign --verify --deep --strict --verbose=2 "$app"
if [[ "$machine" == "$(uname -m)" ]]; then
  "$engine" --version | grep -F '0.179.0'
fi
if [[ "${GITHUB_ACTIONS:-}" == true && "$machine" == "$(uname -m)" ]]; then
  "$bin" >"$tmp/boot.log" 2>&1 &
  app_pid=$!
  sleep 10
  if ! kill -0 "$app_pid"; then tail -40 "$tmp/boot.log"; exit 1; fi
  kill "$app_pid"
  wait "$app_pid" || true
fi
mkdir -p "$tmp/volume" artifacts
ditto "$app" "$tmp/volume/V& Code.app"
ln -s /Applications "$tmp/volume/Applications"
dmg="artifacts/VandCode-$version-macos-$arch.dmg"
hdiutil create -ov -srcfolder "$tmp/volume" -volname 'V& Code' -format UDZO -fs HFS+ "$dmg"
hdiutil verify "$dmg"
shasum -a 256 "$dmg"
