# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# Scratch: retained A/B at one moment, alternating, each window from the same seek.
param([double]$At = 30, [int]$Pairs = 3)
$s = $PSScriptRoot  # run from the repo root: pwsh tools/perf-probes/rab.ps1
$win = Get-Content "$s\rabwin.js" -Raw
$order = @()
for ($i = 0; $i -lt $Pairs; $i++) { $order += 'false'; $order += 'true' }
$order += 'false'
foreach ($on in $order) {
  node tools/theater.mjs eval "window.__it3dPerfToggles.retained = $on" | Out-Null
  node tools/theater.mjs seek $At | Out-Null
  node tools/theater.mjs play | Out-Null
  node tools/theater.mjs eval $win | Out-Null
  Start-Sleep -Milliseconds 5600
  node tools/theater.mjs eval "window.__fw"
  node tools/theater.mjs pause | Out-Null
}
node tools/theater.mjs eval "window.__it3dPerfToggles.retained = false" | Out-Null
node tools/theater.mjs eval "(()=>{const f=window.__it3dRetained;return f?'patched '+f.patched+' | '+Object.entries(f.fallback).sort((a,b)=>b[1]-a[1]).slice(0,12).map(([k,v])=>k+' '+v).join(', ')+' | drawn '+f.drawn+'':'none'})()"


