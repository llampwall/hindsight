# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# tools/soak.ps1, the soak (from 2026-12-04, cache-master's soak5; Jordan: "it's absurd to me that we
# would run a soak with 12 loads that just doesnt measure frame rate while its going"): every open's load, freezes, memory, hangs AND frame rate. soak4's opens,
# memory readings and hang ride-through, with three play windows per open measured the audit's way
# (fable-fps audit.ps1): app tree at AboveNormal, first person following the window's top killer,
# 1x, 15 s of the page's own rAF timing starting 2 s after play, plus the perf record's GPU ms
# and script ms. Windows: the landing view (first play, where first-play freezes come), the busiest
# moment and the mid moment (PERFORMANCE.md's audit moments; Streets computed from its ledger the
# audit's way). A window whose film time stops is a suspected hang: the app's recovery is left to run.
# Usage (Jordan's app open on the dev port, granted by whoever holds it): pwsh -File tools\soak.ps1
#   -Order AQ,RC,ST,SOL,AQ,RC,ST,SOL,AQ,RC,ST,SOL -Threaded Auto > <record file>
# -Threaded records NVIDIA's Threaded optimization (a manual field: the driver keeps it in a binary
# database no tool here reads; Auto, global, since 2026-12-04). The soak rows in docs/PERFORMANCE.md
# come from the record.
# THE RULE (fable-release-help, cache-master and fable-fps, 2026-12-04, after two soaks whose frame
# rates were spoiled by our own work beside them: tsc and vitest under pkg93's first opens, four package
# builds under pkg95's): while a soak runs, nobody packages, builds, runs tests or decodes on this PC.
# Announce the soak to the other sessions before starting it. The soak checks itself: every play window
# records the CPU that processes outside the app's tree used ("other CPU", % of the whole machine, with the
# top three by name); above -OtherCpuMax the window is marked CONFOUNDED and the end line counts them, so a
# spoiled row marks itself. Claude sessions (the CLI, about 12% of the machine on 2026-12-04 with several
# sessions open) are a standing background the rule cannot stop: they are shown but not counted against
# the threshold. A go build at GOMAXPROCS 4 is 20% of this 20-thread PC; tsc about 5%.
param([string[]]$Order, [int]$RecoverMaxS = 420, [string]$Threaded = 'Auto (global, since 2026-12-04)', [int]$PausedGpuMax = 25, [double]$OtherCpuMax = 5)
$ids = @{
  SOL = 'de4e1bc4-4dd8-4e0d-ac06-65c90c32663f'; AQ = '139134df-8810-4216-8d5a-b6bea00a0d5e'
  RC = '9220185c-ec61-415f-beff-9723534bac32'; ST = 'ee234787-9401-4254-9c50-3f9c3528b25b'
}
# Audit moments (busiest, mid) in film seconds; $null: computed from the ledger as audit.ps1 does.
$moments = @{ AQ = @(25, 201); RC = @(85, 223); SOL = @(65, 333); ST = @(160, 191) }
$Order = @($Order | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$Srv = 'http://127.0.0.1:8177'  # not $S: PowerShell names are case-blind, $s is the page state
$log = 'P:\software\infinite-theater-3d\data\logs\server.log'
Set-Location (Join-Path $PSScriptRoot '..')
function th { param([Parameter(ValueFromRemainingArguments)]$a) node tools/theater.mjs @a 2>&1 }
# The app's process tree (the exe and every descendant: its WebView2 processes).
function AppTree {
  $root = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*dist\hindsight.exe' -or $_.ExecutablePath -like '*dist\installation-08.exe' }
  if (-not $root) { return @() }
  $all = @(); $q = @($root.ProcessId)
  while ($q.Count -gt 0) { $p = $q[0]; $all += $p; $q = @($q | Select-Object -Skip 1) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" | ForEach-Object ProcessId) }
  return $all
}
function prio($cls) {
  foreach ($id in AppTree) { try { (Get-Process -Id $id).PriorityClass = $cls } catch {} }
}
# CPU time of every process now (id: name, ms); a process started after it counts its whole life.
function CpuSnap {
  $h = @{}
  foreach ($q in Get-Process) { if ($q.Id -ne 0) { try { $h[$q.Id] = @($q.ProcessName, $q.TotalProcessorTime.TotalMilliseconds) } catch {} } }
  return @{ t = Get-Date; p = $h }
}
# The CPU processes outside the app's tree used between two snapshots, as % of the whole machine,
# with the top three by name (the soak's own shell and its theater.mjs calls count: they are small).
function OtherCpu($a, $b) {
  $tree = @(AppTree)
  $wall = ($b.t - $a.t).TotalMilliseconds * [Environment]::ProcessorCount
  $by = @{}
  foreach ($id in $b.p.Keys) {
    if ($tree -contains $id) { continue }
    $d = $b.p[$id][1] - $(if ($a.p.ContainsKey($id)) { $a.p[$id][1] } else { 0 })
    if ($d -gt 0) { $by[$b.p[$id][0]] = $(if ($by.ContainsKey($b.p[$id][0])) { $by[$b.p[$id][0]] } else { 0 }) + $d }
  }
  $sum = ($by.GetEnumerator() | Where-Object { $_.Key -ne 'claude' } | Measure-Object Value -Sum).Sum
  $claude = $(if ($by.ContainsKey('claude')) { $by['claude'] } else { 0 })
  $top = ($by.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 3 | ForEach-Object { '{0} {1:N1}%' -f $_.Key, (100 * $_.Value / $wall) }) -join ', '
  return @{ pct = 100 * $sum / $wall; claude = 100 * $claude / $wall; top = $top }
}
$script:confounded = 0
function AppMemory {
  $app = Get-CimInstance Win32_Process -Filter "Name like 'hindsight%' or Name like 'installation-08%'" | Select-Object -First 1
  if (-not $app) { return 'app not running' }
  $wv = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -match 'infinite-theater-3d' }
  $ws = ($app.WorkingSetSize + ($wv | Measure-Object WorkingSetSize -Sum).Sum) / 1GB
  $priv = ($app.PrivatePageCount + ($wv | Measure-Object PrivatePageCount -Sum).Sum) / 1GB
  $gpu = (& nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits 2>$null | Select-Object -First 1)
  # Private memory by WebView process type (renderer: the page and its JS heap; gpu-process: ANGLE, the
  # driver and its caches; browser and utility), so a climb across reopens names the process that holds it.
  $split = ($wv | Group-Object { if ($_.CommandLine -match '--type=([\w-]+)') { $Matches[1] } else { 'browser' } } | Sort-Object Name | ForEach-Object { '{0} {1:N2}' -f $_.Name, (($_.Group | Measure-Object PrivatePageCount -Sum).Sum / 1GB) }) -join ', '
  'app pid {0} | working set {1:N2} GB, private {2:N2} GB ({3} webview procs: {5}) | GPU used {4} MiB' -f $app.ProcessId, $ws, $priv, @($wv).Count, $gpu, $split
}
# The page state as JSON (not `theater.mjs state`, whose text can end with a LATE LINKS line).
function State { try { (th eval "JSON.stringify(window.__it3dState ?? null)" | Out-String).Trim() | ConvertFrom-Json } catch { $null } }
function FilmS {
  $s = (th eval "window.__it3dPlayer ? window.__it3dPlayer.now().seconds : -1" | Out-String).Trim()
  $v = 0.0
  if ([double]::TryParse($s, [ref]$v)) { $v } else { -1 }
}
$collect = '(() => { const w = window; w.__soakF = []; let last = performance.now(); const t0 = last; const tick = (t) => { w.__soakF.push(t - last); last = t; if (t - t0 < 15000) requestAnimationFrame(tick) }; requestAnimationFrame(tick); return true })()'
$summ = '(() => { const d = (window.__soakF ?? []).slice(1); const s = d.slice().sort((a, b) => a - b); const q = (p) => s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : "-"; const sum = d.reduce((a, b) => a + b, 0); const P = window.__it3dPerf; const perf = P ? `gpu ${P.gpuMs ?? "-"} ms, js ${P.scriptMs?.toFixed?.(1) ?? "-"} ms` : "no perf record"; return `${(d.length / (sum / 1000)).toFixed(1)} fps; p50 ${q(0.5)} p90 ${q(0.9)} p95 ${q(0.95)} p99 ${q(0.99)} worst ${q(1)} ms; >33.4 ms ${d.filter((x) => x > 33.4).length}, >=60 ms ${d.filter((x) => x >= 60).length}, >=100 ms ${d.filter((x) => x >= 100).length} of ${d.length} | ${perf}` })()'
$script:hangs = 0
# A suspected hang: pause the film if the page answers, then wait for the app's recovery. Prints with
# Write-Host (a function's plain output would become its return value) and answers $true/$false.
# Polls every 5 s (theater.mjs used to wake the resting view on every evaluate; since fable-fps's
# 4a973a43 it wakes only on writes and changes, but a slow poll keeps the paused reading honest).
function WaitRecovery([string]$id, [string]$why) {
  $script:hangs++
  $h0 = Get-Date
  Write-Host ("  HANG #{0} suspected at {1}: {2}" -f $script:hangs, $h0.ToString('HH:mm:ss'), $why)
  th pause | Out-Null
  $seen = ''
  while (((Get-Date) - $h0).TotalSeconds -lt $RecoverMaxS) {
    Start-Sleep 5
    $s = State
    $now = if ($s) { "route=$($s.route) match=$($s.matchId) stage=$($s.match.stage) setup=$($s.setup)" } else { 'no page answer' }
    if ($now -ne $seen) { Write-Host ("    {0:N0} s: {1}" -f ((Get-Date) - $h0).TotalSeconds, $now); $seen = $now }
    if ($s -and $s.matchId -eq $id -and $s.match.stage -eq 'ready') {
      prio 'AboveNormal'
      th eval 'window.__it3dPerfOn = true' | Out-Null
      Write-Host ("  RECOVERED: ready again {0:N0} s after the stop was seen" -f ((Get-Date) - $h0).TotalSeconds)
      Get-Content $log -Tail 400 | Select-String 'app window:|gpu' | Where-Object { $_.Line -match 'time=(\S+)' -and [datetimeoffset]$Matches[1] -ge [datetimeoffset]$h0.AddSeconds(-120) } | ForEach-Object { Write-Host ("    log: " + $_.Line.Substring(0, [Math]::Min(220, $_.Line.Length))) }
      return $true
    }
  }
  Write-Host ("  NOT RECOVERED within {0} s" -f $RecoverMaxS)
  return $false
}
# GPU load with nothing touching the page: waits 8 s after the last tool call (the view's 5 s
# settle), then 6 nvidia-smi samples 0.7 s apart.
function GpuIdle([string]$label) {
  Start-Sleep 8
  $v = 1..6 | ForEach-Object { $l = (& nvidia-smi --query-gpu=utilization.gpu,power.draw --format=csv,noheader,nounits 2>$null); Start-Sleep -Milliseconds 700; $l }
  $u = @($v | ForEach-Object { [double](($_ -split ',')[0]) }); $w = @($v | ForEach-Object { [double](($_ -split ',')[1]) })
  $avg = ($u | Measure-Object -Average).Average
  "  GPU {0}: {1:N0}% avg ({2:N0}% max), {3:N0} W avg" -f $label, $avg, ($u | Measure-Object -Maximum).Maximum, ($w | Measure-Object -Average).Average
  # A still view must rest (idleDraw.ts): resting reads 7-13 % on this PC (the desktop's own use).
  # Above $PausedGpuMax it is drawing: say what moved it last (window.__it3dIdle, a read that does not
  # wake the view) and fail the soak.
  if ($avg -gt $PausedGpuMax) {
    $script:awakeFails++
    $idle = (th eval "JSON.stringify(window.__it3dIdle ? window.__it3dIdle() : null)" | Out-String).Trim()
    Start-Sleep 1
    $idle2 = (th eval "JSON.stringify(window.__it3dIdle ? window.__it3dIdle() : null)" | Out-String).Trim()
    "  FAIL: the still view is drawing ({0:N0}% > {1}%); idle state {2}; a second later {3}" -f $avg, $PausedGpuMax, $idle, $idle2
  }
}
# Busiest 15 s (kills, blasts, breaks; 5 s steps) and the middle, as audit.ps1 picks them.
function LedgerMoments($id) {
  $L = Invoke-RestMethod "$Srv/api/matches/$id/ledger" -TimeoutSec 20
  $ev = @($L.events | Where-Object { $_.kind -in 'kill', 'detonation', 'shieldBreak' })
  $dur = ($L.events | Measure-Object ms -Maximum).Maximum
  $best = 0; $bestN = -1
  for ($w0 = 0; $w0 -lt $dur; $w0 += 5000) { $n = @($ev | Where-Object { $_.ms -ge $w0 -and $_.ms -lt $w0 + 15000 }).Count; if ($n -gt $bestN) { $bestN = $n; $best = $w0 } }
  return @{ L = $L; busy = [int]($best / 1000); mid = [int][math]::Round($dur / 2000) }
}
function TopKiller($L, $at) {
  $win = @($L.events | Where-Object { $_.kind -eq 'kill' -and $_.ms -ge $at * 1000 - 5000 -and $_.ms -lt $at * 1000 + 15000 })
  $a = ($win | Where-Object { $_.actor.xuid } | Group-Object { $_.actor.xuid } | Sort-Object Count -Descending | Select-Object -First 1).Name
  if (-not $a) { $a = ($L.events | Where-Object { $_.actor.xuid } | Select-Object -First 1).actor.xuid }
  return $a
}
"start {0} | {1} | Threaded optimization: {2} | driver {3}" -f (Get-Date -Format 'HH:mm:ss'), (AppMemory), $Threaded, ((& nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>$null) | Select-Object -First 1)
$plan = @{}
foreach ($k in ($Order | Select-Object -Unique)) {
  $m = LedgerMoments $ids[$k]
  $bm = if ($moments[$k]) { $moments[$k] } else { @($m.busy, $m.mid) }
  $plan[$k] = @{ L = $m.L; busy = $bm[0]; mid = $bm[1] }
  "plan {0}: busiest {1} s, mid {2} s (ledger's own pick: busiest {3} s, mid {4} s)" -f $k, $bm[0], $bm[1], $m.busy, $m.mid
}
$n = 0
$seenMaps = @{}
$script:redoFails = 0
$script:awakeFails = 0
foreach ($k in $Order) {
  $n++
  $id = $ids[$k]
  $t0 = [datetimeoffset](Get-Date)
  $r = node tools/open-match.mjs $id 2>&1 | Select-Object -Last 1
  "{0} #{1} {2} open | {3}" -f (Get-Date -Format 'HH:mm:ss'), $n, $k, $r
  if ($r -notmatch '^READY') {
    if (-not (WaitRecovery $id "open ended: $r" | Select-Object -Last 1)) { "STOP: no recovery"; break }
  }
  prio 'AboveNormal'
  th eval 'window.__it3dPerfOn = true' | Out-Null
  th speed 1 | Out-Null
  $p = $plan[$k]
  foreach ($w in @(@{ name = 'landing'; at = $null }, @{ name = 'busiest'; at = $p.busy }, @{ name = 'mid'; at = $p.mid })) {
    if ($null -ne $w.at) {
      th follow (TopKiller $p.L $w.at) | Out-Null
      th view 1st | Out-Null
      th seek $w.at | Out-Null
    }
    th play | Out-Null
    $f0 = FilmS
    Start-Sleep 2
    $c0 = CpuSnap
    th eval $collect | Out-Null
    Start-Sleep 16
    $raf = (th eval $summ | Out-String).Trim()
    $oc = OtherCpu $c0 (CpuSnap)
    $mark = if ($oc.pct -gt $OtherCpuMax) { $script:confounded++; ' CONFOUNDED' } else { '' }
    $raf = '{0} | other CPU {1:N1}%{2} besides claude {3:N1}% ({4})' -f $raf, $oc.pct, $mark, $oc.claude, $oc.top
    $f1 = FilmS
    "  {0,-8} {1}: {2}" -f $w.name, $(if ($null -ne $w.at) { "at $($w.at) s" } else { 'from ready' }), $raf
    $s = State
    if (-not $s -or $s.matchId -ne $id -or $s.match.stage -ne 'ready' -or $f1 -lt 0 -or ($f1 - $f0) -lt 6) {
      $why = "film {0:N1} -> {1:N1} s over 18 s; page {2}" -f $f0, $f1, $(if ($s) { "$($s.route) $($s.match.stage)" } else { 'no answer' })
      if (-not (WaitRecovery $id $why | Select-Object -Last 1)) { "STOP: no recovery"; prio 'Normal'; return }
    }
  }
  th pause | Select-Object -Last 1 | ForEach-Object { "  $_" }
  GpuIdle 'paused mid-film'
  $end = [int](($p.L.events | Measure-Object ms -Maximum).Maximum / 1000)
  th seek ($end - 3) | Out-Null
  th play | Out-Null
  Start-Sleep 6
  GpuIdle "ended (film end about $end s)"
  $fz = @(curl.exe -s "$Srv/api/freezes?limit=40" | ConvertFrom-Json) | Where-Object { [datetimeoffset]$_.started -ge $t0 }
  "  freezes since open: {0}{1}" -f @($fz).Count, $(if ($fz) { ' (' + ((@($fz) | ForEach-Object { '{0:N1} s at {1:N0}' -f ($_.ms / 1000), $_.filmS }) -join ', ') + ')' } else { '' })
  $lr = @(curl.exe -s "$Srv/api/load-reports?limit=3" | ConvertFrom-Json) | Where-Object { [datetimeoffset]$_.started -ge $t0.AddSeconds(-5) } | Select-Object -Last 1
  "  load report: {0}" -f $(if ($lr) { "$($lr.id) $($lr.outcome) $([math]::Round($lr.totalS, 1)) s" } else { 'none yet' })
  # Work redone (serve_redone.go): a repeat open of a map this soak already opened, on the same
  # build, must redo nothing. Builds older than the list carry no `redone` field.
  if ($lr -and $null -ne $lr.redone) {
    $repeat = $seenMaps.ContainsKey($k)
    $full = if ($lr.redone -gt 0) { curl.exe -s "$Srv/api/load-reports/$($lr.id)" | ConvertFrom-Json } else { $null }
    "  work redone: {0}{1}" -f $lr.redone, $(if ($full) { ' (' + ((@($full.workRedone) | ForEach-Object { "$($_.what) $($_.key): $($_.reason)" }) -join '; ') + ')' } else { '' })
    if ($repeat -and $lr.redone -gt 0) { $script:redoFails++; "  FAIL: work redone on a repeat open of $k" }
  }
  $seenMaps[$k] = $true
  "  {0}" -f (AppMemory)
}
prio 'Normal'
"end {0} | {1} | hangs {2} | repeat opens that redid work {3} | still views drawing {4} | play windows confounded by other CPU {5} of {6}" -f (Get-Date -Format 'HH:mm:ss'), (AppMemory), $script:hangs, $script:redoFails, $script:awakeFails, $script:confounded, (3 * $n)
if ($script:redoFails -gt 0) { exit 6 }
if ($script:awakeFails -gt 0) { exit 7 }
