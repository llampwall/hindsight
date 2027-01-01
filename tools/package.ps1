#requires -Version 7
# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
<#
.SYNOPSIS
    Builds the packaged Hindsight: one self-contained Windows exe with the
    web viewer embedded, plus a release zip.

.DESCRIPTION
    The script builds the web app (web\npm run build), stages web\dist\index.html and
    web\dist\assets into internal\webdist\files (the dev fixtures in web\dist\dev never
    leave web\dist), builds the Go binary with the embedweb tag, the version and a
    static MinGW link (no libwinpthread-1.dll on the user's machine), and writes under
    dist\:

        dist\hindsight.exe
        dist\hindsight-<version>-windows-amd64\
            hindsight.exe
            LICENSE
            NOTICE.md
            README.md
            docs\KNOWN-ISSUES.md
            docs\CHANGELOG.md
            <third-party license texts from third_party\>
        dist\hindsight-<version>-windows-amd64.zip
        dist\hindsight-setup.exe     (with -Installer)
        dist\SHA256SUMS.txt          (zip, any installer and, with -Sign, the standalone exe)

    Before the zip, the load check (web\scripts\release-check.mjs) runs the new exe on this
    machine's app data folder (or, when the app is open, the same bundle against it) and
    loads one stored match in a headless browser; a match that does not reach ready, or any
    error the page reports, stops the script. -SkipLoadCheck skips it.

    -Sign signs and timestamps the app before making the zip. With -Installer it also
    signs Setup and its uninstaller. See docs\RELEASING.md for the local Azure setup.
    Without -Sign the build needs no signing tools or Azure credentials.

    Any failing step stops the script with a non-zero exit and a clear message.

    Set $env:IT3D_PERF_BUILD='1' before running for an unminified web build for profiling: the
    child npm/vite build inherits the variable, and function names survive for CPU profiles
    (web\vite.config.ts, tools\theater.mjs profile).
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [switch]$SkipWeb,

    [switch]$Installer,

    # The installer's identity: a GUID without braces (default: the default build's). The
    # installer's AppId and the exe's Installed-apps entry key (cmd\infinite-theater-3d\
    # installed_app.go) both come from it, so a variant build's installer takes its own and
    # the two builds keep their own entries. Passed to ISCC (-DAppId) and baked into the
    # exe (-X main.InstallerAppID).
    [string]$AppId = '9B6C1F2E-4D7A-4E3B-9C58-2A0D6E7F4C11',

    # Skip the load check (step 4b), for a machine with no stored match to load.
    [switch]$SkipLoadCheck,

    # Where the exe, the release folder and the zip are written (default: dist\ in the repo).
    [string]$OutDir,

    # --- A build variant: a second build that runs beside the default one at the same time
    # (cmd\infinite-theater-3d\variant.go). With none of these the output is the default build.
    # The variant's id (lowercase letters, digits, dashes): its own server lock, logs and WebView2
    # profile; the data folder, its caches and the match store are shared with the default build.
    [ValidatePattern('^$|^[a-z0-9][a-z0-9-]*$')]
    [string]$Variant,
    # The exe's file name (default hindsight.exe).
    [string]$ExeName = 'hindsight.exe',
    # An .ico for the exe and its window (default assets\icon\hindsight.ico).
    [string]$Icon,
    # The window title's name and the exe's product name (default Hindsight).
    [string]$Title,
    # The default HTTP port (default 8177) and the DevTools port the window opens by default
    # (default none). The --addr flag and IT3D_DEVTOOLS_PORT(_<ID>) still override them.
    [ValidateRange(0, 65535)]
    [int]$Port = 0,
    [ValidateRange(0, 65535)]
    [int]$DevToolsPort = 0,

    [switch]$Sign
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $PSCommandPath
$repo = Split-Path -Parent $scriptDir
if (-not $repo -or -not (Test-Path $repo)) { throw "cannot resolve repo root: PSCommandPath=$PSCommandPath scriptDir=$scriptDir repo=$repo" }

# --- 1. Toolchain check: whatever Go, gcc and Node are on PATH; say which one is missing.
$missing = @()
if (-not (Get-Command go -ErrorAction SilentlyContinue)) { $missing += 'go' }
if (-not (Get-Command gcc -ErrorAction SilentlyContinue)) { $missing += 'gcc (a C toolchain for cgo)' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { $missing += 'npm' }
if ($missing) {
    throw "missing from PATH: $($missing -join ', ')"
}
if (-not $env:CGO_ENABLED) { $env:CGO_ENABLED = '1' }
if ($Sign) {
    $signScript = Join-Path $scriptDir 'sign.ps1'
    & $signScript -Check
}

# --- 2. Web build (unless -SkipWeb).
if (-not $SkipWeb) {
    Push-Location (Join-Path $repo 'web')
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed (exit $LASTEXITCODE)" }
    }
    finally { Pop-Location }
}
$dist = Join-Path (Join-Path $repo 'web') 'dist'
if (-not (Test-Path (Join-Path $dist 'index.html'))) {
    throw "web build missing: $dist\index.html (run without -SkipWeb, or build web first)"
}

# --- 3. Stage the viewer: the root files and assets only. web\dist\dev is local development
# fixtures and never ends up in the exe or the zip.
$stage = Join-Path (Join-Path (Join-Path $repo 'internal') 'webdist') 'files'
$srcAssets = Join-Path $dist 'assets'
$dstAssets = Join-Path $stage 'assets'
New-Item -ItemType Directory -Force -Path $dstAssets | Out-Null
# Drop the files of an earlier staging (asset names carry a content hash, so an old build
# leaves other names behind). The tracked placeholder stays.
Get-ChildItem -LiteralPath $stage -File | Where-Object Name -ne 'placeholder' | Remove-Item
Get-ChildItem -LiteralPath $dstAssets -File | Remove-Item
# Every file at the build's root: index.html plus web\public's files (the favicon, the
# wordmark). Folders other than assets\ (web\dist\dev) stay out.
Get-ChildItem -LiteralPath $dist -File | Copy-Item -Destination $stage
if (Test-Path $srcAssets) {
    Get-ChildItem -LiteralPath $srcAssets -File | Copy-Item -Destination $dstAssets
}

# --- 4. The packaged binary: embed tag, version, no debug info, static MinGW link.
$outDir = if ($OutDir) { $OutDir } else { Join-Path $repo 'dist' }
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
# A full path: the load check (4b) runs from web\, where a relative -OutDir names nothing.
$outDir = (Resolve-Path -LiteralPath $outDir).Path
# The exe takes the app's name (installation-08.exe before the Hindsight rename); the Go package folder (cmd\infinite-theater-3d), the module
# path and the data folder (%LOCALAPPDATA%\infinite-theater-3d) keep the old one.
$exeName = $ExeName
if ($exeName -notmatch '\.exe$') { $exeName += '.exe' }
$variantFlags = ''
if ($Variant) { $variantFlags += " -X main.VariantID=$Variant" }
if ($Title) { $variantFlags += " -X 'main.VariantTitle=$Title'" }
if ($Port) { $variantFlags += " -X main.VariantPort=$Port" }
if ($DevToolsPort) { $variantFlags += " -X main.VariantDevToolsPort=$DevToolsPort" }
if ($variantFlags) { Write-Host "Variant:$variantFlags" }
# The commit the exe is built from, for the server log's start line and every report's
# build identity (cmd\infinite-theater-3d\build_identity.go): `git -C` honors a worktree's
# .git file. Go's own VCS stamp is turned off (-buildvcs=false): in a package worktree it named
# the main checkout's HEAD instead (pkg93 said main's 3ea7b3e4). Read before the variant
# resources below rewrite two tracked files, which made every variant build read -dirty.
$commit = (& git -C $repo rev-parse HEAD 2>$null | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or -not $commit) { $commit = '' }
elseif (& git -C $repo status --porcelain --untracked-files=no 2>$null) { $commit = "$commit-dirty" }
# The PE resources for this build only: its version (Windows shows it in the exe's properties;
# the tracked ones say the development version) and a variant's icon or title. Made inside the
# try below, whose finally puts the tracked ones back, also when making them fails.
$rsrcDir = Join-Path (Join-Path $repo 'cmd') 'infinite-theater-3d'
$rsrcSaved = @{
    syso = [IO.File]::ReadAllBytes((Join-Path $rsrcDir 'rsrc_windows_amd64.syso'))
    rc   = [IO.File]::ReadAllBytes((Join-Path $rsrcDir 'resources.rc'))
}
$resArgs = @{ Repo = $repo; Version = $Version }
if ($Icon) { $resArgs.Icon = (Resolve-Path -LiteralPath $Icon).Path }
if ($Title) { $resArgs.DisplayName = $Title }
$exe = Join-Path $outDir $exeName
Push-Location $repo
try {
    if ($Icon -or $Title -or (Get-Command windres.exe -ErrorAction SilentlyContinue)) {
        & (Join-Path $scriptDir 'resources.ps1') @resArgs
    }
    else { Write-Warning "windres.exe was not found: the exe's file properties will not show version $Version" }
    # -H=windowsgui: the packaged exe is a GUI-subsystem program, so a double-click opens
    # no console window; launched from a terminal it takes that terminal's console over
    # (cmd\infinite-theater-3d\console_windows.go).
    # The private update channel (cmd\infinite-theater-3d\self_update.go): baked in only when both
    # variables are set in the packaging shell, never committed. Unset, the build has no self-update.
    # A build without them updates in place from the latest GitHub release's hindsight.exe.
    $updateFlags = ''
    if ($env:IT3D_UPDATE_MANIFEST_URL -and $env:IT3D_UPDATE_PUBLIC_KEY) {
        $updateFlags = " -X main.UpdateManifestURL=$($env:IT3D_UPDATE_MANIFEST_URL) -X main.UpdatePublicKey=$($env:IT3D_UPDATE_PUBLIC_KEY)"
        Write-Host "Update channel: $($env:IT3D_UPDATE_MANIFEST_URL)"
    }
    elseif ($env:IT3D_UPDATE_MANIFEST_URL -or $env:IT3D_UPDATE_PUBLIC_KEY) {
        throw 'Set both IT3D_UPDATE_MANIFEST_URL and IT3D_UPDATE_PUBLIC_KEY, or neither.'
    }
    & go build -tags embedweb -trimpath -buildvcs=false -ldflags "-s -w -H=windowsgui -X main.Version=$Version -X main.Commit=$commit -X main.InstallerAppID=$AppId$updateFlags$variantFlags -extldflags=-static" -o $exe ./cmd/infinite-theater-3d
    if ($LASTEXITCODE -ne 0) { throw "go build failed (exit $LASTEXITCODE)" }
}
finally {
    Pop-Location
    [IO.File]::WriteAllBytes((Join-Path $rsrcDir 'rsrc_windows_amd64.syso'), $rsrcSaved.syso)
    [IO.File]::WriteAllBytes((Join-Path $rsrcDir 'resources.rc'), $rsrcSaved.rc)
}

# Embed the app manifest (per-monitor-v2 DPI awareness, long-path awareness, Common Controls
# v6, Windows 10) into the just-built exe, replacing Go's own default manifest. Without this
# step a packaged build ships DPI-unaware (soft, bitmap-stretched at display scaling above
# 100%) even though the dev/run path picks it up via the same app.manifest. embed-manifest.ps1
# throws (stopping this script, since $ErrorActionPreference is Stop here too) on any failure,
# including a missing mt.exe.
& (Join-Path $scriptDir 'embed-manifest.ps1') -Exe $exe

# --- 4b. Load check: the just-built exe loads one stored match end to end in a headless
# browser (web\scripts\release-check.mjs). test.18 and test.19 shipped with every match stuck
# on "Decoding materials" because nothing ever loaded a match from the minified bundle. Exit 1
# (the scene never got ready, or the page reported an error) stops the packaging; exit 2 (no
# stored match with a built map on this machine) only warns.
if (-not $SkipLoadCheck) {
    Push-Location (Join-Path $repo 'web')
    try {
        & node scripts/release-check.mjs --exe $exe
        $check = $LASTEXITCODE
    }
    finally { Pop-Location }
    if ($check -eq 2) {
        Write-Warning 'load check skipped: no stored match with a built map on this machine'
    }
    elseif ($check -ne 0) {
        throw "load check failed (exit $check): the packaged build did not load a match; see the [release-check] lines above"
    }
}

# The manifest is the last change to the PE. Sign once so the updater, zip and
# installer all get the very same signed bytes.
if ($Sign) { & $signScript -Exe $exe }

# --- 5. The release folder and the zip.
$name = "$([IO.Path]::GetFileNameWithoutExtension($exeName))-$Version-windows-amd64"
$pkgDir = Join-Path $outDir $name
New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null
Get-ChildItem -LiteralPath $pkgDir -File | Remove-Item
Copy-Item -LiteralPath $exe -Destination (Join-Path $pkgDir $exeName)
foreach ($f in 'LICENSE', 'NOTICE.md', 'README.md') {
    Copy-Item -LiteralPath (Join-Path $repo $f) -Destination $pkgDir
}
# The README links the known-issues list by its repo path.
$pkgDocs = Join-Path $pkgDir 'docs'
New-Item -ItemType Directory -Force -Path $pkgDocs | Out-Null
Copy-Item -LiteralPath (Join-Path (Join-Path $repo 'docs') 'KNOWN-ISSUES.md') -Destination $pkgDocs
Copy-Item -LiteralPath (Join-Path (Join-Path $repo 'docs') 'CHANGELOG.md') -Destination $pkgDocs
# Third-party license texts the repo already carries.
$tp = Join-Path $repo 'third_party'
Get-ChildItem -LiteralPath $tp -Recurse -File |
    Where-Object { $_.Name -match '^(LICENSE|COPYING|NOTICE)' } |
    ForEach-Object {
        $rel = $_.FullName.Substring($tp.Length).TrimStart('\')
        $dest = Join-Path (Join-Path $pkgDir 'third_party') $rel
        New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $dest
    }
$zip = Join-Path $outDir "$name.zip"
if (Test-Path $zip) { Remove-Item -LiteralPath $zip }
Compress-Archive -Path $pkgDir -DestinationPath $zip

# --- 6. The installer (only with -Installer): compile tools\installer.iss with Inno
# Setup 6 (ISCC.exe), found on PATH first, then the usual per-user and system install
# locations. The script takes the version, the release folder and the build's identity —
# the installer's AppId (-AppId), the displayed name (-DAppName, the -Title when given),
# the exe's file name (-DExeName), the output's base name (-DSetupName, the exe's base
# name plus "-setup") and the variant suffix (-DVariantSuffix) — as /D defines; the
# output lands in the output folder (/O, dist\ by default) as <setup name>.exe. For the
# default build that is hindsight-setup.exe, a fixed name, so the release's
# https://github.com/llampwall/hindsight/releases/latest/download/hindsight-setup.exe
# is a stable link for every version; a variant build's installer takes its own -AppId
# and output name, so it installs, updates and uninstalls beside the default build.
if ($Installer) {
    $iscc = (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
    if (-not $iscc) {
        $candidates = @(
            (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
            (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
        )
        foreach ($c in $candidates) {
            if ($c -and (Test-Path $c)) { $iscc = $c; break }
        }
    }
    if (-not $iscc) {
        throw "ISCC.exe (Inno Setup 6) not found on PATH or in: $($candidates -join ', ')"
    }
    Write-Host "Compiling installer with $iscc ..."
    $appName = if ($Title) { $Title } else { 'Hindsight' }
    $setupName = [IO.Path]::GetFileNameWithoutExtension($exeName) + '-setup'
    $suffix = if ($Variant) { "-$Variant" } else { '' }
    $signOptions = @()
    if ($Sign) {
        # Inno substitutes $q for a quote and $f for the quoted file to sign.
        # Escape literal dollar signs in paths before handing them to ISCC.
        $pwsh = Join-Path $PSHOME 'pwsh.exe'
        $command = '/SHindsightSign=$q{0}$q -NoProfile -NonInteractive -File $q{1}$q -Exe $f' -f `
            $pwsh.Replace('$', '$$'), $signScript.Replace('$', '$$')
        $signOptions = @('/DSignBuild', $command)
    }
    & $iscc @signOptions "/DVersion=$Version" "/DPackageDir=$pkgDir" "/DAppId=$AppId" "/DAppName=$appName" "/DExeName=$exeName" "/DSetupName=$setupName" "/DVariantSuffix=$suffix" "/O$outDir" (Join-Path $scriptDir 'installer.iss')
    if ($LASTEXITCODE -ne 0) { throw "ISCC failed (exit $LASTEXITCODE)" }
    $setup = Join-Path $outDir "$setupName.exe"
    if (-not (Test-Path $setup)) { throw "installer was not produced: $setup" }
    if ($Sign) { & $signScript -Exe $setup -VerifyOnly }
}

# --- 7. SHA-256 checksums for the release files, so a download can be verified against
# what was published. Written next to the files in the output dir, in standard sha256sum
# format: one line per file, "<lowercase hex>  <file name>".
$releaseFiles = @($zip)
if ($Sign) { $releaseFiles += $exe }
if ($Installer) { $releaseFiles += $setup }
$shaLines = foreach ($f in $releaseFiles) {
    '{0}  {1}' -f (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower(), (Split-Path -Leaf $f)
}
$shaFile = Join-Path $outDir 'SHA256SUMS.txt'
Set-Content -LiteralPath $shaFile -Value $shaLines -Encoding utf8

Write-Host ''
Write-Host "Packaged build ${name}:"
Write-Host "  exe:  $exe ($((Get-Item $exe).Length) bytes)"
Write-Host "  zip:  $zip ($((Get-Item $zip).Length) bytes)"
if ($Installer) {
    Write-Host "  installer: $setup ($((Get-Item $setup).Length) bytes)"
}
Write-Host "  folder: $pkgDir"
Write-Host "  checksums: $shaFile"
$shaLines | ForEach-Object { Write-Host "      $_" }
