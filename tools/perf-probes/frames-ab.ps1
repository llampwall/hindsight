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
  [switch]$AnyFollow
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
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
  & "$here\frames.ps1" @common
  $n++
}