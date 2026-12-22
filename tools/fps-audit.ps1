# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# fps-audit.ps1: the frame-rate audit behind docs/PERFORMANCE.md (fable-fps). Usage, with Jordan's
# app open on CDP 9333: pwsh -NoProfile -File tools\fps-audit.ps1 -Ids <matchId>[,<matchId>...]
# Moments: the busiest 15 s window (most kill + detonation + shieldBreak events, 5 s steps) and the
# middle of the match. The audit matches (full ids, they must be in the store):
#   Aquarius 139134df-8810-4216-8d5a-b6bea00a0d5e, Recharge 9220185c-ec61-415f-beff-9723534bac32, Solitude
#   de4e1bc4-4dd8-4e0d-ac06-65c90c32663f, Streets ee234787-9401-4254-9c50-3f9c3528b25b
# Raises the app's processes to AboveNormal for the
# reads and back to Normal at the end.# Frame-rate audit: one real ranked match per map. Open, warm (warmpass + 3x play-through), then
# two 1x first-person readings (busiest fight, mid-match): 15 s clean rAF timing, then a 10 s trace.
param([string]$Ids)
$ErrorActionPreference = 'Continue'
$T = Join-Path $PSScriptRoot 'theater.mjs'
$OM = Join-Path $PSScriptRoot 'open-match.mjs'
$S = 'http://127.0.0.1:8177'
Set-Location (Split-Path $PSScriptRoot)
function th { param([Parameter(ValueFromRemainingArguments)]$a) node $T @a 2>&1 }
function prio($cls) {
  $root = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*dist\hindsight.exe' -or $_.ExecutablePath -like '*dist\installation-08.exe' }
  $all = @(); $q = @($root.ProcessId)
  while ($q.Count -gt 0) { $p = $q[0]; $all += $p; $q = @($q | Select-Object -Skip 1) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" | ForEach-Object ProcessId) }
  foreach ($id in $all) { try { (Get-Process -Id $id).PriorityClass = $cls } catch {} }
}
$collect = '(() => { const w = window; w.__auditF = []; let last = performance.now(); const t0 = last; const tick = (t) => { w.__auditF.push(t - last); last = t; if (t - t0 < 15000) requestAnimationFrame(tick) }; requestAnimationFrame(tick); return true })()'
$summ = '(() => { const d = (window.__auditF ?? []).slice(1); const s = d.slice().sort((a, b) => a - b); const q = (p) => s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : "-"; const sum = d.reduce((a, b) => a + b, 0); return `${(d.length / (sum / 1000)).toFixed(1)} fps avg; frame ms p50 ${q(0.5)} p90 ${q(0.9)} p99 ${q(0.99)} max ${q(1)}; frames over 33 ms ${d.filter((x) => x > 33.4).length}, over 100 ms ${d.filter((x) => x > 100).length} of ${d.length}` })()'
foreach ($m in ($Ids -split ',')) {
  $t0 = Get-Date
  "==================== $m  $(Get-Date -Format 'h:mm:ss tt')"
  $o = node $OM $m --quality saved --port 9333 2>&1 | Select-Object -Last 3
  "OPEN exit=$LASTEXITCODE $([int]((Get-Date) - $t0).TotalSeconds)s :: $($o -join ' | ')"
  if ($LASTEXITCODE -eq 10) { continue } # the heavy-job lock is held: nothing was opened, and nothing is reloaded
  if ($LASTEXITCODE -ne 0) {
    # A failed open: one fresh page reload, then one retry (the session's map cache failed at 1:20 PM).
    th reload-with 'void 0' | Select-Object -Last 1
    $o = node $OM $m --quality saved --port 9333 2>&1 | Select-Object -Last 3
    "RETRY exit=$LASTEXITCODE :: $($o -join ' | ')"
    if ($LASTEXITCODE -ne 0) { continue }
  }
  prio 'AboveNormal'
  th eval 'window.__it3dPerfOn = true' | Out-Null
  $tw = Get-Date
  for ($try = 1; $try -le 4; $try++) {
    for ($k = 0; $k -lt 36; $k++) { $st = th state; if (-not ($st -match 'FAIL')) { break }; Start-Sleep 5 }
    "WARM try $try (page answered after $([int]((Get-Date) - $tw).TotalSeconds)s)"
    $w = th warmpass --play 3
    $w | Select-Object -Last 30
    if (-not ($w -match 'did not answer')) { break }
  }
  "WARM took $([int]((Get-Date) - $tw).TotalSeconds)s"
  for ($k = 0; $k -lt 36; $k++) { $st = th state; if (-not ($st -match 'FAIL')) { break }; Start-Sleep 5 }
  $L = Invoke-RestMethod "$S/api/matches/$m/ledger" -TimeoutSec 20 -ErrorAction Stop
  $ev = @($L.events | Where-Object { $_.kind -in 'kill', 'detonation', 'shieldBreak' })
  $best = 0; $bestN = -1
  # (not $s: PowerShell names are case-blind, $s overwrote the server URL $S after the first match)
  for ($w0 = 0; $w0 -lt ($L.events | Measure-Object ms -Maximum).Maximum; $w0 += 5000) { $n = @($ev | Where-Object { $_.ms -ge $w0 -and $_.ms -lt $w0 + 15000 }).Count; if ($n -gt $bestN) { $bestN = $n; $best = $w0 } }
  $dur = ($L.events | Measure-Object ms -Maximum).Maximum
  $samples = @(@{ name = "busiest fight ($bestN kills/blasts/breaks in 15 s)"; at = $best / 1000 }, @{ name = 'mid-match'; at = [math]::Round($dur / 2000) })
  foreach ($smp in $samples) {
    $win = @($L.events | Where-Object { $_.kind -eq 'kill' -and $_.ms -ge $smp.at * 1000 - 5000 -and $_.ms -lt $smp.at * 1000 + 15000 })
    $actor = ($win | Where-Object { $_.actor.xuid } | Group-Object { $_.actor.xuid } | Sort-Object Count -Descending | Select-Object -First 1).Name
    if (-not $actor) { $actor = ($L.events | Where-Object { $_.actor.xuid } | Select-Object -First 1).actor.xuid }
    "--- SAMPLE $($smp.name) at $($smp.at) s, following $actor"
    th follow $actor | Select-Object -Last 1
    th view 1st | Select-Object -Last 1
    th seek $smp.at | Select-Object -Last 1
    th speed 1 | Out-Null
    th play | Select-Object -Last 1
    Start-Sleep 2
    th eval $collect | Out-Null
    Start-Sleep 16
    "RAF " + (th eval $summ)
    "PERF " + (th eval 'JSON.stringify(window.__it3dPerf ?? null)')
    "TRACE"; th trace 10 | Select-Object -First 70
    th pause | Select-Object -Last 1
  }
  "CONSOLE errors/warnings (deduped):"; th console | Select-String -Pattern 'error|lost|fail' -SimpleMatch:$false | Select-Object -Last 8
  "DONE $m in $([int]((Get-Date) - $t0).TotalSeconds)s"
}
prio 'Normal'
"ALL DONE $(Get-Date -Format 'h:mm:ss tt')"
