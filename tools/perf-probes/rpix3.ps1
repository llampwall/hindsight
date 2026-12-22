# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# Scratch: three paused shots with retained off, three with it on (debug as given), alternating; every pair's PSNR.
param([double]$At = 33, [string]$Tag = 'd', [string]$OnDebug = 'window.__it3dRetainedDebug.subset = true; window.__it3dRetainedDebug.transparent = true')
$d = Join-Path ([IO.Path]::GetTempPath()) 'it3d-rpix'  # shots stay out of the repo
New-Item -ItemType Directory -Force $d | Out-Null
node tools/theater.mjs pause | Out-Null
node tools/theater.mjs seek $At | Out-Null
Start-Sleep 2
node tools/theater.mjs eval $OnDebug | Out-Null
$names = @()
foreach ($i in 1, 2, 3) {
  foreach ($on in 'false', 'true') {
    node tools/theater.mjs eval "window.__it3dPerfToggles.retained = $on" | Out-Null
    Start-Sleep 2
    $n = "$Tag-$(if ($on -eq 'true') { 'on' } else { 'off' })$i"
    node tools/theater.mjs shot "$d\$n.png" --ui | Out-Null
    $names += $n
  }
}
node tools/theater.mjs eval 'window.__it3dRetainedDebug.subset = true; window.__it3dRetainedDebug.transparent = true; window.__it3dPerfToggles.retained = false' | Out-Null
$rows = @()
for ($a = 0; $a -lt $names.Count; $a++) {
  for ($b = $a + 1; $b -lt $names.Count; $b++) {
    $r = (ffmpeg -hide_banner -i "$d\$($names[$a]).png" -i "$d\$($names[$b]).png" -lavfi psnr -f null - 2>&1 | Select-String 'average:') -replace '.*average:([0-9.inf]+).*', '$1'
    $kind = (($names[$a] -replace '.*-(on|off)\d', '$1'), ($names[$b] -replace '.*-(on|off)\d', '$1') | Sort-Object) -join '/'
    $rows += "$kind $($names[$a]) $($names[$b]) $r"
  }
}
$rows | Sort-Object
