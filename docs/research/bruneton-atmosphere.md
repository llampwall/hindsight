# The game's sky atmosphere: Bruneton 2008, and the CPU fill that drives it

2026-11-30. Why: Vacancy (and 19 of 37 Forge maps) draw no haze, and the sky is three.js's stock
`Sky` (Preetham, `rayleigh` 2, `ciel3d.ts`), deep blue where the game's is pale warm gray
(Jordan's reference shot of Vacancy's Hotel Kijani courtyard: sky about (178, 169, 170) on screen,
ours (87, 107, 138)). The game's haze on these maps is the composite's Bruneton term (onyx
depth-fog.md section 1: Forge fields 31 and 34-40 act on it by register). This term is now drawn
(`web/src/features/match-replay/scene3d/bruneton3d.ts`, `atmosphere3d.ts`) on Vacancy and every
other map that has it.

## 1. The precompute is Bruneton's 2008 reference, stage for stage (CONFIRMED)

Nine compute programs in the fog census (`%TEMP%\infinite-library-dxc\fogcensus`), named by their
resources exactly as in Bruneton and Neyret's 2008 "Precomputed Atmospheric Scattering" reference
code:

| program | reads | writes | reference stage |
|---|---|---|---|
| 8abab1c8 | | Transmittance | transmittance |
| 8e1a1f67 | Transmittance | DeltaE | irradiance1 |
| 32bdd926 | Transmittance | DeltaSR, DeltaSM | inscatter1 |
| 996fb698 | DeltaSR, DeltaSM | InScattering | copyInscatter1 |
| 1caf38f1 | Transmittance, DeltaE, DeltaSR, DeltaSM | DeltaJ | inscatterS |
| c2066cb3 | DeltaSR, DeltaSM | DeltaE | irradianceN |
| 304dc0fd | Transmittance, DeltaJ | DeltaSR | inscatterN |
| 250766d6 | Irradiance, DeltaE | Irradiance | copyIrradiance |
| a5b31319 | InScattering | InScattering | copyInscatterN |

Their constant buffer `cbSkyAtmosphericScatteringPrecomputeConstants` (144 bytes): Rg, Rt, RL, HR,
HM, averageGroundReflectance, irradianceOffset, layer, irradianceW/H, transmittanceW/H,
resolutionR/MU/MUS/NU, then float4 betaR, betaMSca, betaMEx, betaO (an ozone absorption term the
2008 code does not have).

## 2. The CPU fill (CONFIRMED, HaloInfinite.exe 0x140A7B1BC)

The function at 0x140A7B1BC builds that buffer on the stack at [rbp-0x59] and dispatches the
stages (the loop at 0x140A7B447 runs 32 layers). Every value, by instruction:

| field | value | source |
|---|---|---|
| Rg, Rt, RL | 6360, 6420, 6421 (km) | .rdata 0x143D13350 / 58 / 5C |
| HR | 8 + A[+0x20] | 0x140A7B289: [rax+0x20] + 0x143CD84E0 (8.0) |
| HM | 1.2 | 0x143CD9138 |
| averageGroundReflectance | 0.1 | 0x143CD839C |
| irradianceOffset, layer | 0, 0 | |
| irradianceW x H | 64 x 16 | immediates (0x40, 0x10) |
| transmittanceW x H | 256 x 64 | (0x100, 0x40) |
| resolution R, MU, MUS, NU | 32, 128, 32, 8 | (0x20, 0x80, 0x20, 8) |
| betaR | (5.8e-3, 1.35e-2, 3.31e-2) + A[+0x10..+0x18] | 0x140A7B2B9-2D8: each channel `addss` its default |
| betaMSca | (4e-3, 4e-3, 4e-3) | movaps 0x143D13620 |
| betaMEx | (4.44e-3, 4.44e-3, 4.44e-3) = betaMSca / 0.9 | movaps 0x143D13630 |
| betaO | (2.0556e-3, 4.9788e-3, 2.136e-4) x A[+0x28] | movaps 0x143D13610, `mulps` by [rax+0x28] broadcast |

Every default and every resolution is the 2008 reference's own (Rg 6360, Rt 6420, RL 6421, HR 8,
HM 1.2, betaR, betaMSca 4e-3, betaMEx = betaMSca / 0.9, reflectance 0.1, 256x64, 64x16, 32/128/32/8).
The ozone default is (3.426, 8.298, 0.356) x 0.06e-5 per m, a published ozone cross-section set,
in km.

`A` (rax) comes from the call at 0x140A7B220 (lookup in 0x144C81300 keyed by [rdx+0x17AE8]).
**INFERRED: A is the dwsg Dynamic Atmosphere block at +0x14C** (Library dwsg-sky-atmosphere.md):
A+0x20 lands on Atmosphere Density (+0x16C: 0, 0.1, 1, 5, 8 across maps, so HR 8 to 16 km),
A+0x28 on Ozone (+0x174: 0 or 0.6, a multiplier), A+0x10..0x18 on the unnamed float3 at
+0x15C..+0x164 between Sun Light Color and Sun Disk Size (the shader struct's
`wavelength_variance` is the one float3 of that struct with no other home). What would confirm
it: the values at +0x15C..+0x164 per map (small per-km additions to betaR if right), or the
lookup's table. "Aerosol" (+0x170, 10000 on 32 of 33 tags) is not read by this fill.

