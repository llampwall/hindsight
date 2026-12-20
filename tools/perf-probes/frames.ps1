# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# One recorded window of the raw frame record (frameRecord3d, docs/FRAME-RATE.md Round 1): pause, the
# same follow, view and seek every time, the variant's setup, the other-load snapshot BEFORE play, the
# record armed to end at film frame $UntilFrame, play, the status poll every second until the record
# is done, pause, the second snapshot, and the saves. The window is bounded by FILM FRAMES, so every
# window of a pair covers the same film time; nothing slow (WMI, node calls other than the 1 s status
# poll) runs between play and done. Run from the repo root on the app at CDP 9333 (theater.mjs), the
# app at AboveNormal. The variant and reset are JavaScript run on the page (knobs, `__it3dPerfOn`).
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][string]$Label,
  [Parameter(Mandatory = $true)][double]$At,
  [Parameter(Mandatory = $true)][int]$UntilFrame,
  [double]$TimeoutS = 60,
  [string]$Follow = '',
  [string]$View = '',
  [string]$Variant = '',
  [string]$Reset = '',
  [switch]$NoGpuTimers,
  # A window without -Follow keeps whatever player the page held, so it matches no baseline. Only a
  # run that means it (a free-camera window) passes -AnyFollow.
  [switch]$AnyFollow
)
$ErrorActionPreference = 'Stop'
if (-not $Follow -and -not $AnyFollow) { throw "frames.ps1: $Label needs -Follow <gamertag|xuid> (or -AnyFollow for a window that means it)" }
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
# The machine's other load, snapshotted BEFORE play: the app's process tree and every process's CPU
# time. The second snapshot after the window turns the CPU deltas into cores over the window's wall
# time (a backup, a build, another app). A window above 1 core of other load is marked CONFOUNDED.
function Get-LoadSnapshot {
  $app = Get-CimInstance Win32_Process -Filter "Name='hindsight.exe'" | Select-Object -First 1
  $all = Get-CimInstance Win32_Process
  $tree = @($app.ProcessId)
  for ($k = 0; $k -lt 5; $k++) { $tree = @($tree + ($all | Where-Object { $tree -contains $_.ParentProcessId } | ForEach-Object ProcessId)) | Select-Object -Unique }
  $cpu = @{}
  foreach ($p in Get-Process) { try { $cpu[$p.Id] = $p.TotalProcessorTime.TotalMilliseconds } catch {} }
  [pscustomobject]@{ Tree = $tree; Cpu = $cpu; Ticks = [Environment]::TickCount64 }
}
function Save-State([string]$path) {
  $s = node $t state 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "frames.ps1: state failed: $($s.Trim())" }
  [IO.File]::WriteAllText($path, $s)
}
# A screensaver draws on the GPU (Ribbons.scr ran through Round 5's recheck and part of Round 6, 5% of the 3D
# engine with the compositor's use doubled, about 2 ms of the heavy view's GPU; Codex found it): no window starts
# under one.
$saver = Get-Process | Where-Object { $_.Path -like '*.scr' } | Select-Object -First 1
if ($saver) { throw "frames.ps1: $Label refused: a screensaver is running ($($saver.ProcessName), pid $($saver.Id))" }
$snap0 = Get-LoadSnapshot
Save-State (Join-Path $Out "$Label.state.txt")
# Arm the record BEFORE play: it ends at the first drawn frame at or after $UntilFrame (no row for
# it) and drains 16 more drawn frames, so the late GPU results of the recorded frames still land.
node $t eval "window.__it3dFrames.start(10000, { label: '$Label', at: $At, askedFollow: '$Follow', askedView: '$View' }, { untilFilm: $UntilFrame, drainFrames: 16 })" | Out-Null
# The window's effective follow and view, as the record's meta took them at start, checked against what
# was asked BEFORE play: a control window that silently kept the page's previous follow is not matched
# to its baseline (Round 5's recheck, docs/FRAME-RATE.md section 13). The name is the Viewpoint menu's
# text for the followed xuid.
$who = node $t eval "(() => { const m = window.__it3dFrames.data().meta; const sel = document.querySelector('select[aria-label=Viewpoint]'); const o = sel ? [...sel.options].find((o) => o.value === (m.follow ?? '')) : null; return JSON.stringify({ follow: m.follow ?? null, name: o ? o.textContent.trim() : null, mode: m.mode ?? null }) })()" | ConvertFrom-Json
$wantMode = @{ '1st' = 'fp'; '3rd' = 'tp'; 'free' = 'free'; 'orbit' = 'orbit' }[$View.ToLower()]
if (-not $who.name -and $who.follow) {
  # No Viewpoint menu on this page (`theater.mjs follow` then follows by the ledger): the name is the
  # ledger's gamertag for the followed xuid, found the same way.
  $mid = node $t eval "window.__it3dState?.matchId ?? null"
  $led = Invoke-RestMethod "http://127.0.0.1:8177/api/matches/$mid/ledger"
  $who.name = ($led.events | Where-Object { $_.actor.xuid -eq $who.follow } | Select-Object -First 1).actor.gamertag
}
$followBad = $Follow -and -not ($who.follow -eq $Follow -or ($who.name -and $who.name.ToLower() -eq $Follow.ToLower()))
$viewBad = $wantMode -and $who.mode -ne $wantMode
if ($followBad -or $viewBad) {
  node $t eval 'window.__it3dFrames.stop()' | Out-Null
  throw "frames.ps1: $Label asked follow '$Follow' view '$View' but the page has follow '$($who.name)' ($($who.follow)) mode '$($who.mode)'"
}
Write-Host "$($Label): follow $($who.name) ($($who.follow)), mode $($who.mode)"
# The GPU's other users over the window: each process's 3D engine use (the GPU Engine counters), sampled
# about once a second on a thread until the window ends. CPU load alone missed two GPU spikes in Round 6's
# split (an A/A window at +9 ms of gpu.scene with no outside CPU).
$gpuFlag = [hashtable]::Synchronized(@{ stop = $false })
$gpuJob = Start-ThreadJob -ArgumentList $gpuFlag -ScriptBlock {
  param($flag)
  $acc = @{}; $n = 0
  while (-not $flag.stop) {
    try {
      $s = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction Stop).CounterSamples
      $n++
      foreach ($x in $s) { if ($x.InstanceName -match 'pid_(\d+)_') { $p = [int]$matches[1]; $acc[$p] = ($acc[$p] ?? 0) + $x.CookedValue } }
    } catch { Start-Sleep -Milliseconds 500 }
  }
  [pscustomobject]@{ N = $n; Acc = $acc }
}
node $t play | Out-Null
# Nothing slow between play and done: the poll is one node call per second.
$deadline = (Get-Date).AddSeconds($TimeoutS)
while ($true) {
  Start-Sleep -Seconds 1
  $raw = node $t eval 'JSON.stringify(window.__it3dFrames.status())'
  if ($LASTEXITCODE -ne 0) { throw "frames.ps1: status poll failed: $($raw.Trim())" }
  $status = $raw | ConvertFrom-Json
  Write-Host "$($Label): frames $($status.frames) lastFilm $($status.lastFilm) draining $($status.draining) done $($status.done)"
  if ($status.done) { break }
  if ((Get-Date) -ge $deadline) {
    $gpuFlag.stop = $true
    node $t eval 'window.__it3dFrames.stop()' | Out-Null
    node $t pause | Out-Null
    throw "frames.ps1: $Label did not reach film frame $UntilFrame within ${TimeoutS}s (last status $raw)"
  }
}
node $t pause | Out-Null
$gpuFlag.stop = $true
$gpu = Receive-Job $gpuJob -Wait -AutoRemoveJob
$snap1 = Get-LoadSnapshot
$wall = $snap1.Ticks - $snap0.Ticks
if ($wall -le 0) { $wall = 1 }
$others = foreach ($p in Get-Process) {
  if ($snap0.Tree -notcontains $p.Id -and $snap0.Cpu.ContainsKey($p.Id)) {
    try { [pscustomobject]@{ Name = $p.ProcessName; Cores = ($p.TotalProcessorTime.TotalMilliseconds - $snap0.Cpu[$p.Id]) / $wall } } catch {}
  }
}
$otherCores = [Math]::Round(($others | Measure-Object Cores -Sum).Sum, 2)
$top = ($others | Sort-Object Cores -Descending | Select-Object -First 4 | ForEach-Object { '{0} {1:N2}' -f $_.Name, $_.Cores }) -join ', '
# CONFOUNDED is the total (this PC idles near 1 core of other load); DISTURBED is one outside process at
# half a core or more over the window (a compile, a script), which frames-ab.ps1 retakes.
$oneMax = ($others | Measure-Object Cores -Maximum).Maximum
$loadLine = "other load $otherCores cores ($top)" + $(if ($otherCores -gt 1) { ' CONFOUNDED' } else { '' }) + $(if ($oneMax -ge 0.5) { ' DISTURBED' } else { '' })
# The GPU's other users: mean 3D engine percent per outside process (by name) over the samples. DISTURBED(gpu),
# which frames-ab.ps1 retakes like a CPU disturbance, marks one at 10% or more, a sum over GPU_OTHER_MAX, or any
# screensaver (caught by its .scr path, so the sum only has to catch heavy use). 15: the compositor idles near 3%
# and a browser tab in use adds about 3 to 4% (Jordan, 2026-12-20: light use of the PC is fine; ABBA pairs carry
# a steady load on both arms).
$GPU_OTHER_MAX = 15
$gpuUse = @{}
$gpuSaver = $false
if ($gpu -and $gpu.N -gt 0) {
  foreach ($p in $gpu.Acc.Keys) {
    if ($snap0.Tree -contains $p) { continue }
    $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
    if ($proc.Path -like '*.scr') { $gpuSaver = $true }
    $name = $proc.ProcessName ?? "pid$p"
    $gpuUse[$name] = ($gpuUse[$name] ?? 0) + $gpu.Acc[$p] / $gpu.N
  }
}
$gpuTop = ($gpuUse.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 3 | ForEach-Object { '{0} {1:N1}%' -f $_.Key, $_.Value }) -join ', '
$gpuMax = ($gpuUse.Values | Measure-Object -Maximum).Maximum
$gpuSum = [Math]::Round(($gpuUse.Values | Measure-Object -Sum).Sum, 1)
$gpuBad = $gpuMax -ge 10 -or $gpuSum -gt $GPU_OTHER_MAX -or $gpuSaver
$loadLine += "; other gpu ($(if ($gpu) { $gpu.N } else { 0 }) samples, sum $gpuSum%) $gpuTop" + $(if ($gpuBad) { ' DISTURBED(gpu)' } else { '' })
Save-State (Join-Path $Out "$Label.state-after.txt")
$json = node $t eval 'window.__it3dFrames.json()'
$after = node $t eval "(window.__it3dLateLinks?.list?.length ?? null)"
if ($Reset) { node $t eval $Reset | Out-Null }
$file = Join-Path $Out "$Label.json"
[IO.File]::WriteAllText($file, $json)
$links = node $t links 2>&1 | Out-String
[IO.File]::WriteAllText((Join-Path $Out "$Label.links.txt"), "before=$before after=$after`n$links")
[IO.File]::WriteAllText((Join-Path $Out "$Label.load.txt"), $loadLine)
"$Label saved ($((Get-Item $file).Length) bytes), late links before $before after $after, $loadLine"