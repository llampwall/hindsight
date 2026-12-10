// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scene3dText.ts — the text for the replay's 3D VIEW, typed parity.
 *
 * A table separate from the replay dictionary (`i18nContract.ts`): the 3D view only exists on
 * the user's own machine (`can_view_replay_3d` capability), and its few texts read together
 * as a group.
 */
import type { Aids3d } from '../scene3d/aids3d'
import type { PerfDrawerKnob } from '../scene3d/perfToggles3d'
import type { ReplayLocale } from './i18n'

/**
 * Standalone port note: LevelUp's build-step union lives in `lib/replay/meshBuild`, a
 * TanStack Query module (API client, query keys, app store) this viewer does not lift —
 * there is no "build the 3D map from your own game files" flow here. The union is kept
 * literally so `buildSteps` below still type-checks; `ReplayLoading3d` never reads it.
 */
type ReplayMeshBuildStep = 'geometry' | 'lighting' | 'writing' | 'libraries'

export interface Scene3dText {
  /** Map toggle: top-down view. */
  view2d: string
  /** Map toggle: 3D view. */
  view3d: string
  /** Accessible name of the toggle group. */
  viewGroup: string
  /** 3D view cameras. */
  cameraGroup: string
  cameraFirst: string
  cameraThird: string
  cameraFree: string
  /** The orbit camera: it turns around a point (an event's place), kept clear of walls. */
  cameraOrbit: string
  /** The four camera names, short, as the player's control bar shows them (the full names are their tooltips). */
  cameraFirstShort: string
  cameraThirdShort: string
  cameraFreeShort: string
  cameraOrbitShort: string
  /** Free-view controls, under the cameras (keys match the layout: QWERTY / AZERTY). */
  cameraFreeHint: string
  /** Orbit-view controls. */
  cameraOrbitHint: string
  /** "3D map: 42% of 224 MB" — the mesh download. */
  loadingFmt: (percent: number, megabytes: number) => string
  /** Steps after the download. */
  loadingMaterials: string
  loadingIndex: string
  loadingAssets: string
  loadingWarmup: string
  /** Load failure: the view says so instead of staying black. */
  loadFailed: string
  /** The followed player has not spawned yet: the camera waits for their first spawn. */
  povUnspawned: string
  /** No viewpoint chosen: only the free camera makes sense. */
  noPov: string
  /** Surface inspector (dev build): the line is now on the clipboard. */
  probeCopied: string
  /** Playback meter (right, under the minimap): frames per second, "13 / 30 fps". */
  cadenceIps: string
  /** Playback meter: the worst frame's label, "worst 22.4 ms". */
  cadencePire: string
  /** Playback meter: the film is paused (no real-time ratio). */
  cadencePaused: string
  /** The corner inset view: enlarge it (whichever one is there), move it, resize it. */
  insetEnlarge2d: string
  insetEnlarge3d: string
  insetMove: string
  insetResize: string
  /** Export dialog: the exported view, and its 3D-specific settings. */
  exportView: string
  exportView2d: string
  exportView3d: string
  /** The export's free camera does not move during the clip. */
  exportCameraFreeFixed: string
  exportFollow: string
  exportMinimap: string
  /** Clean frame: the bare 3D image, for footage that gets graphics composited over it. */
  exportCleanFrame: string
  /** "Export camera script '<name>'": the video follows the script's own clock. */
  exportCameraScriptFmt: (name: string) => string
  /** The exported script's length, replacing the range while the script is exported. */
  exportCameraScriptLengthFmt: (clock: string) => string
  /** Settings drawer: the 3D view section and its toggles. */
  lookTitle: string
  /** The game's field-of-view setting (horizontal degrees at 16:9), a slider rather than a toggle. */
  lookFov: string
  lookFovHint: string
  /** The game's Sharpening setting (0 to 100), a slider: the sharpening after the TAA. */
  lookSharpening: string
  lookSharpeningHint: string
  /** The game's HUD Opacity setting (0 to 200, default 100), a slider: the HUD's opacity. */
  lookHudOpacity: string
  lookHudOpacityHint: string
  lookFeedBackground: string
  lookFeedBackgroundHint: string
  lookFeedBackgroundModes: Record<'none' | 'yours' | 'all', string>
  lookFeedBackgroundOpacity: string
  lookFeedBackgroundOpacityHint: string
  lookUiBloom: string
  lookUiBloomHint: string
  lookFromHalo: string
  lookFromHaloHint: string
  /** The game's Reticle Outline Thickness (0 to 200, default 100) and Opacity (0 to 100, default 60), sliders. */
  lookReticleOutlineThickness: string
  lookReticleOutlineThicknessHint: string
  lookReticleOutlineOpacity: string
  lookNavpointOpacity: string
  lookNavpointOpacityHint: string
  lookReticleOutlineOpacityHint: string
  lookScreenEffects: string
  lookScreenEffectsHint: string
  lookScreenEffectsExposure: string
  lookScreenEffectsExposureHint: string
  /** The 16:9 lock: the canvas is letterboxed or pillarboxed to exactly 16:9 inside its container. */
  lookAspect169: string
  lookAspect169Hint: string
  /** The Resolution cap: Native (default), 1440p or 1080p, capping the drawing buffer's height. */
  lookResolution: string
  lookResolutionHint: string
  lookResolutionNative: string
  lookResolution1440p: string
  lookResolution1080p: string
  lookShadows: string
  lookShadowsHint: string
  lookReflections: string
  lookReflectionsHint: string
  lookOcclusion: string
  lookOcclusionHint: string
  lookGameLight: string
  lookGameLightHint: string
  lookLevelExposure: string
  lookLevelExposureHint: string
  lookLevelGrade: string
  lookLevelGradeHint: string
  lookLevelBloom: string
  lookLevelBloomHint: string
  lookVolumetricLight: string
  lookVolumetricLightHint: string
  lookLevelEffects: string
  lookLevelEffectsHint: string
  lookLevelHaze: string
  lookLevelHazeHint: string
  lookLevelSkyLight: string
  lookLevelSkyLightHint: string
  lookBloom: string
  lookBloomHint: string
  lookGlowAnimation: string
  lookGlowAnimationHint: string
  /** The playback meter's toggle (also the ` key). */
  lookPlaybackFps: string
  lookPlaybackFpsHint: string
  lookDiagnostics: string
  lookDiagnosticsHint: string
  lookDiagnosticsFromEnv: string
  /** Settings drawer: the 3D view's Performance switches (`perfToggles3d` PERF_DRAWER_ORDER), on by default. */
  perfTitle: string
  perfTitleHint: string
  perf: Record<PerfDrawerKnob, { label: string; hint: string }>
  /** Settings drawer: the 3D view's analysis aids (`aids3d`), off by default. */
  aidsTitle: string
  aidsTitleHint: string
  aids: Record<keyof Aids3d, { label: string; hint: string }>
  /** 3D map build panel, shown while its mesh is still missing on this machine. */
  buildTitle: string
  buildBody: string
  buildAction: string
  /** Build in progress: title, steps, start, finish (the view loads), waiting for the match. */
  buildingTitle: string
  buildSteps: Record<ReplayMeshBuildStep, string>
  buildStarting: string
  buildDone: string
  buildWaitingForGame: string
  /** Build failure, and retry. */
  buildFailed: string
  buildRetry: string
  /** Unavailable: Halo Infinite not found on this machine, and the fix (the explanation stands in for the failure). */
  buildGameMissing: string
  /** Unavailable: the build tool is missing, and the fix. */
  buildToolMissing: string
  /** Launch refused: another map is already being built. */
  buildBusy: string
  /** Map shown without its variant's object layer: launching the build, its progress, its failure. */
  variantBuildAction: string
  variantBuilding: string
  variantBuildFailed: string
}

