# Stage the pinned native runtime without installing or changing a global CLI.
[CmdletBinding()]
param([string]$PackageRoot)
$ErrorActionPreference = 'Stop'
$version = '0.179.0'
$repository = Split-Path -Parent $PSScriptRoot
if (-not $PackageRoot) {
    $installed = Get-Command codex -ErrorAction SilentlyContinue
    if ($installed) {
        $candidate = Join-Path (Split-Path $installed.Source) 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64'
        if ((Test-Path "$candidate/package.json") -and ((Get-Content "$candidate/package.json" -Raw | ConvertFrom-Json).version -eq "$version-win32-x64")) {
            $PackageRoot = $candidate
        }
    }
}
if (-not $PackageRoot) {
    $stage = Join-Path $repository 'artifacts/codex-npm'
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    npm.cmd install --prefix $stage --ignore-scripts --no-save --no-audit --no-fund "@openai/codex@$version-win32-x64"
    if ($LASTEXITCODE -ne 0) { throw 'Codex package download failed' }
    $PackageRoot = Join-Path $stage 'node_modules/@openai/codex'
}
$manifest = Get-Content -LiteralPath "$PackageRoot/package.json" -Raw | ConvertFrom-Json
if ($manifest.version -ne "$version-win32-x64" -or $manifest.name -ne '@openai/codex') { throw 'Unexpected Codex package' }
$vendor = Join-Path $PackageRoot 'vendor/x86_64-pc-windows-msvc'
$destination = Join-Path $repository 'src-tauri/resources/codex-runtime'
foreach ($file in @('codex-package.json', 'bin/codex.exe', 'bin/codex-code-mode-host.exe', 'codex-resources/codex-command-runner.exe', 'codex-resources/codex-windows-sandbox-setup.exe', 'codex-path/rg.exe')) {
    $target = Join-Path $destination $file
    New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $vendor $file) -Destination $target -Force
}
Write-Output "Staged Codex $version for win32-x64"
