// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/ambience"
	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/audiomix"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/endmatchvoice"
	"github.com/llampwall/infinite-theater-3d/internal/eventsounds"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/footstepsounds"
	"github.com/llampwall/infinite-theater-3d/internal/reloadsounds"
	"github.com/llampwall/infinite-theater-3d/internal/uisounds"
	"github.com/llampwall/infinite-theater-3d/internal/vehiclesounds"
)

// announcerLanguages maps the viewer's language codes to the game's sound language folders.
var announcerLanguages = map[string]string{"en": "English(US)", "fr": "French(France)"}

// runBuildSounds extracts the multiplayer announcer's voice lines, the weapons' reload sounds,
// the Spartan's foot and movement sounds and the interface sounds (the pre-game countdown tick)
// and the maps' ambient beds from the installed game into the replay sound folder
// (soundsBuildDir), with the announcer.json, reloads.json, footsteps.json,
// ui.json and ambience.json manifests the server and the viewer read. The game stores them as
// Wwise Vorbis, which is repacked into the Ogg Vorbis files the viewer plays without decoding
// (internal/wwvorbis): no other program runs.
func runBuildSounds(args []string) error {
	fs := flag.NewFlagSet("build-sounds", flag.ContinueOnError)
	gameRoot := fs.String("game", "", "game deploy root; empty auto-detects it (Steam, Xbox)")
	dataDir := fs.String("data", "", dataDirHelp)
	lang := fs.String("lang", "en", "announcer language: en or fr (falls back to en when the game has no fr announcer)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	dir, err := dataDirFor(*dataDir)
	if err != nil {
		return err
	}
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	res, folder, err := buildAnnouncerSounds(context.Background(), *gameRoot, dir, *lang)
	if err != nil {
		return err
	}
	fmt.Printf("announcer (%s) built into %s: %d lines, %d files, %d bytes; %d names not in the game; %d lines skipped (media not installed) %v; %d old take files removed\n",
		filepath.Base(folder), soundsBuildDir(dir), len(res.Manifest.Lines), res.Files, res.Bytes, len(res.Missing), len(res.Skipped), res.Skipped, res.Removed)
	reloads, err := buildReloadSounds(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("reloads built into %s: %d weapons, %d files, %d bytes; %d old take files removed\n",
		soundsBuildDir(dir), len(reloads.Manifest.Weapons), reloads.Files, reloads.Bytes, reloads.Removed)
	footsteps, err := buildFootstepSounds(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("foot steps built into %s: %d surfaces, %d movement sounds, %d files, %d bytes; %d old take files removed; silent %v\n",
		soundsBuildDir(dir), len(footsteps.Manifest.Feet), len(footsteps.Manifest.Movement), footsteps.Files, footsteps.Bytes, footsteps.Removed, footsteps.Silent)
	ui, err := buildUISounds(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("interface sounds built into %s: %d files, %d bytes; missing %v\n", soundsBuildDir(dir), ui.Files, ui.Bytes, ui.Missing)
	beds, err := buildAmbienceSounds(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("ambience built into %s: %d maps, %d files, %d bytes; %d old take files removed; skipped %v\n",
		soundsBuildDir(dir), len(beds.Manifest.Maps), beds.Files, beds.Bytes, beds.Removed, beds.Skipped)
	events, err := buildEventSounds(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("event sounds built into %s: %d files, %d bytes; missing %v\n", soundsBuildDir(dir), events.Files, events.Bytes, events.Missing)
	voice, err := buildEndMatchVoice(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("end-of-match voice built into %s: %d files, %d bytes; missing %v\n", soundsBuildDir(dir), voice.Files, voice.Bytes, voice.Missing)
	vehicles, err := buildVehicleSounds(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("vehicle gun shots built into %s: %d guns, %d files, %d bytes; silent %v\n",
		soundsBuildDir(dir), len(vehicles.Manifest.Shots), vehicles.Files, vehicles.Bytes, vehicles.Silent)
	mix, err := buildAudioMix(context.Background(), *gameRoot, dir)
	if err != nil {
		return err
	}
	fmt.Printf("audio mix built into %s: %d buses\n", soundsBuildDir(dir), len(mix.Manifest.Buses))
	// Every extraction above has written its files and removed its stale takes: the folder is final.
	logSoundSetCheck(context.Background(), soundsBuildDir(dir))
	return nil
}

// buildAudioMix is the bus graph and Audio settings export both build-sounds and the server's
// sound job run (internal/audiomix): the init bank's buses and their bindings to the settings'
// game parameters, into the data directory's sound folder.
func buildAudioMix(ctx context.Context, gameRoot, dataDir string) (*audiomix.Result, error) {
	root, module, err := firstperson.ResolveModule(ctx, firstperson.Options{GameRoot: gameRoot})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	res, err := audiomix.Build(ctx, audiomix.Options{GameRoot: root, Module: module, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildVehicleSounds is the vehicle gun shot extraction both build-sounds and the server's sound
// job run: the hardcoded, individually-confirmed set of vehicle gun fire sounds
// (internal/vehiclesounds), into the data directory's sound folder.
func buildVehicleSounds(ctx context.Context, gameRoot, dataDir string) (*vehiclesounds.Result, error) {
	root, module, err := firstperson.ResolveModule(ctx, firstperson.Options{GameRoot: gameRoot})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	res, err := vehiclesounds.Build(ctx, vehiclesounds.Options{GameRoot: root, Module: module, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildEndMatchVoice is the end-of-match voice extraction both build-sounds and the server's
// sound job run: the one shipped line confirmed by duration against the installed game's
// English announcer catalog (internal/endmatchvoice), into the data directory's sound folder.
func buildEndMatchVoice(ctx context.Context, gameRoot, dataDir string) (*endmatchvoice.Result, error) {
	root, err := deployRootFor(gameRoot)
	if err != nil {
		return nil, err
	}
	res, err := endmatchvoice.Build(ctx, endmatchvoice.Options{GameRoot: root, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildEventSounds is the event sound extraction both build-sounds and the server's sound job
// run: the repair field, the weapon stand and drop sounds, and the skull/zone/bomb objective
// calls (internal/eventsounds), into the data directory's sound folder.
func buildEventSounds(ctx context.Context, gameRoot, dataDir string) (*eventsounds.Result, error) {
	root, err := deployRootFor(gameRoot)
	if err != nil {
		return nil, err
	}
	res, err := eventsounds.Build(ctx, eventsounds.Options{GameRoot: root, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildFootstepSounds is the foot step extraction both build-sounds and the server's sound job
// run: every Spartan foot and movement sound the game has, into the data directory's sound
// folder.
func buildFootstepSounds(ctx context.Context, gameRoot, dataDir string) (*footstepsounds.Result, error) {
	root, module, err := firstperson.ResolveModule(ctx, firstperson.Options{GameRoot: gameRoot})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	res, err := footstepsounds.Build(ctx, footstepsounds.Options{GameRoot: root, Module: module, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildUISounds is the interface sound extraction both build-sounds and the server's sound job
// run: the sounds the viewer plays outside the replay track (the pre-game countdown tick, the
// followed Spartan's shield alarms).
func buildUISounds(ctx context.Context, gameRoot, dataDir string) (*uisounds.Result, error) {
	root, err := deployRootFor(gameRoot)
	if err != nil {
		return nil, err
	}
	res, err := uisounds.Build(ctx, uisounds.Options{DeployRoot: root, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildAmbienceSounds is the ambience extraction both build-sounds and the server's sound job
// run: every multiplayer map's main ambient bed, into the data directory's sound folder.
func buildAmbienceSounds(ctx context.Context, gameRoot, dataDir string) (*ambience.Result, error) {
	root, err := deployRootFor(gameRoot)
	if err != nil {
		return nil, err
	}
	res, err := ambience.Build(ctx, ambience.Options{GameRoot: root, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildReloadSounds is the reload extraction both build-sounds and the server's sound job run:
// every weapon's third-person reload sounds, into the data directory's sound folder.
func buildReloadSounds(ctx context.Context, gameRoot, dataDir string) (*reloadsounds.Result, error) {
	root, module, err := firstperson.ResolveModule(ctx, firstperson.Options{GameRoot: gameRoot})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	res, err := reloadsounds.Build(ctx, reloadsounds.Options{GameRoot: root, Module: module, OutDir: soundsBuildDir(dataDir)})
	if err != nil {
		return nil, fmt.Errorf("build-sounds: %w", err)
	}
	return res, nil
}

// buildAnnouncerSounds is the announcer extraction both build-sounds and the server's announcer
// job run: it resolves the game's announcer folder for lang, and extracts every line the viewer
// calls into the data directory's sound folder. It returns the game folder read.
func buildAnnouncerSounds(ctx context.Context, gameRoot, dataDir, lang string) (*announcer.ExtractResult, string, error) {
	root, err := deployRootFor(gameRoot)
	if err != nil {
		return nil, "", err
	}
	code, folder, err := announcerFolder(ctx, root, lang)
	if err != nil {
		return nil, "", err
	}
	catalog, err := announcer.Discover(ctx, root, folder)
	if err != nil {
		return nil, "", fmt.Errorf("build-sounds: %w", err)
	}
	res, err := announcer.Extract(ctx, catalog, announcer.ExtractOptions{
		Names: announcer.CallNames(build.MedalNames()), OutDir: soundsBuildDir(dataDir),
		Language: code, GameLanguage: filepath.Base(folder),
	})
	if err != nil {
		return nil, "", fmt.Errorf("build-sounds: %w", err)
	}
	return res, folder, nil
}

// deployRootFor returns the game's deploy root: the flag, or the detected install.
func deployRootFor(flagValue string) (string, error) {
	if flagValue != "" {
		return flagValue, nil
	}
	root, err := himap.DeployRoot()
	if err != nil {
		return "", fmt.Errorf("build-sounds: game install: %w", err)
	}
	return root, nil
}

// announcerFolder returns the language code and the game's sound folder to read: lang's own
// folder when the install holds an announcer package there. Otherwise the install does not have
// lang's announcer (or, when lang is "en" and English isn't installed at all, the plain
// hard-coded path the CLI used to always ask for) — announcer.DiscoverLanguage picks whichever
// language folder under the game's sound root does have one, and that is used instead, logging
// the choice.
func announcerFolder(ctx context.Context, deployRoot, lang string) (string, string, error) {
	name, ok := announcerLanguages[lang]
	if !ok {
		return "", "", fmt.Errorf("build-sounds: --lang %q: want en or fr", lang)
	}
	soundRoot := announcer.SoundRoot(deployRoot)
	// The game's own language setting wins when the install says it (Steam's app manifest);
	// otherwise the requested language. Either is read only when its folder holds the base
	// announcer package: a folder with only some sibling packages cannot voice most lines.
	preferred := announcer.SteamLanguageFolder(deployRoot)
	if preferred == "" {
		preferred = name
	}
	folder := filepath.Join(soundRoot, preferred)
	if announcer.HasMainPackage(folder) {
		return languageCode(preferred), folder, nil
	}
	found, dir, err := announcer.DiscoverLanguage(ctx, soundRoot, preferred)
	if err != nil {
		return "", "", fmt.Errorf("build-sounds: %w", err)
	}
	if found != name {
		slog.Info("the requested announcer language isn't installed; using the installed language instead", "requested", name, "language", found, "folder", dir)
	}
	return languageCode(found), dir, nil
}

// languageCode returns the viewer-facing language code of a game language folder name: the code
// announcerLanguages already maps it from ("en", "fr"), or, for an install with a language this
// build has no two-letter code for, a code derived from the folder's own name ("Spanish(Spain)"
// -> "spanish") so the manifest still names a real language rather than guessing en or fr.
func languageCode(folderName string) string {
	for code, name := range announcerLanguages {
		if name == folderName {
			return code
		}
	}
	if i := strings.IndexByte(folderName, '('); i > 0 {
		return strings.ToLower(folderName[:i])
	}
	return strings.ToLower(folderName)
}
