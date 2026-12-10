// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'
import { sharedResource } from './sharedResources3d'
import { LEVEL_FOG_AIR, levelFogUniforms, marchedFogDensityScale, type LevelFog } from './lighting'
import type { PlacedLight } from './placedLights'
import { coneCosines } from './clusteredLights'
import { LAMP_FAR_GLSL, LAMP_FRUSTUM_GLSL } from './clusteredLightShader'
import { LAMP_SHADOW_BIAS } from './lampShadows3d'
import { BAKED_ROWS } from './bakedLightShader'
import { DEPTH_FOG_UNIFORMS } from './depthFog3d'
import { MAX_REGIONS, PROBE_INNER, PROBE_TILE } from './bakedLight'

export function marchBounds(near: number, far: number, surface: number): [number, number] {
  const start = Math.max(0, near)
  return [start, Math.max(start, Math.min(far, surface))]
}
export function transmittance(density: number, path: number): number { return Math.exp(-density * Math.max(0, path)) }
/** A lamp's static shadow tile in the lamp atlas for the fog (BakedLight.shadowTileOf): its first texel, side, near and far. */
export interface FogLampTile { offset: number; side: number; near: number; far: number }
/**
 * packFogLights: the eight lamps the fog scatters most (fog intensity x energy), as the game's light
 * record gives them to the fog injection (262d576b L4401-4430; Library forge-light-bag.md section 2,
 * aaf54e36): position and range, color x energy x Fog Intensity (the record's fogIntensity, raw;
 * its diffuseScalar INFERRED 1), the beam axis and the far window's start, the spot's cosines (-2:
 * not a spot) and the near window, the light's own up (w as the lamp record's: 1 up set, + 2 Forge),
 * and its static shadow tile when it has one (`tileOf`).
 */
