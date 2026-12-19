# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
# A counterbalanced A/B of the raw frame record (docs/FRAME-RATE.md, decision rule): $Pairs pairs in
# ABBA order from the same seek, then $Repeats unchanged A/A pairs for the session's noise, each window
# through frames.ps1. Analyse the folder with frames-analyze.mjs. Run from the repo root.
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][double]$At,
  [string]$A = '',
  [string]$B = '',
  [string]$Reset = '',
  [int]$Pairs = 6,
  [int]$Repeats = 2,
  [double]$Seconds = 6,
  [string]$Follow = '',
  [string]$View = '',
  [switch]$NoGpuTimers
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$order = @()
for ($i = 0; $i -lt $Pairs; $i++) {
  if ($i % 2 -eq 0) { $order += , @("p$i", 'A'); $order += , @("p$i", 'B') } else { $order += , @("p$i", 'B'); $order += , @("p$i", 'A') }
}
for ($i = 0; $i -lt $Repeats; $i++) { $order += , @("aa$i", 'A'); $order += , @("aa$i", 'A2') }
$n = 0
foreach ($o in $order) {
  $pair = $o[0]; $side = $o[1]
  $js = if ($side -eq 'B') { $B } else { $A }
  $label = '{0:d2}-{1}-{2}' -f $n, $pair, $side
  $common = @{ Out = $Out; Label = $label; At = $At; Seconds = $Seconds; Variant = $js; Reset = $Reset; Follow = $Follow; View = $View }
  if ($NoGpuTimers) { $common.NoGpuTimers = $true }
  & "$here\frames.ps1" @common
  $n++
}
