// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package store

// matchesdir.go — where the match store is: the --matches flag, then IT3D_MATCHES_DIR, then the
// folder saved in the app's Match storage panel (<data>\settings.json), then <data>\matches.
// Nothing configured, the store sits in the data directory exactly as before.

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// MatchesDirEnv is the environment variable that places the match store outside the data
// directory.
const MatchesDirEnv = "IT3D_MATCHES_DIR"

// SettingsFileName is the app's saved settings in the data directory.
const SettingsFileName = "settings.json"

// Where the match store's location came from.
const (
	SourceFlag    = "flag"
	SourceEnv     = "env"
	SourceSetting = "setting"
	SourceDefault = "default"
)

// ErrStoreUnavailable is a write into a match store whose folder is not there (a saved folder on
// a drive that is not connected).
var ErrStoreUnavailable = errors.New("match store folder not available")

// Settings is the app's saved settings (<data>\settings.json).
type Settings struct {
	// MatchesDir is the match store chosen in the app ("" for the default).
	MatchesDir string `json:"matchesDir,omitempty"`
}

// ReadSettings reads <dataDir>\settings.json; a missing file is the zero Settings.
func ReadSettings(dataDir string) (Settings, error) {
	var s Settings
	raw, err := os.ReadFile(filepath.Join(dataDir, SettingsFileName)) //nolint:gosec // data dir
	if err != nil {
		if os.IsNotExist(err) {
			return s, nil
		}
		return s, err
	}
	if err := json.Unmarshal(raw, &s); err != nil {
		return s, fmt.Errorf("%s: %w", SettingsFileName, err)
	}
	return s, nil
}

// WriteSettings writes <dataDir>\settings.json atomically, keeping any key it does not know.
func WriteSettings(dataDir string, s Settings) error {
	all := map[string]any{}
	if raw, err := os.ReadFile(filepath.Join(dataDir, SettingsFileName)); err == nil { //nolint:gosec // data dir
		_ = json.Unmarshal(raw, &all)
	}
	if s.MatchesDir == "" {
		delete(all, "matchesDir")
	} else {
		all["matchesDir"] = s.MatchesDir
	}
	raw, err := json.MarshalIndent(all, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileOwn(filepath.Join(dataDir, SettingsFileName), append(raw, '\n'))
}

// DefaultMatchesDir is the match store when nothing configures it: <dataDir>\matches.
func DefaultMatchesDir(dataDir string) string { return filepath.Join(dataDir, "matches") }

// MatchesLocation is the resolved match store.
type MatchesLocation struct {
	Dir string
	// Source is SourceFlag, SourceEnv, SourceSetting or SourceDefault.
	Source string
	// Unavailable: the saved folder (SourceSetting) does not exist now, for example on a drive
	// that is not connected. It is never created or replaced by another folder: the app says so
	// and offers Retry or another folder.
	Unavailable bool
}

// Fixed says the location is set from outside the app (the flag or the variable), so the app
// cannot change it.
func (l MatchesLocation) Fixed() bool { return l.Source == SourceFlag || l.Source == SourceEnv }

// LocateMatchesDir resolves the match store: flagVal (the --matches flag), then
// IT3D_MATCHES_DIR, then the saved setting, then DefaultMatchesDir(dataDir).
//
// A folder from the flag or the variable that is absent is created when its parent exists; a
// missing parent (an unplugged drive, a mistyped path) is an error naming the path and where it
// came from, never a silent fall back to the default, which would split the store in two. A
// saved folder that is absent is reported Unavailable, never created.
func LocateMatchesDir(flagVal, dataDir string) (MatchesLocation, error) {
	if flagVal != "" {
		dir, err := ensureConfiguredDir(flagVal, "--matches")
		return MatchesLocation{Dir: dir, Source: SourceFlag}, err
	}
	if env := os.Getenv(MatchesDirEnv); env != "" {
		dir, err := ensureConfiguredDir(env, MatchesDirEnv)
		return MatchesLocation{Dir: dir, Source: SourceEnv}, err
	}
	if dataDir == "" {
		return MatchesLocation{}, fmt.Errorf("data directory is required")
	}
	s, err := ReadSettings(dataDir)
	if err != nil {
		return MatchesLocation{}, err
	}
	if s.MatchesDir != "" {
		dir := filepath.Clean(s.MatchesDir)
		info, err := os.Stat(dir)
		if err == nil && !info.IsDir() {
			return MatchesLocation{}, fmt.Errorf("match store %s (saved in Match storage) is a file, not a folder", dir)
		}
		return MatchesLocation{Dir: dir, Source: SourceSetting, Unavailable: err != nil}, nil
	}
	return MatchesLocation{Dir: DefaultMatchesDir(dataDir), Source: SourceDefault}, nil
}

// ResolveMatchesDir is LocateMatchesDir for a command that needs the store now: a saved folder
// that is not available is an error naming it.
func ResolveMatchesDir(flagVal, dataDir string) (string, error) {
	loc, err := LocateMatchesDir(flagVal, dataDir)
	if err != nil {
		return "", err
	}
	if loc.Unavailable {
		return "", fmt.Errorf("match store %s (saved in Match storage) is not available: connect its drive, or choose another folder in the app (File, Match storage)", loc.Dir)
	}
	return loc.Dir, nil
}

// ensureConfiguredDir checks a folder named by the flag or the variable (from), creating it
// when only the folder itself is missing.
func ensureConfiguredDir(dir, from string) (string, error) {
	dir = filepath.Clean(dir)
	if info, err := os.Stat(dir); err == nil {
		if !info.IsDir() {
			return "", fmt.Errorf("match store %s (set by %s) is a file, not a folder", dir, from)
		}
		return dir, nil
	}
	parent := filepath.Dir(dir)
	if info, err := os.Stat(parent); err != nil || !info.IsDir() {
		return "", fmt.Errorf("match store %s (set by %s) cannot be used: its parent folder %s does not exist; "+
			"connect the drive or fix %s (unset it to use the data directory's matches folder)", dir, from, parent, from)
	}
	if err := os.Mkdir(dir, 0o755); err != nil && !os.IsExist(err) {
		return "", fmt.Errorf("create match store %s (set by %s): %w", dir, from, err)
	}
	return dir, nil
}