export function packFogLights(lights: readonly PlacedLight[], tileOf: (l: PlacedLight) => FogLampTile | undefined = () => undefined): { positions: THREE.Vector4[]; colors: THREE.Vector4[]; directions: THREE.Vector4[]; shapes: THREE.Vector4[]; ups: THREE.Vector4[]; tiles: THREE.Vector4[] } {
  const selected = lights.filter((l) => l.fogIntensity > 0).sort((a, b) => b.fogIntensity * b.energy - a.fogIntensity * a.energy).slice(0, 8)
  const each = (f: (l: PlacedLight) => THREE.Vector4) => Array.from({ length: 8 }, (_, i) => (selected[i] ? f(selected[i]) : new THREE.Vector4(0, 0, 0, 0)))
  return {
    positions: each((l) => new THREE.Vector4(l.position.x, l.position.y, l.position.z, l.range)),
    colors: each((l) => new THREE.Vector4(l.color.r, l.color.g, l.color.b, l.energy * l.fogIntensity)),
    directions: each((l) => new THREE.Vector4(l.direction.x, l.direction.y, l.direction.z, l.farStart ?? 0)),
    shapes: each((l) => {
      const [cosOuter, cosInner] = coneCosines(l.cone)
      return new THREE.Vector4(l.kind === 'spot' ? cosOuter : -2, cosInner, ...(l.near ?? [0, 0]))
    }),
    ups: each((l) => new THREE.Vector4(l.up?.x ?? 0, l.up?.y ?? 0, l.up?.z ?? 0, (l.up ? 1 : 0) + (l.forge ? 2 : 0))),
    tiles: each((l) => {
      const t = l.kind === 'spot' ? tileOf(l) : undefined
      return t ? new THREE.Vector4(t.offset, t.side, t.near, t.far) : new THREE.Vector4(0, 0, 0, 0)
    }),
  }
}const vertex = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }'
const depthFragment = `
uniform sampler2D tDepth; uniform mat4 invProjection; varying vec2 vUv;
void main() { float d=texture2D(tDepth,vUv).x; vec4 p=invProjection*vec4(vUv*2.0-1.0,d*2.0-1.0,1.0); gl_FragColor=vec4(length(p.xyz/p.w),0.0,0.0,1.0); }
`
// The lamps take the game's light record terms (packFogLights, LAMP_FAR_GLSL), in game units.
//
// The natural term is marched as the game marches it (Library forward-sun-probe.md, Haze: 262d576b
// injection, 7c94a8b3 integration): at every slice the air probes at that point (the map's probe
// field, LEVEL_FOG_AIR, x the haze's air scale) plus the sun through its shadow, both gated by the
// natural ramp (zero where it is <= 0) and tinted by lerp(color0, color1, ramp), accumulated with
// the slice's extinction. The surfaces keep only their extinction meanwhile (levelFogMarched).
const marchFragment = `
#include <packing>
#define BAKED_REGIONS ${MAX_REGIONS}
#define BAKED_ROWS ${BAKED_ROWS}
uniform sampler2D tDistance; uniform sampler2D tShadow;
uniform mat4 invProjection; uniform mat4 cameraWorld; uniform mat4 shadowMatrix;
uniform vec4 positions[8]; uniform vec4 colors[8]; uniform vec4 directions[8]; uniform vec4 shapes[8]; uniform vec4 ups[8]; uniform vec4 tiles[8]; uniform vec3 sunColor; uniform vec3 fogTint;
uniform vec4 localRamp; uniform vec4 naturalRamp; uniform vec2 nearFade;
uniform float shadowOn; uniform float shadowBias; uniform float density; uniform float nearFog; uniform float farFog; uniform float lightIntensity; uniform float sunIntensity;
uniform sampler2D uBakedIrr; uniform int uBakedCount; uniform vec4 uBaked[BAKED_REGIONS * BAKED_ROWS];
uniform float levelFogMeans; uniform float levelFogEnabled; uniform vec3 levelFogProbeTint; uniform float levelFogProbeScale;
uniform vec3 levelFogSkyColor; uniform vec3 levelFogSkyAir; uniform float levelFogSkyOn; uniform vec3 levelFogColorA; uniform vec3 levelFogColorB; uniform float levelFogAmbient;
uniform float uBakedColumns; uniform float depthFogCut;
uniform sampler2D terrainHeights; uniform vec4 terrainFrame; uniform vec2 terrainSize; uniform vec4 terrainFog; uniform float terrainOn;
varying vec2 vUv;
${LEVEL_FOG_AIR}
${LAMP_FAR_GLSL}
${LAMP_FRUSTUM_GLSL}
// A lamp's static shadow in the fog (lampShadows3d's tile in the lamp atlas, uBakedIrr): one
// bilinear compare at the lamp frustum's uv, window depth minus the tag's bias. The game's fog
// injection reads the spot's shadow entry (262d576b, Library forge-light-bag.md section 2); its
// filter there is not traced (INFERRED one tap), nor whether the camera-distance fade applies.
float fogLampShadow(vec4 tile, vec2 uv, float z) {
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 1.0;
  float d = tile.w / (tile.w - tile.z) * (1.0 - tile.z / z) - (${LAMP_SHADOW_BIAS.toFixed(6)});
  if (d < 0.0 || d > 1.0) return 1.0;
  int base = int(tile.x + 0.5), side = int(tile.y + 0.5), width = textureSize(uBakedIrr, 0).x;
  vec2 p = uv * float(side) - 0.5;
  vec2 f = clamp(p - floor(p), vec2(0.0), vec2(1.0));
  ivec2 p0 = clamp(ivec2(floor(p)), ivec2(0), ivec2(side - 1));
  ivec2 p1 = min(p0 + ivec2(1), ivec2(side - 1));
  int o00 = base + p0.y * side + p0.x, o10 = base + p0.y * side + p1.x, o01 = base + p1.y * side + p0.x, o11 = base + p1.y * side + p1.x;
  float s00 = step(d, texelFetch(uBakedIrr, ivec2(o00 % width, o00 / width), 0).r);
  float s10 = step(d, texelFetch(uBakedIrr, ivec2(o10 % width, o10 / width), 0).r);
  float s01 = step(d, texelFetch(uBakedIrr, ivec2(o01 % width, o01 / width), 0).r);
  float s11 = step(d, texelFetch(uBakedIrr, ivec2(o11 % width, o11 / width), 0).r);
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}
// The fog injection's terrain factor at a point (262d576b_compute.txt:673-811; lighting.ts
// terrainFogAt is the same function): 1 without a terrain grid (the density uniform then carries
// the level's constant factor). terrainFrame = (origin x, origin y, 1 / step x, 1 / step y) in Halo
// axes, terrainSize = the grid's samples, terrainFog = (low, high, maxH, exponent).
float terrainFactor(vec3 pThree) {
  if (terrainOn < 0.5) return 1.0;
  vec3 p = vec3(pThree.x, -pThree.z, pThree.y);
  vec2 g = (p.xy - terrainFrame.xy) * terrainFrame.zw;
  if (any(lessThan(g, vec2(0.0))) || any(greaterThan(g, terrainSize - 1.0))) return terrainFog.y;
  vec2 i0 = min(floor(g), terrainSize - 2.0); vec2 f = g - i0; ivec2 i = ivec2(i0);
  float a = mix(texelFetch(terrainHeights, i, 0).r, texelFetch(terrainHeights, i + ivec2(1, 0), 0).r, f.x);
  float b = mix(texelFetch(terrainHeights, i + ivec2(0, 1), 0).r, texelFetch(terrainHeights, i + ivec2(1, 1), 0).r, f.x);
  float th = mix(a, b, f.y);
  if (!(th > 0.0)) return terrainFog.y;
  float d = p.z - th;
  if (d <= 0.0) return 1.0;
  return terrainFog.y + (terrainFog.x - terrainFog.y) * pow(max(0.0, terrainFog.z - d) / terrainFog.z, terrainFog.w);
}
// The game's fog injection reads each air probe's octahedral tile along the view ray V
// (262d576b_compute.txt:1058-1066, 1533-1561; Library forward-sun-probe.md), the encoding the
// surfaces use (bakedLightShader bakedOct: Halo axes, center +Z, columns +X, rows +Y).
// INFERRED: plain trilinear corner weights; the game's flattened weights and per-corner
// visibility moments (Library ddgi-visibility.md) are not drawn.
vec2 hazeOct(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 p = n.xy;
  if (n.z < 0.0) p = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return p;
}
vec3 hazeProbe(float k, vec2 oct) {
  vec2 tile = vec2(mod(k, uBakedColumns), floor(k / uBakedColumns));
  vec2 px = tile * ${PROBE_TILE}.0 + 1.0 + (oct * 0.5 + 0.5) * ${PROBE_INNER}.0;
  vec2 texel = px - 0.5;
  ivec2 p = ivec2(floor(texel));
  vec2 f = fract(texel);
  vec3 a = mix(texelFetch(uBakedIrr, p, 0).rgb, texelFetch(uBakedIrr, p + ivec2(1, 0), 0).rgb, f.x);
  vec3 b = mix(texelFetch(uBakedIrr, p + ivec2(0, 1), 0).rgb, texelFetch(uBakedIrr, p + ivec2(1, 1), 0).rgb, f.x);
  return mix(a, b, f.y);
}
// Region r's air probe light at point p along oct; w = the game's region edge weight (Library
// indirect-scale.md Round 4, "region edge"; e3685f08 DXIL lines 983-1018): the product of six
// saturates on the bounds widened by the blend radius (xy row1.w, z row2.w: the map's fade widths
// in world units), scale 0.5 / radius per axis, times the region weight (1.0 for onyx's
// world-space regions).
vec3 hazeRegion(int r, vec3 p, vec2 oct, out float w) {
  vec4 row0 = uBaked[r * BAKED_ROWS];
  vec4 row1 = uBaked[r * BAKED_ROWS + 1];
  vec4 row2 = uBaked[r * BAKED_ROWS + 2];
  vec3 lo = row0.xyz, hi = row1.xyz, c = row2.xyz;
  // The 1e-4 floor: a zero blend radius is a hard edge (dividing by it gives NaN through clamp).
  vec2 b = max(vec2(row1.w, row2.w), vec2(1e-3));
  vec3 radius = max(vec3(b.x, b.x, b.y), vec3(1e-4));
  vec3 e = clamp((p - (lo - radius)) / (2.0 * radius), 0.0, 1.0) * clamp((hi + radius - p) / (2.0 * radius), 0.0, 1.0);
  w = e.x * e.y * e.z;
  if (w <= 0.0) return vec3(0.0);
  vec3 spacing = (hi - lo) / c;
  vec3 last = c - 1.0;
  vec3 g = clamp((p - lo) / max(spacing, vec3(1e-4)) - 0.5, vec3(0.0), last);
  vec3 g0 = min(floor(g), max(c - 2.0, vec3(0.0)));
  vec3 f = g - g0;
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    vec3 off = vec3(float(i & 1), float((i >> 1) & 1), float((i >> 2) & 1));
    vec3 q = min(g0 + off, last);
    float k = row0.w + q.x + c.x * (q.y + c.y * q.z);
    ivec2 t = ivec2(int(mod(k, uBakedColumns)), int(floor(k / uBakedColumns)));
    if (texelFetch(uBakedIrr, t * ${PROBE_TILE} + 1, 0).a <= 0.0) continue;
    vec3 tri = mix(1.0 - f, f, off);
    float tw = tri.x * tri.y * tri.z;
    sum += tw * hazeProbe(k, oct);
    total += tw;
  }
  if (total < 1e-5) {
    w = 0.0;
    return vec3(0.0);
  }
  return sum / total;
}
// The air light at pThree along the view ray vThree (three frame); returns the share no region
// covers. The game's same-priority compositing (Library indirect-scale.md Round 4; e3685f08 DXIL
// lines 933-970): regions are packed highest priority first, so a group is the run of consecutive
// regions sharing row3.z; each group sums its weights times the probe light, normalizes by its
// weight sum above 1, and is composited front to back with the uncovered share, stopping once the
// covered share reaches 1.
float hazeAir(vec3 pThree, vec3 vThree, out vec3 air) {
  vec3 p = vec3(pThree.x, -pThree.z, pThree.y);
  vec2 oct = hazeOct(vec3(vThree.x, -vThree.z, vThree.y));
  air = vec3(0.0);
  float rest = 1.0;
  for (int r = 0; r < BAKED_REGIONS; r++) {
    if (r >= uBakedCount || rest < 1e-3) break;
    float priority = uBaked[r * BAKED_ROWS + 3].z;
    float gw = 0.0;
    vec3 ge = vec3(0.0);
    int groupSize = 0;
    for (int g = r; g < uBakedCount && uBaked[g * BAKED_ROWS + 3].z == priority; g++) {
      float w;
      vec3 e = hazeRegion(g, p, oct, w);
      gw += w;
      ge += w * e;
      groupSize++;
    }
    if (gw > 1.0) ge /= gw;
    air += rest * ge;
    rest *= 1.0 - min(gw, 1.0);
    r += groupSize - 1; // the group had at least one region; step to the next priority
  }
  return rest;
}
void main() {
  float surface=texture2D(tDistance,vUv).r;
  vec4 v=invProjection*vec4(vUv*2.0-1.0,1.0,1.0);
  vec3 ray=normalize((cameraWorld*vec4(normalize(v.xyz/v.w),0.0)).xyz);
  vec3 eye=cameraWorld[3].xyz;
  // The froxel window [near, far] is in view depth (262d576b:584-623); along this ray it spans
  // ray distance [near, far] x k, k = ray length per view depth. The ramps read ray distance (t).
  float k=1.0/max(dot(ray,-normalize(cameraWorld[2].xyz)),1e-3);
  // The fog start plane (depthFog3d fogStartDepth, Library look-fog-sky.md): a surface nearer in
  // view depth than depthFogCut gets no volumetric fog at all, the same plane as the height fog's.
  if(surface/k<depthFogCut) { gl_FragColor=vec4(0.0,0.0,0.0,surface); return; }
  float start=max(nearFog,0.0)*k; float end=max(start,min(farFog*k,surface)); float dt=(end-start)/16.0;
  float jitter=fract(52.9829189*fract(0.06711056*gl_FragCoord.x+0.00583715*gl_FragCoord.y));
  bool probes=levelFogEnabled>0.5 && levelFogMeans>=0.0 && uBakedCount>0;
  vec3 sum=vec3(0.0);
  // The optical depth (over density) to each sample: the terrain factor makes the medium uneven.
  float depth[16]; float od=0.0;
  for(int s=0;s<16;s++) {
    float t=start+(float(s)+jitter)*dt; vec3 pos=eye+ray*t;
    float tf=terrainFactor(pos);
    od+=tf*(s==0 ? t-start : dt); depth[s]=od;
    float natural=mix(naturalRamp.z,naturalRamp.w,clamp((t-naturalRamp.x)/max(naturalRamp.y-naturalRamp.x,1e-4),0.0,1.0));
    if(natural<=0.0 || tf<=0.0) continue;
    vec4 sh=shadowMatrix*vec4(pos,1.0); vec3 uvz=sh.xyz/sh.w;
    float visible=1.0;
    if(shadowOn>0.5 && all(greaterThanEqual(uvz,vec3(0.0))) && all(lessThanEqual(uvz,vec3(1.0)))) visible=step(uvz.z+shadowBias,unpackRGBAToDepth(texture2D(tShadow,uvz.xy)));
    // The flat ambient adds 1:1 with the sun and the probes, untinted (262d576b:3831-3833).
    vec3 light=sunColor*sunIntensity*visible+vec3(levelFogAmbient);
    if(probes) {
      vec3 air; float rest=hazeAir(pos,ray,air);
      if(any(isnan(air))||any(isinf(air))) { air=vec3(0.0); rest=1.0; }
      vec3 meanAir; float skyVis; levelFogAir(pos, meanAir, skyVis);
      light+=(air + levelFogSkyAir * levelFogSkyOn * skyVis)*levelFogProbeTint*levelFogProbeScale+rest*levelFogSkyColor;
    }
    sum+=mix(levelFogColorA,levelFogColorB,natural)*light*tf*exp(-density*od);
  }
  sum*=dt;
  vec3 lamps=vec3(0.0);

  for(int i=0;i<8;i++) {
    float range=positions[i].w; if(range<=0.0) continue;
    vec3 offset=positions[i].xyz-eye; float center=dot(offset,ray);
    float h2=max(dot(offset,offset)-center*center,0.0); if(h2>=range*range) continue;
    float halfChord=sqrt(range*range-h2);
    float lampStart=max(start,center-halfChord); float lampEnd=min(end,center+halfChord);
    if(lampEnd<=lampStart) continue;
    float lampStep=(lampEnd-lampStart)/12.0; float lampSum=0.0;
    for(int s=0;s<12;s++) {
      float t=lampStart+(float(s)+jitter)*lampStep;
      // delta: from the sample to the lamp. The light record's falloff, as the surfaces take it
      // (LAMP_APPLY): the far window (lampFar), begin^3 over the near window, the spot's
      // sat-linear^2 between its cosines, and its static shadow (fogLampShadow).
      vec3 delta=offset-ray*t; float r=max(length(delta),1e-2); vec4 shape=shapes[i];
      float lit=lampFar(r,directions[i].w,range);
      if(shape.z>0.0 || shape.w>0.0) { float n=clamp((r-shape.z)/max(shape.w-shape.z,1e-4),0.0,1.0); lit*=n*n*n; }
      if(shape.x>-1.5 && lit>0.0) {
        float spotT=clamp((dot(-delta/r,directions[i].xyz)-shape.x)/max(shape.y-shape.x,1e-6),0.0,1.0); lit*=spotT*spotT;
        vec2 shUv; float shZ;
        if(lit>0.0 && tiles[i].y>0.5 && lampFrustumUv(-delta,normalize(directions[i].xyz),ups[i],shape.x,shUv,shZ)) lit*=fogLampShadow(tiles[i],shUv,shZ);
      }
      float ramp=mix(localRamp.z,localRamp.w,clamp((t-localRamp.x)/(localRamp.y-localRamp.x),0.0,1.0));
      // The optical depth to t, between the main march's samples.
      float k=(t-start)/max(dt,1e-4)-jitter;
      float lod=k<=0.0 ? depth[0]*(t-start)/max(jitter*dt,1e-4) : mix(depth[int(min(floor(k),15.0))],depth[int(min(floor(k)+1.0,15.0))],fract(k));
      lampSum+=lit*ramp*terrainFactor(eye+ray*t)*exp(-density*lod);
    }
    lamps+=colors[i].rgb*colors[i].a*lightIntensity*lampSum*lampStep;
  }
  // The composite's fade reads the surface's view depth (54a97903:490-512).
  float d=(surface/k-nearFog)/(farFog-nearFog);
  float fade=nearFade.y>0.0 ? clamp((nearFade.x-d)/nearFade.y,0.0,1.0) : 0.0;
  gl_FragColor=vec4((sum+lamps*fogTint)*density*(1.0-fade),surface);
}`
const compositeFragment = `
uniform sampler2D tColor; uniform sampler2D tDistance; uniform sampler2D tHalf; uniform vec2 halfSize; varying vec2 vUv;
void main(){ vec4 base=texture2D(tColor,vUv); float d=texture2D(tDistance,vUv).r; vec2 p=vUv*halfSize-0.5; vec2 b=floor(p); vec2 f=fract(p); vec3 sum=vec3(0.0); float total=0.0;
for(int i=0;i<4;i++){ vec2 o=vec2(float(i==1||i==3),float(i>=2)); vec4 h=texture2D(tHalf,(b+o+0.5)/halfSize); float w=mix(1.0-f.x,f.x,o.x)*mix(1.0-f.y,f.y,o.y)/(0.01+abs(h.a-d)); sum+=h.rgb*w; total+=w; }
gl_FragColor=vec4(base.rgb+sum/max(total,0.00001),base.a); }
`
function material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ vertexShader: vertex, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending })
}
/** The level haze's own uniform objects (lighting.ts), shared by reference: applyHaze's updates reach the march. */
function marchedHazeUniforms(): Record<string, THREE.IUniform> {
  const u = levelFogUniforms()
  return {
    uBakedIrr: u.uBakedIrr, uBakedColumns: u.uBakedColumns, uBakedCount: u.uBakedCount, uBaked: u.uBaked, levelFogMeans: u.levelFogMeans, levelFogEnabled: u.levelFogEnabled,
    levelFogProbeTint: u.levelFogProbeTint, levelFogProbeScale: u.levelFogProbeScale, levelFogSkyColor: u.levelFogSkyColor, levelFogSkyAir: u.levelFogSkyAir, levelFogSkyOn: u.levelFogSkyOn,
    levelFogColorA: u.levelFogColorA, levelFogColorB: u.levelFogColorB, levelFogAmbient: u.levelFogAmbient,
  }
}
const warmTemplate = sharedResource(() => new VolumetricPass(new THREE.PerspectiveCamera(), () => null, new THREE.DirectionalLight()))
/**
 * volumetricWarmMaterials: the materials of one VolumetricPass kept for the session, for the
 * warm-up to compile. The real pass is made when the level's look is applied, at the countdown,
 * after the warm-up: its three programs then linked inside its first draws (Breaker 2026-11-30:
 * 3.2, 0.9 and 0.8 s shown, cache-master's trace). three shares a program between materials of the
 * same shader, so the real pass finds them built; the template lives until the session is released (`sharedResources3d`).
 */