export const SCENE3D_TEXT: Record<ReplayLocale, Scene3dText> = {
  en: {
    view2d: '2D',
    view3d: '3D',
    viewGroup: 'Map view',
    cameraGroup: 'Camera',
    cameraFirst: '1st person',
    cameraThird: '3rd person',
    cameraFree: 'Free view',
    cameraOrbit: 'Orbit view',
  cameraFirstShort: '1st',
  cameraThirdShort: '3rd',
  cameraFreeShort: 'Free',
  cameraOrbitShort: 'Orbit',
    cameraFreeHint: 'WASD: fly · E / Q: up, down · Shift: faster · mouse: turn, right-drag: slide, wheel: zoom',
    cameraOrbitHint: 'Turns around the event or the point in view, kept in front of walls · drag: turn, wheel: closer or farther',
    loadingFmt: (percent, megabytes) => `3D map: ${percent}% of ${megabytes} MB`,
    loadingMaterials: 'Decoding materials…',
    loadingIndex: 'Preparing the map…',
    loadingAssets: 'Loading models and armor…',
    loadingWarmup: 'Preparing the view…',
    loadFailed: 'The 3D map could not be loaded.',
    povUnspawned: 'Not spawned yet',
    noPov: 'Pick a player to follow',
    probeCopied: 'copied',
    cadenceIps: 'fps',
    cadencePire: 'worst',
    cadencePaused: 'paused',
    insetEnlarge2d: 'Enlarge the 2D map',
    insetEnlarge3d: 'Enlarge the 3D view',
    insetMove: 'Move to the other side',
    insetResize: 'Change size',
    exportView: 'View',
    exportView2d: '2D map',
    exportView3d: '3D view',
    exportCameraFreeFixed: 'Free view, fixed',
    exportFollow: 'Follow',
    exportMinimap: '2D mini-map in a corner',
    exportCleanFrame: 'Clean frame (no HUD, tags or minimap)',
    exportCameraScriptFmt: (name) => `Export camera script '${name}'`,
    exportCameraScriptLengthFmt: (clock) => `Script length: ${clock}`,
    lookTitle: '3D view',
    lookFov: 'Field of view',
    lookFovHint: 'The game’s field-of-view setting, in degrees. The first-person weapon keeps its tuned size.',
    lookSharpening: 'Sharpening',
    lookSharpeningHint: 'The game’s Sharpening setting (0 to 100, the game’s default 60): the sharpening drawn after the temporal anti-aliasing.',
    lookHudOpacity: 'HUD opacity',
    lookHudOpacityHint: 'The game’s HUD Opacity setting (0 to 200, the game’s default 100): the opacity of the first-person HUD, kill feed and score. Scope overlays keep theirs, as in the game. Above 100 multiplies each HUD element, held at opaque (200, the menu’s 1, makes the shield bar opaque).',
    lookFeedBackground: 'Feed background',
    lookFeedBackgroundHint: 'The game’s Event Feed Background Mode: which kill feed lines get a plate. Yours (the game’s default): the followed player’s own lines. All: every line. None: no plate.',
    lookFeedBackgroundModes: { none: 'None', yours: 'Yours', all: 'All' },
    lookFeedBackgroundOpacity: 'Feed background opacity',
    lookFeedBackgroundOpacityHint: 'The game’s Event Feed Background Opacity (0 to 100, the game’s default 50): the opacity of the plate behind a kill feed line.',
    lookUiBloom: 'UI bloom',
    lookUiBloomHint: 'The game’s UI Bloom setting (Gameplay > UI Visual Effects, on by default): the glow the shield bar’s bloom widget draws.',
    lookFromHalo: 'Halo',
    lookFromHaloHint: 'From your Halo Infinite settings on this PC. Change it here to override.',
    lookReticleOutlineThickness: 'Reticle outline',
    lookReticleOutlineThicknessHint: 'The game’s Reticle Outline Thickness setting (0 to 200, the game’s default 100): the width of the dark outline under the game reticle and its hit marks.',
    lookReticleOutlineOpacity: 'Reticle outline opacity',
    lookNavpointOpacity: 'HUD marker opacity',
    lookNavpointOpacityHint: 'The game’s HUD Marker Opacity setting (0 to 1.0, the game’s default 1.0, this viewer’s 0.7): the opacity of the navpoint markers over the world (weapon and power-up pads, objectives, pings). Player name tags and the HUD keep theirs.',
    lookReticleOutlineOpacityHint: 'The game’s Reticle Outline Opacity setting (0 to 100, the game’s default 60): the opacity of the dark outline under the game reticle.',
  lookScreenEffects: 'Full screen effects',
  lookScreenEffectsHint: 'The game’s Full Screen Effects setting (0 to 100, default 100): the strength of a screen effect’s own shader layer, such as the Quantum Translocator’s screen. The shield break’s color flood is not affected.',
  lookScreenEffectsExposure: 'Screen effects exposure',
  lookScreenEffectsExposureHint: 'The game’s Exposure setting for screen effects (0 to 100, default 100): how much a screen effect may brighten the view, such as the flash when your own shield breaks.',
    lookAspect169: '16:9 lock',
    lookAspect169Hint: 'Letterboxes or pillarboxes the view to exactly 16:9, black bars outside. Off, the view fills its container.',
    lookResolution: 'Resolution',
    lookResolutionHint: 'Renders the view at no more than 1440 (1440p) or 1080 (1080p) pixels tall, scaled to fill the window, for a higher frame rate on large screens; Native renders at the screen\'s own density. The view follows the window either way.',
    lookResolutionNative: 'Native',
    lookResolution1440p: '1440p',
    lookResolution1080p: '1080p',
    lookShadows: 'Cast shadows',
    lookShadowsHint: 'Sun shadows cast by the map, players and vehicles.',
    lookReflections: 'Reflections',
    lookReflectionsHint: 'Reflections and light bounced off the map surfaces.',
    lookOcclusion: 'Ambient occlusion',
    lookOcclusionHint: 'Darkens corners and crevices. The costliest setting.',
    lookGameLight: 'Game lighting',
    lookGameLightHint: "The map's baked light and lamps, as the game places them.",
  lookLevelExposure: 'Level exposure',
  lookLevelExposureHint: "The map's own camera exposure on top of the view's (Streets brighter, Ridgeline's second area darker).",
  lookLevelGrade: 'Level color grade',
  lookLevelGradeHint: "The game's tone chain with the map's own color grade (its sky settings), in place of the view's tone curve.",
  lookLevelBloom: 'Level bloom',
  lookLevelBloomHint: "The map's own bloom settings in place of the view's tuned glow (with Bloom on). On by default; maps without their own bloom keep the view's glow.",
  lookVolumetricLight: 'Volumetric light',
  lookVolumetricLightHint: 'Sun shafts and placed lights in level haze. Requires Level haze.',
  lookLevelEffects: 'Map effects',
  lookLevelEffectsHint: "The map's placed effects (bubbles, fans, smoke, steam) and their lens flares. Off by default for frame rate. Turning it on applies the next time a match opens; turning it off hides them at once.",
  lookLevelHaze: 'Level haze',
  lookLevelHazeHint: "The map's own distance fog (its fog settings, tint and density) in place of the view's constant haze. Maps without their own fog keep the constant haze.",
  lookLevelSkyLight: 'Forge sky color',
  lookLevelSkyLightHint: "Forge maps only: the variant's own sky color. Off by default.",
    lookBloom: 'Bloom',
    lookBloomHint: 'Glowing surfaces (lamps, light strips, energy blades) shine past their edges.',
    lookGlowAnimation: 'Animated lights',
    lookGlowAnimationHint: "The map's signs, screens and neon scroll and flicker as in the game.",
    lookPlaybackFps: 'Show playback FPS',
    lookPlaybackFpsHint: "Film frames shown per second against the film's native rate, the real-time ratio, then frame time and render cost. Key `.",
    lookDiagnostics: 'Record diagnostics',
    lookDiagnosticsHint: 'Writes a report of every 3D load and of every freeze during a film (the app\'s CPU, disk and GPU each second while one is recorded), under logs in the data folder. For troubleshooting; uses a little CPU while on.',
    lookDiagnosticsFromEnv: 'On by default on this PC ({env}).',
    perfTitle: 'Performance',
    perfTitleHint: 'Frame-rate switches, costliest first. All on is the full look; turning one off saves its cost on a modest machine. Costs are GPU time per frame measured on Aquarius.',
    perf: {
      backFaces: { label: 'Dark back faces', hint: "The dark back sides of the map's structure, seen through gaps and from outside. About 2 ms a frame." },
      shadows: { label: 'Moving shadows', hint: 'The shadows follow the film. Off, they stay as they last were. About 0.7 ms a frame.' },
      lightCones: { label: 'Light cones', hint: "The visible beams of the map's lights. About 0.5 ms a frame." },
      outline: { label: 'Team outline', hint: 'The team-colored outline around players. About 0.1 ms a frame.' },
      smaa: { label: 'Antialiasing', hint: 'Smooths jagged edges (SMAA). About 0.1 ms a frame.' },
      probeVolumes: { label: 'Detailed reflections', hint: "The level's reflection volumes blended per pixel, with the game's Fresnel. Off, each surface uses its one reflection. Cost not measured yet." },
      labels: { label: 'Name tags', hint: 'The name tags over players. Off hides every tag, including Labels for all players. Cost not measured yet.' },
    },
    aidsTitle: 'Analysis aids',
    aidsTitleHint: 'Lines and marks the game does not show, to read a play. Off, the view looks like the game.',
    aids: {
      shotLines: {
        label: 'Shot lines',
        hint: "Each shot's full flight from the muzzle to the wall, and the line from killer to victim.",
      },
      deathMarkers: {
        label: 'Death markers',
        hint: 'A cross on the ground where each player fell, with "killer › victim · weapon" above it. The kills list does not depend on it.',
      },
      projectilePaths: {
        label: 'Projectile paths',
        hint: 'The path travelled by grenades and projectiles (rockets, mortar…).',
      },
      blastRadius: {
        label: 'Blast radius',
        hint: 'The damage radius sphere of each explosion, for one second after it goes off.',
      },
      grappleLines: {
        label: 'Grapple lines',
        hint: 'The grapple cable as a thick bright line, with its anchor point.',
      },
      knockbackArrows: {
        label: 'Knockback arrows',
        hint: 'The direction and strength of each repulsor push, in the color of the player who pushed.',
      },
      placementShapes: {
        label: 'Placement shapes',
        hint: 'Threat seeker, translocator rifts and dropped items. The drop wall, shroud screen, threat sensor and repair field stay shown.',
      },
      allNameTags: {
        label: 'All name tags',
        hint: "Every player's name at any distance. Off, only players near the camera are named.",
      },
    },
    buildTitle: '3D map not built yet',
    buildBody:
      'It is built from the Halo Infinite installed on this computer, in under a minute, and stays on this computer. The first build also prepares the armor and first-person models: a few minutes, one time.',
    buildAction: 'Build the 3D map',
    buildingTitle: 'Building the 3D map',
    buildSteps: {
      geometry: 'Reading geometry and textures',
      lighting: 'Map lighting',
      writing: 'Writing the file',
      libraries: 'Armor and first-person models (one time, a few minutes)',
    },
    buildStarting: 'Starting…',
    buildDone: 'Map built, loading…',
    buildWaitingForGame: 'Waiting for your match to end',
    buildFailed: 'The build failed',
    buildRetry: 'Try again',
    buildGameMissing:
      'Halo Infinite was not found on this computer. The 3D replay builds its maps from your own game files: install the game, or set LEVELUP_HALO_DEPLOY to its folder.',
    buildToolMissing: 'The 3D map builder is missing from this installation. Reinstall LevelUp to restore it.',
    buildBusy: 'Another map is being built',
    variantBuildAction: 'Build the map objects',
    variantBuilding: 'Building the map objects',
    variantBuildFailed: 'The map objects could not be built',
  },
  fr: {
    view2d: '2D',
    view3d: '3D',
    viewGroup: 'Affichage de la carte',
    cameraGroup: 'Caméra',
    cameraFirst: 'Première personne',
    cameraThird: 'Troisième personne',
    cameraFree: 'Vue libre',
    cameraFreeHint:
      'ZQSD : voler · E / A : monter, descendre · Maj : plus vite · souris : tourner, clic droit : glisser, molette : zoom',
    loadingFmt: (percent, megabytes) => `Carte 3D : ${percent} % sur ${megabytes} Mo`,
    loadingMaterials: 'Décodage des textures…',
    loadingIndex: 'Préparation de la carte…',
    loadingAssets: 'Chargement des modèles et des armures…',
    loadingWarmup: 'Préparation de la vue…',
    loadFailed: 'La carte 3D n’a pas pu être chargée.',
    povUnspawned: 'Pas encore apparu',
    noPov: 'Choisissez un joueur à suivre',
    probeCopied: 'copié',
    cadenceIps: 'i/s',
    cadencePire: 'pire',
    cadencePaused: 'en pause',
    insetEnlarge2d: 'Agrandir la carte 2D',
    insetEnlarge3d: 'Agrandir la vue 3D',
    insetMove: 'Passer de l’autre côté',
    insetResize: 'Changer la taille',
    exportView: 'Vue',
    exportView2d: 'Carte 2D',
    exportView3d: 'Vue 3D',
    exportCameraFreeFixed: 'Vue libre, fixe',
    exportFollow: 'Suivre',
    exportMinimap: 'Mini-carte 2D dans un coin',
    exportCleanFrame: 'Image nette (sans HUD, étiquettes ni mini-carte)',
    exportCameraScriptFmt: (name) => `Exporter le script de caméra « ${name} »`,
    exportCameraScriptLengthFmt: (clock) => `Durée du script : ${clock}`,
    lookTitle: 'Vue 3D',
    lookFov: 'Champ de vision',
    lookFovHint:
      'Le réglage de champ de vision du jeu, en degrés. L’arme en première personne garde sa taille réglée.',
    lookShadows: 'Ombres portées',
    lookShadowsHint: 'Ombres du soleil projetées par la carte, les joueurs et les véhicules.',
    lookReflections: 'Reflets',
    lookReflectionsHint: 'Reflets et lumière renvoyée par les surfaces de la carte.',
    lookOcclusion: 'Occlusion ambiante',
    lookOcclusionHint: 'Assombrit les coins et les recoins. Le réglage le plus coûteux.',
    lookGameLight: 'Éclairage du jeu',
    lookGameLightHint: 'La lumière précalculée de la carte et ses lampes, comme le jeu les place.',
    lookBloom: 'Halo lumineux',
    lookBloomHint:
      'Les surfaces lumineuses (lampes, bandes lumineuses, lames d’énergie) brillent au-delà de leurs bords.',
    lookGlowAnimation: 'Lumières animées',
    lookGlowAnimationHint:
      'Les enseignes, les écrans et les néons de la carte défilent et vacillent comme dans le jeu.',
    lookPlaybackFps: 'Afficher les i/s de lecture',
    lookPlaybackFpsHint:
      'Images du film affichées par seconde face à la cadence native du film, le rapport au temps réel, puis le temps d’image et le coût du rendu. Touche `.',
    aidsTitle: 'Aides à l’analyse',
    aidsTitleHint:
      'Lignes et repères que le jeu n’affiche pas, pour lire une action. Désactivées, la vue ressemble au jeu.',
    aids: {
      shotLines: {
        label: 'Lignes de tir',
        hint: 'Le trajet complet de chaque tir, de la bouche du canon au mur, et la ligne du tueur à la victime.',
      },
      deathMarkers: {
        label: 'Marqueurs de mort',
        hint: 'Une croix au sol là où chaque joueur est tombé, avec « tueur › victime · arme » au-dessus. La liste des frags n’en dépend pas.',
      },
      projectilePaths: {
        label: 'Trajectoires des projectiles',
        hint: 'Le trajet parcouru par les grenades et les projectiles (roquettes, mortier…).',
      },
      blastRadius: {
        label: 'Rayon d’explosion',
        hint: 'La sphère du rayon de dégâts de chaque explosion, pendant une seconde après son déclenchement.',
      },
      grappleLines: {
        label: 'Câbles du grappin',
        hint: 'Le câble du grappin en trait épais et lumineux, avec son point d’ancrage.',
      },
      knockbackArrows: {
        label: 'Flèches de répulsion',
        hint: 'La direction et la force de chaque poussée du répulseur, à la couleur du joueur qui a poussé.',
      },
      placementShapes: {
        label: 'Formes des équipements posés',
        hint: 'Traqueur de menaces, failles du translocateur et objets lâchés. Le mur de protection, l’écran occultant, le détecteur de menaces et le champ de réparation restent affichés.',
      },
      allNameTags: {
        label: 'Toutes les étiquettes de nom',
        hint: 'Le nom de chaque joueur, à toute distance. Désactivé, seuls les joueurs proches de la caméra sont nommés.',
      },
    },
    buildTitle: 'Carte 3D pas encore générée',
    buildBody:
      'Elle est générée à partir de Halo Infinite installé sur cet ordinateur, en moins d’une minute, et reste sur cet ordinateur. La première génération prépare aussi les modèles d’armure et de première personne : quelques minutes, une seule fois.',
    buildAction: 'Générer la carte 3D',
    buildingTitle: 'Génération de la carte 3D',
    buildSteps: {
      geometry: 'Lecture de la géométrie et des textures',
      lighting: 'Éclairage de la carte',
      writing: 'Écriture du fichier',
      libraries: 'Armures et modèles en première personne (une seule fois, quelques minutes)',
    },
    buildStarting: 'Démarrage…',
    buildDone: 'Carte générée, chargement…',
    buildWaitingForGame: 'En attente de la fin de votre partie',
    buildFailed: 'La génération a échoué',
    buildRetry: 'Réessayer',
    buildGameMissing:
      'Halo Infinite est introuvable sur cet ordinateur. Le rejeu 3D génère ses cartes à partir de vos propres fichiers du jeu : installez le jeu, ou indiquez son dossier dans LEVELUP_HALO_DEPLOY.',
    buildToolMissing:
      'Le générateur de carte 3D est absent de cette installation. Réinstallez LevelUp pour le restaurer.',
    buildBusy: 'Une autre carte est en cours de génération',
    cameraFirstShort: '1re',
    cameraThirdShort: '3e',
    cameraFreeShort: 'Libre',
    cameraOrbitShort: 'Orbite',
    lookScreenEffects: 'Effets plein écran',
    lookScreenEffectsHint: 'Le réglage d’effets plein écran du jeu (0 à 100, 100 par défaut) : la force de la couche de shader propre à un effet d’écran, comme l’écran du Translocateur quantique. Le flot de couleur de la rupture du bouclier n’est pas touché.',
    lookScreenEffectsExposure: 'Exposition des effets d’écran',
    lookScreenEffectsExposureHint: 'Le réglage d’exposition des effets d’écran du jeu (0 à 100, 100 par défaut) : de combien un effet d’écran peut éclaircir la vue, comme l’éclair quand votre propre bouclier se brise.',
    lookLevelExposure: 'Exposition de la carte',
    lookLevelExposureHint: 'L’exposition de caméra propre à la carte, en plus de celle de la vue (Streets plus clair, la deuxième zone de Ridgeline plus sombre).',
    lookLevelGrade: 'Étalonnage de la carte',
    lookLevelGradeHint: 'La chaîne de tons du jeu avec l’étalonnage couleur propre à la carte (ses réglages de ciel), à la place de la courbe de tons de la vue.',
    lookLevelBloom: 'Halo de la carte',
    lookLevelBloomHint: 'Les réglages de halo propres à la carte, à la place de la lueur réglée de la vue (avec le halo lumineux activé). Activé par défaut ; les cartes sans halo propre gardent la lueur de la vue.',
    lookVolumetricLight: 'Lumière volumétrique',
    lookVolumetricLightHint: 'Rayons du soleil et lumières posées dans la brume de la carte. Demande la brume de la carte.',
    lookLevelEffects: 'Effets de la carte',
    lookLevelEffectsHint: 'Les effets posés sur la carte (bulles, ventilateurs, fumée, vapeur) et leurs reflets d’objectif. Désactivés par défaut pour la fluidité. L’activer s’applique à la prochaine ouverture d’un match ; le désactiver les masque aussitôt.',
    lookLevelHaze: 'Brume de la carte',
    lookLevelHazeHint: 'Le brouillard de distance propre à la carte (ses réglages, sa teinte et sa densité), à la place de la brume constante de la vue. Les cartes sans brouillard propre gardent la brume constante.',
    lookLevelSkyLight: 'Couleur du ciel Forge',
    lookLevelSkyLightHint: 'Cartes Forge seulement : la couleur du ciel propre à la variante. Désactivée par défaut.',
    cameraOrbit: 'Vue orbitale',
    cameraOrbitHint: 'Tourne autour de l’action ou du point visé, gardée devant les murs · glisser : tourner, molette : se rapprocher ou s’éloigner',
    lookSharpening: 'Netteté',
    lookSharpeningHint: 'Le réglage de netteté du jeu (0 à 100, 60 par défaut dans le jeu) : l’accentuation appliquée après le lissage temporel.',
    lookHudOpacity: 'Opacité de l’interface',
    lookHudOpacityHint: 'Le réglage d’opacité de l’interface du jeu (0 à 200, 100 par défaut dans le jeu) : l’opacité de l’interface en première personne, de la liste des frags et du score. Les viseurs de lunette gardent la leur, comme dans le jeu. Au-delà de 100, chaque élément est multiplié, plafonné à l’opaque (200, le 1 du menu, rend la barre de bouclier opaque).',
    lookFeedBackground: 'Fond de la liste des frags',
    lookFeedBackgroundHint: 'Le mode de fond de la liste d’événements du jeu : quelles lignes de frags ont un fond. Les vôtres (défaut du jeu) : les lignes du joueur suivi. Toutes : chaque ligne. Aucune : pas de fond.',
    lookFeedBackgroundModes: { none: 'Aucune', yours: 'Les vôtres', all: 'Toutes' },
    lookFeedBackgroundOpacity: 'Opacité du fond de la liste',
    lookFeedBackgroundOpacityHint: 'L’opacité du fond de la liste d’événements du jeu (0 à 100, 50 par défaut dans le jeu) : l’opacité du fond derrière une ligne de frag.',
    lookUiBloom: 'Halo de l’interface',
    lookUiBloomHint: 'Le réglage de halo de l’interface du jeu (Jeu > Effets visuels de l’interface, activé par défaut) : la lueur que dessine l’élément de halo de la barre de bouclier.',
    lookFromHalo: 'Halo',
    lookFromHaloHint: 'Repris de vos réglages de Halo Infinite sur cet ordinateur. Modifiez-le ici pour le remplacer.',
    lookReticleOutlineThickness: 'Contour du réticule',
    lookReticleOutlineThicknessHint: 'Le réglage d’épaisseur du contour du réticule du jeu (0 à 200, 100 par défaut dans le jeu) : la largeur du contour sombre sous le réticule et ses marques de touche.',
    lookReticleOutlineOpacity: 'Opacité du contour du réticule',
    lookReticleOutlineOpacityHint: 'Le réglage d’opacité du contour du réticule du jeu (0 à 100, 60 par défaut dans le jeu) : l’opacité du contour sombre sous le réticule.',
    lookNavpointOpacity: 'Opacité des repères',
    lookNavpointOpacityHint: 'Le réglage d’opacité des repères de l’interface du jeu (0 à 1,0, 1,0 par défaut dans le jeu, 0,7 dans ce lecteur) : l’opacité des repères au-dessus du monde (socles d’armes et de bonus, objectifs, pings). Les noms des joueurs et l’interface gardent la leur.',
    lookAspect169: 'Verrou 16:9',
    lookAspect169Hint: 'Cadre la vue en 16:9 exactement, avec des bandes noires autour. Désactivé, la vue remplit son conteneur.',
    lookResolution: 'Résolution',
    lookResolutionHint: 'Dessine la vue à 1440 (1440p) ou 1080 (1080p) pixels de haut au plus, mise à l’échelle pour remplir la fenêtre, pour plus d’images par seconde sur un grand écran ; Native utilise la densité de l’écran. La vue suit la fenêtre dans tous les cas.',
    lookResolutionNative: 'Native',
    lookResolution1440p: '1440p',
    lookResolution1080p: '1080p',
    lookDiagnostics: 'Enregistrer les diagnostics',
    lookDiagnosticsHint: 'Écrit un rapport de chaque chargement 3D et de chaque blocage pendant un film (le processeur, le disque et la carte graphique de l’application chaque seconde pendant un enregistrement), dans les journaux du dossier de données. Pour le dépannage ; utilise un peu de processeur tant qu’il est actif.',
    lookDiagnosticsFromEnv: 'Activé par défaut sur cet ordinateur ({env}).',
    perfTitle: 'Performances',
    perfTitleHint: 'Interrupteurs de fluidité, du plus coûteux au moins coûteux. Tout activé donne le rendu complet ; en désactiver un économise son coût sur une machine modeste. Les coûts sont le temps GPU par image, mesuré sur Aquarius.',
    perf: {
      backFaces: { label: 'Faces arrière sombres', hint: 'Les faces arrière sombres de la structure de la carte, vues par les ouvertures et de l’extérieur. Environ 2 ms par image.' },
      shadows: { label: 'Ombres mobiles', hint: 'Les ombres suivent le film. Désactivées, elles restent comme elles étaient. Environ 0,7 ms par image.' },
      lightCones: { label: 'Cônes de lumière', hint: 'Les faisceaux visibles des lumières de la carte. Environ 0,5 ms par image.' },
      outline: { label: 'Contour d’équipe', hint: 'Le contour à la couleur de l’équipe autour des joueurs. Environ 0,1 ms par image.' },
      smaa: { label: 'Anticrénelage', hint: 'Lisse les bords crénelés (SMAA). Environ 0,1 ms par image.' },
      probeVolumes: { label: 'Reflets détaillés', hint: 'Les volumes de reflets du niveau mélangés par pixel, avec le Fresnel du jeu. Désactivés, chaque surface utilise son unique reflet. Coût non mesuré.' },
      labels: { label: 'Étiquettes de nom', hint: 'Les étiquettes de nom au-dessus des joueurs. Désactivé, aucune étiquette n’est affichée, y compris « Toutes les étiquettes de nom ». Coût non mesuré.' },
    },
    variantBuildAction: 'Générer les objets de la carte',
    variantBuilding: 'Génération des objets de la carte',
    variantBuildFailed: 'Les objets de la carte n’ont pas pu être générés',
  },
}
