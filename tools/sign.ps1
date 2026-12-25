#requires -Version 7
# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# Windows release signing for package.ps1 and Inno Setup's SignTool callback.
# The Azure account settings and tools live outside the checkout and the package.
[CmdletBinding(DefaultParameterSetName = 'Sign')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Check')][switch]$Check,
    [Parameter(Mandatory, ParameterSetName = 'Sign')][string]$Exe,
    [Parameter(ParameterSetName = 'Sign')][switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'

$kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$tool = Get-ChildItem -Path "$kits\10.*\x64\signtool.exe" -File |
    Where-Object { [version]$_.Directory.Parent.Name -ge [version]'10.0.22621.0' } |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
    Select-Object -First 1 -ExpandProperty FullName
if (-not $tool) { throw 'Signing requires the x64 Windows SDK SignTool (10.0.22621 or newer).' }

if (-not $VerifyOnly) {
    $root = Join-Path $env:LOCALAPPDATA 'Hindsight\Signing'
    $metadata = Join-Path $root 'metadata.json'
    $dlib = Join-Path $root 'bin\x64\Azure.CodeSigning.Dlib.dll'
    foreach ($file in $metadata, $dlib) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Missing $file. See docs\RELEASING.md for signing setup."
        }
    }

    # The Azure SDK can use an installed CLI or Microsoft's per-user ZIP distribution.
    $savedPath = $env:PATH
    try {
        $bin = Join-Path $env:LOCALAPPDATA 'Programs\AzureCLI\bin'
        if (Test-Path -LiteralPath (Join-Path $bin 'az.cmd')) { $env:PATH = "$bin;$savedPath" }
        if ($Check) {
            $cli = Get-Command az.cmd -CommandType Application -ErrorAction SilentlyContinue
            if (-not $cli) {
                throw 'Azure CLI is required for signing. See docs\RELEASING.md.'
            }
            & $cli.Source account show --only-show-errors --output none
            if ($LASTEXITCODE -ne 0) {
                throw ('Before packaging with -Sign, run & "{0}" login' -f $cli.Source)
            }
            return
        }

        # Artifact Signing uses short-lived certificates. Always request an RFC 3161 timestamp.
        & $tool sign /fd SHA256 /tr 'http://timestamp.acs.microsoft.com' /td SHA256 /dlib $dlib /dmdf $metadata $Exe
        if ($LASTEXITCODE -ne 0) { throw "SignTool sign failed (exit $LASTEXITCODE): $Exe" }
    }
    finally { $env:PATH = $savedPath }
}

# /pa uses Windows Authenticode policy. /tw warns on a missing timestamp.
# Treat warnings (exit 2) as failures too, including when called by ISCC.
& $tool verify /pa /tw $Exe
if ($LASTEXITCODE -ne 0) { throw "SignTool verify failed (exit $LASTEXITCODE): $Exe" }
