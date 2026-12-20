# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# A counterbalanced A/B of the raw frame record (docs/FRAME-RATE.md, decision rule): one A/A pair
# first (aa0: A then A2, the session's noise before the pairs), $Pairs ABBA pairs from the same seek,
# then one A/A pair last (aa1: A then A2, after): 16 windows by default, each through frames.ps1
# bounded by film frames (-UntilFrame, the same film time for every window). Analyse the folder with
# frames-analyze.mjs. Run from the repo root.
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][double]$At,
  [Parameter(Mandatory = $true)][int]$UntilFrame,
  [double]$TimeoutS = 60,
  [string]$A = '',
  [string]$B = '',
  [string]$Reset = '',
  [int]$Pairs = 6,
  [string]$Follow = '',
  [string]$View = '',
  [switch]$NoGpuTimers,
  [switch]$AnyFollow,
  # A window frames.ps1 marks DISTURBED (one outside process at half a core or more) is moved to
  # <Out>\disturbed and taken again, up to $Retakes times; before each take the script waits up to
  # $QuietWaitS for no outside process to use half a core over 3 s.
  [int]$Retakes = 2,
  [double]$QuietWaitS = 180
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
function Wait-Quiet {
  $deadline = (Get-Date).AddSeconds($QuietWaitS)
  while ($true) {
    $app = @(Get-CimInstance Win32_Process -Filter "Name='hindsight.exe'" | ForEach-Object ProcessId)
    $all = Get-CimInstance Win32_Process
    $tree = $app
    for ($k = 0; $k -lt 5; $k++) { $tree = @($tree + ($all | Where-Object { $tree -contains $_.ParentProcessId } | ForEach-Object ProcessId)) | Select-Object -Unique }
    $c0 = @{}; foreach ($p in Get-Process) { try { $c0[$p.Id] = $p.TotalProcessorTime.TotalMilliseconds } catch {} }
    Start-Sleep -Seconds 3
    $busy = foreach ($p in Get-Process) {
      if ($tree -notcontains $p.Id -and $c0.ContainsKey($p.Id)) {
        try { $c = ($p.TotalProcessorTime.TotalMilliseconds - $c0[$p.Id]) / 3000; if ($c -ge 0.5) { '{0} {1:N2}' -f $p.ProcessName, $c } } catch {}
      }
    }
    if (-not $busy) { return }
    if ((Get-Date) -ge $deadline) { Write-Host "frames-ab: still busy after ${QuietWaitS}s ($($busy -join ', ')), taking the window anyway"; return }
    Write-Host "frames-ab: waiting for quiet ($($busy -join ', '))"
  }
}
$order = @()
$order += , @("aa0", 'A'); $order += , @("aa0", 'A2')
for ($i = 0; $i -lt $Pairs; $i++) {
  if ($i % 2 -eq 0) { $order += , @("p$i", 'A'); $order += , @("p$i", 'B') } else { $order += , @("p$i", 'B'); $order += , @("p$i", 'A') }
}
$order += , @("aa1", 'A'); $order += , @("aa1", 'A2')
$n = 0
foreach ($o in $order) {
  $pair = $o[0]; $side = $o[1]
  $js = if ($side -eq 'B') { $B } else { $A }
  $label = '{0:d2}-{1}-{2}' -f $n, $pair, $side
  $common = @{ Out = $Out; Label = $label; At = $At; UntilFrame = $UntilFrame; TimeoutS = $TimeoutS; Variant = $js; Reset = $Reset; Follow = $Follow; View = $View }
  if ($NoGpuTimers) { $common.NoGpuTimers = $true }
  if ($AnyFollow) { $common.AnyFollow = $true }
  for ($try = 0; ; $try++) {
    Wait-Quiet
    & "$here\frames.ps1" @common
    $load = Get-Content (Join-Path $Out "$label.load.txt") -Raw
    if ($load -notmatch 'DISTURBED' -or $try -ge $Retakes) { break }
    $dir = New-Item -ItemType Directory -Force (Join-Path $Out 'disturbed')
    Get-ChildItem $Out -File -Filter "$label.*" | ForEach-Object { Move-Item $_.FullName (Join-Path $dir.FullName ($_.Name -replace "^$([regex]::Escape($label))", "$label-try$try")) -Force }
    Write-Host "frames-ab: $label DISTURBED, retaking ($($try + 1) of $Retakes)"
  }
  $n++
}