Library dump (2026-11-30, dwsg-sky-atmosphere.md last section): +0x15C..+0x164 is (0, 0, 0) on all
31 levels, so under the mapping every map draws the reference betaR. Vacancy (fo09_academy, dwsg
7b139ca2): Atmosphere Density 5 (HR 13 km), Ozone 0.6, Sun Disk Size 2.03, Rayleigh Scale 40, Mie
Scale 10.

## 3. The composite's Bruneton term (CONFIRMED, d538346b SSA 572-1168)

It is the reference `inscatter(x, v, s)` (final.glsl), in meters, op for op: the 4D table lookup
(`texture4D`: H² 7.668e11, H 875671, the 0.5 ± 0.5/128 mu offsets, uR = 1/64 + rho (1 - 1/32) / H,
the `atan(max(muS, -0.1975) tan(1.386)) / 1.1` muS map, nu over RES_NU 8), the transmittance UV
(sqrt((r - Rg) / 60000), atan((mu + 0.15) 12.26) / 1.5), the ray moved to the atmosphere's top when
outside, S = max(I(x) - T I(x0), 0), Bruneton's `getMie` with the default betaR ratios (0.4296,
0.1752), and the Mie horizon smoothstep(0, 0.02, muS). Registers (offset 16 N):

- Camera x = pvCameraPosition x 0.328084 (= 1 / 3.048) + (0, 0, 6366370.5): the camera sits
  6370.5 m above the ground sphere.
- View ray: z forced up, v' = normalize(v.x, v.y, max(|v.z|, 0.01)), so no ray meets the ground.
  nu uses the true v; the sun is `DWSSkySunDirection` (81.yzw), normalized.
- **Path d = dist (world units) x 0.328084 x `fog_depth_scale` (90.w, Forge 34)**: Vacancy's 1500
  stretches 100 u to 49 km of air, Recharge's default 120 to 3.9 km.
- Fades: f = sat(d / max(`fog_rayleigh_extinction_fade_distance` (90.y) x scale, 1));
  g = 0.2 sat((dist x 0.328 - 90.y) scale) / max(90.y scale, 1); T' = sat(T - g - `fog_extinction_offset`
  (90.x, Forge 31) f T). Mie: f_m = sat(d / max(90.z x scale, 10)).
- Rayleigh S_R,c = `fog_rayleigh_strength` (86.z) f · 3/(16π)(1 + nu²) · `rayleigh_mult_tint`_c
  `rayleigh_mult_tint_strength` (74) · (S_c + `rayleigh_add_tint_strength` `rayleigh_add_tint`_c (75)).
- Mie S_M,c = `fog_mie_strength` (86.w) f_m · phaseM(g = 0.8) · `mie_mult_tint`_c strength (76) ·
  (getMie_c · `mie_strength` (79.y, the sky's) + `mie_add_tint` strength (77)).
- Above the atmosphere's top (r > Rt): T = 1, S = 0.
- Fake inscattering: past `fake_inscattering_distance` D (93.z) (sky pixels use 2D), t = sat((dist - D)
  / D), k = t (1 - `inscattering_strenght` (92.x, Forge 38)): S_R += k (`fake_inscattering_color`
  (92.yzw, Forge 39/40) mean(S_R) `fake_inscattering_intensity` (93.y) - S_R), T += k
  (`fake_inscattering_extinction` (93.x) - T).
- S = S_R + S_M. An elevation falloff runs only when `bruneton_falloff_start_up + _start_down` < 2
  (91.x + 91.z): S x (1 - p), T toward 1 by p, p = sat((|dot(falloff_direction, w)| - start) / (end -
  start))^`bruneton_falloff_power` (93.w), plus a blue-noise dither of ±1/510.
- Then (depth-fog.md section 1): S' = `bruneton_fog_intensity` (86.x) S, T' = 1 + 86.x (T - 1);
  out = hdr x sat(T) + pvExposure x S.

## 4. Still to find

- **The CPU fill of `SkyAtmosphericFogConstants`** (cbPerView 1376-1516): which map value feeds
  `bruneton_fog_intensity`, `fog_rayleigh_strength`, `fog_mie_strength`, the fade distances, the
  fake inscattering intensity / extinction / distance, `bruneton_falloff_*` ends and power, and the
  sky struct's tints and `mie_strength`. The Forge panel names cover 31, 34, 37, 38, 39/40 (Library
  height-fog-table.md); Dynamic Atmosphere carries Rayleigh / Mie scales and tints. Not in
  0x140A60000-0x140AA0000 (no stores to those offsets there).
- The sky program that draws sky pixels from the same tables (`skyTransmittanceTextureIndexRender`,
  `skyInScatteringTextureRender`).
- The onyx export: the Dynamic Atmosphere block and the Forge fields 31-40 reach the mesh
  (`levelupForgeLighting.atmosphericFog` already carries 31-40); Dynamic Atmosphere does not.

The port itself is the 2008 reference, which is public; the game-specific parts are the fill above,
the ozone term in the precompute, and the composite/sky programs' use of the tables.