export function volumetricWarmMaterials(): THREE.Material[] {
  return warmTemplate().materials()
}
function target(): THREE.WebGLRenderTarget { return new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }) }
export class VolumetricPass extends Pass {
  private readonly quad = new FullScreenQuad()
  private readonly distance = target()
  private readonly half = target()
  private readonly copy = material(depthFragment, { tDepth: { value: null }, invProjection: { value: new THREE.Matrix4() } })
  private readonly march = material(marchFragment, { tDistance: { value: null }, tShadow: { value: null }, invProjection: { value: new THREE.Matrix4() }, cameraWorld: { value: new THREE.Matrix4() }, shadowMatrix: { value: new THREE.Matrix4() }, positions: { value: [] }, colors: { value: [] }, directions: { value: [] }, shapes: { value: [] }, ups: { value: [] }, tiles: { value: [] }, sunColor: { value: new THREE.Color() }, localRamp: { value: new THREE.Vector4(0, 1, 1, 1) }, naturalRamp: { value: new THREE.Vector4(0, 1, 1, 1) }, nearFade: { value: new THREE.Vector2() }, fogTint: { value: new THREE.Color() }, shadowOn: { value: 0 }, shadowBias: { value: 0 }, density: { value: 0 }, nearFog: { value: 0 }, farFog: { value: 0 }, lightIntensity: { value: 0 }, sunIntensity: { value: 0 }, terrainHeights: { value: null }, terrainFrame: { value: new THREE.Vector4() }, terrainSize: { value: new THREE.Vector2(2, 2) }, terrainFog: { value: new THREE.Vector4() }, terrainOn: { value: 0 }, depthFogCut: DEPTH_FOG_UNIFORMS.depthFogCut, ...marchedHazeUniforms() })
  private terrainTexture: THREE.DataTexture | null = null
  private readonly composite = material(compositeFragment, { tColor: { value: null }, tDistance: { value: null }, tHalf: { value: null }, halfSize: { value: new THREE.Vector2(1, 1) } })
  lampCount = 0
  scale = 0
  private readonly camera: THREE.PerspectiveCamera
  private readonly depth: () => THREE.DepthTexture | null
  private readonly sun: THREE.DirectionalLight
  constructor(camera: THREE.PerspectiveCamera, depth: () => THREE.DepthTexture | null, sun: THREE.DirectionalLight) { super(); this.camera = camera; this.depth = depth; this.sun = sun }
  /** Its programs (the warm-up compiles them: `volumetricWarmMaterials`). */
  materials(): THREE.Material[] { return [this.copy, this.march, this.composite] }
  setFog(fog: LevelFog, lights: readonly PlacedLight[], tileOf?: (l: PlacedLight) => FogLampTile | undefined): void {
    const u = this.march.uniforms, packed = packFogLights(lights, tileOf)
    this.lampCount = packed.positions.filter(p => p.w > 0).length
    this.scale = fog.density * fog.lightIntensity
    const ramp = fog.localRamp ?? { near: 0, far: 1, from: 1, to: 1 }
    u.nearFade.value.set(...(fog.nearFade ?? [0, 0]))
    const natural = fog.naturalRamp ?? { near: 0, far: 1, from: 1, to: 1 }
    u.naturalRamp.value.set(natural.near, natural.far, natural.from, natural.to)
    u.localRamp.value.set(ramp.near, ramp.far, ramp.from, ramp.to)
    u.positions.value = packed.positions; u.colors.value = packed.colors; u.directions.value = packed.directions; u.shapes.value = packed.shapes; u.ups.value = packed.ups; u.tiles.value = packed.tiles
    u.density.value = fog.density * marchedFogDensityScale(fog); u.nearFog.value = fog.near; u.farFog.value = fog.far
    this.setTerrain(fog)
    u.fogTint.value.setRGB(...(fog.colorB ?? fog.tint), THREE.LinearSRGBColorSpace)
    u.lightIntensity.value = fog.lightIntensity; u.sunIntensity.value = fog.sunIntensity ?? 0
    levelFogUniforms().levelFogMarched.value = 1
  }
  /** The terrain grid the march measures height from (lighting.ts terrainFogAt); off without one. */
  private setTerrain(fog: LevelFog): void {
    const u = this.march.uniforms, m = fog.terrainHeights, t = fog.terrainFog
    this.terrainTexture?.dispose(); this.terrainTexture = null
    u.terrainOn.value = 0; u.terrainHeights.value = null
    if (!m || !t) return
    const tex = new THREE.DataTexture(m.heights, m.width, m.height, THREE.RedFormat, THREE.FloatType)
    tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true
    this.terrainTexture = tex
    u.terrainHeights.value = tex
    u.terrainFrame.value.set(m.originX, m.originY, 1 / m.stepX, 1 / m.stepY)
    u.terrainSize.value.set(m.width, m.height)
    u.terrainFog.value.set(t.low, t.high, t.maxHeight, t.exponent)
    u.terrainOn.value = 1
  }
  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.ceil(width / 2)), h = Math.max(1, Math.ceil(height / 2))
    this.distance.setSize(width, height); this.half.setSize(w, h); this.composite.uniforms.halfSize.value.set(w, h)
  }
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const depth = this.depth(); if (!depth) { this.needsSwap = false; return }; this.needsSwap = true
    const camera = this.camera, u = this.march.uniforms
    this.copy.uniforms.tDepth.value = depth; this.copy.uniforms.invProjection.value.copy(camera.projectionMatrixInverse)
    u.invProjection.value.copy(camera.projectionMatrixInverse); u.cameraWorld.value.copy(camera.matrixWorld)
    u.tDistance.value = this.distance.texture; u.tShadow.value = this.sun.shadow.map?.texture ?? null
    u.shadowOn.value = this.sun.castShadow && this.sun.shadow.map ? 1 : 0; u.shadowMatrix.value.copy(this.sun.shadow.matrix); u.shadowBias.value = this.sun.shadow.bias
    // three lights a surface with intensity / pi (BRDF_Lambert), the game adds pvSunIntensity 1:1
    // with the probes (forward-sun-probe.md): the haze's sun is the same light, in the same unit.
    u.sunColor.value.copy(this.sun.color).multiplyScalar(this.sun.intensity / Math.PI)
    const c = this.composite.uniforms; c.tColor.value = readBuffer.texture; c.tDistance.value = this.distance.texture; c.tHalf.value = this.half.texture
    const autoClear = renderer.autoClear; renderer.autoClear = false
    try { this.draw(renderer, this.copy, this.distance); this.draw(renderer, this.march, this.half); this.draw(renderer, this.composite, this.renderToScreen ? null : writeBuffer) } finally { renderer.autoClear = autoClear }
  }
  private draw(renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, dest: THREE.WebGLRenderTarget | null): void { this.quad.material = mat; renderer.setRenderTarget(dest); this.quad.render(renderer) }
  dispose(): void { levelFogUniforms().levelFogMarched.value = 0; this.terrainTexture?.dispose(); this.distance.dispose(); this.half.dispose(); this.copy.dispose(); this.march.dispose(); this.composite.dispose(); this.quad.dispose() }
}
