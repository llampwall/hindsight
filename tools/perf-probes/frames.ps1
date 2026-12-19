# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# One recorded window of the raw frame record (frameRecord3d, docs/FRAME-RATE.md Round 1): pause, the
# same follow, view and seek every time, the variant's setup, play, settle, record, stop, save the raw
# record and the late links. Run from the repo root on the app at CDP 9333 (theater.mjs), the app at
# AboveNormal. The variant and reset are JavaScript run on the page (knobs, `__it3dPerfOn`).
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][string]$Label,
  [Parameter(Mandatory = $true)][double]$At,
  [double]$Seconds = 6,
  [double]$Settle = 1.5,
  [string]$Follow = '',
  [string]$View = '',
  [string]$Variant = '',
  [string]$Reset = '',
  [switch]$NoGpuTimers
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Out | Out-Null
$t = 'tools/theater.mjs'
# Never a window off the app's own defaults (`theater.mjs defaults on` sets 1080p and fov 104 and
# skips the player's Halo files; Jordan, 2026-12-19).
$defaults = node $t defaults 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw "frames.ps1: $($defaults.Trim())" }
node $t pause | Out-Null
if ($Follow) { node $t follow $Follow | Out-Null }
if ($View) { node $t view $View | Out-Null }
node $t seek $At | Out-Null
$perf = if ($NoGpuTimers) { 'false' } else { 'true' }
node $t eval "window.__it3dPerfOn = $perf" | Out-Null
if ($Variant) { node $t eval $Variant | Out-Null }
$before = node $t eval "(window.__it3dLateLinks?.list?.length ?? null)"
node $t play | Out-Null
Start-Sleep -Milliseconds ([int]($Settle * 1000))
$frames = [int][Math]::Ceiling($Seconds * 130)
# The machine's other load during the window: CPU of every process outside the app's tree, in cores
# (a backup, a build, another app). A window above 1 core of other load is marked CONFOUNDED.
$app = Get-CimInstance Win32_Process -Filter "Name='hindsight.exe'" | Select-Object -First 1
$all = Get-CimInstance Win32_Process
$tree = @($app.ProcessId)
for ($k = 0; $k -lt 5; $k++) { $tree = @($tree + ($all | Where-Object { $tree -contains $_.ParentProcessId } | ForEach-Object ProcessId)) | Select-Object -Unique }
$cpu0 = @{}; foreach ($p in Get-Process) { try { $cpu0[$p.Id] = $p.TotalProcessorTime.TotalMilliseconds } catch {} }
$w0 = [Environment]::TickCount64
node $t eval "window.__it3dFrames.start($frames, { label: '$Label', at: $At })" | Out-Null
Start-Sleep -Milliseconds ([int]($Seconds * 1000))
node $t eval 'window.__it3dFrames.stop()' | Out-Null
$wall = [Environment]::TickCount64 - $w0
$others = foreach ($p in Get-Process) { if ($tree -notcontains $p.Id -and $cpu0.ContainsKey($p.Id)) { try { [pscustomobject]@{ Name = $p.ProcessName; Cores = ($p.TotalProcessorTime.TotalMilliseconds - $cpu0[$p.Id]) / $wall } } catch {} } }
$otherCores = [Math]::Round(($others | Measure-Object Cores -Sum).Sum, 2)
$top = ($others | Sort-Object Cores -Descending | Select-Object -First 4 | ForEach-Object { '{0} {1:N2}' -f $_.Name, $_.Cores }) -join ', '
$loadLine = "other load $otherCores cores ($top)" + $(if ($otherCores -gt 1) { ' CONFOUNDED' } else { '' })
[IO.File]::WriteAllText((Join-Path $Out "$Label.load.txt"), $loadLine)
node $t pause | Out-Null
$json = node $t eval 'window.__it3dFrames.json()'
$after = node $t eval "(window.__it3dLateLinks?.list?.length ?? null)"
if ($Reset) { node $t eval $Reset | Out-Null }
$file = Join-Path $Out "$Label.json"
[IO.File]::WriteAllText($file, $json)
$links = node $t links 2>&1 | Out-String
[IO.File]::WriteAllText((Join-Path $Out "$Label.links.txt"), "before=$before after=$after`n$links")
"$Label saved ($((Get-Item $file).Length) bytes), late links before $before after $after, $loadLine"
