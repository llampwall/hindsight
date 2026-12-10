// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package haloapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path"
	"path/filepath"
	"strings"
)

// GameVariantManifest is a published game variant's discovery document (a UGC game variant's
// or, via EngineGameVariantManifest, its linked engine game variant's): the asset id and
// version the service confirms, its blob prefix, every file it lists (Paths, in the manifest's
// order), and the document's raw JSON bytes exactly as the service returned them (Raw). Raw is
// set whenever the request itself succeeded, even when a later check (identity, version, no
// files) turns the call into an error, so a caller that only wants to archive the document can
// still do so from a returned error.
type GameVariantManifest struct {
	AssetID string
	Version string
	Prefix  string
	Paths   []string
	Raw     []byte
}

// GameVariantFiles are a published game variant's downloaded files (the mode's settings, or an
// engine game variant's), as its manifest lists them, minus any media file (which it skips).
type GameVariantFiles struct {
	AssetID string
	Version string
	Prefix  string
	// Paths holds every listed file's relative path the download kept, in the manifest's
	// order (media paths excluded; see Skipped for those).
	Paths []string
	// Files holds each kept file's bytes by its relative path.
	Files map[string][]byte
	// Skipped holds the relative path of every listed file the download did not fetch
	// because it is a media file (image or video).
	Skipped []string
}

// maxGameVariantFiles and maxGameVariantBytes bound a single download (the files it keeps;
// skipped media does not count), so a strange asset cannot fill the disk.
const (
	maxGameVariantFiles = 32
	maxGameVariantBytes = 16 << 20
)

// gameVariantMediaExts are the file extensions a game variant download treats as media
// (screenshots, thumbnails, preview clips) and never downloads: a published game variant's
// manifest can list these beside its settings file, and they are not needed to replay or
// build from the match. A real ranked UGC game variant has been seen listing only these.
var gameVariantMediaExts = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true, ".bmp": true,
	".mp4": true, ".webm": true,
}

func isGameVariantMedia(p string) bool {
	return gameVariantMediaExts[strings.ToLower(path.Ext(p))]
}

// isEngineGameVariantKept is the engine game variant download's keep rule: only a file at the
// asset's root (no "/" in its relative path) whose extension is .bin or .txt. A real engine
// game variant has been seen listing, beside its settings (<Mode>.bin, <Mode>_guid.txt), 18
// per-language localization files (<Mode>.<lang>) and 18
// CustomGamesUIMarkup/<Mode>_CustomGamesUIMarkup_<lang>.bin files under a subfolder: neither
// is needed to replay or build from the match, and together they put a real asset over the
// 32-file / 16 MiB limits that apply to what is kept.
func isEngineGameVariantKept(p string) bool {
	if strings.Contains(p, "/") {
		return false
	}
	switch strings.ToLower(path.Ext(p)) {
	case ".bin", ".txt":
		return true
	default:
		return false
	}
}

// gameVariantManifest reads a published asset's discovery document from the given collection
// (kindMode for a UGC game variant, kindEngine for an engine game variant):
// {Discovery}/{kind}/{id}[/versions/{version}]. It applies the same identity and version
// mismatch checks MapFiles does, and reports an asset with no files or no blob prefix as
// unavailable — but Raw is filled in first, so a caller can still store the raw document on
// any of these errors (only a request or decode failure leaves Raw nil).
func (c *Client) gameVariantManifest(ctx context.Context, kind, id, version string) (GameVariantManifest, error) {
	var a struct {
		AssetID string `json:"AssetId"`
		Version string `json:"VersionId"`
		Files   struct {
			Prefix string   `json:"Prefix"`
			Paths  []string `json:"FileRelativePaths"`
		} `json:"Files"`
	}
	endpoint := c.endpoints.Discovery + "/" + kind + "/" + segment(id)
	if version != "" {
		endpoint += "/versions/" + segment(version)
	}
	raw, err := c.json(ctx, endpoint, &a)
	if err != nil {
		return GameVariantManifest{}, err
	}
	out := GameVariantManifest{AssetID: a.AssetID, Version: a.Version, Prefix: a.Files.Prefix, Paths: a.Files.Paths, Raw: raw}
	if a.AssetID != "" && !strings.EqualFold(a.AssetID, id) {
		return out, errors.New("game variant asset identity mismatch")
	}
	if version != "" && a.Version != "" && !strings.EqualFold(a.Version, version) {
		return out, errors.New("game variant asset version mismatch")
	}
	if len(a.Files.Paths) == 0 || a.Files.Prefix == "" {
		return out, errors.New("game variant unavailable")
	}
	return out, nil
}

// GameVariantManifest reads a published UGC game variant's discovery document (the mode's
// settings asset referenced by a match's MatchInfo.UgcGameVariant): the same collection
// ModeName already requests (names.go's kindMode, confirmed by client_test.go's
// "/hi/ugcGameVariants/g1/..." fixture path).
func (c *Client) GameVariantManifest(ctx context.Context, id, version string) (GameVariantManifest, error) {
	return c.gameVariantManifest(ctx, kindMode, id, version)
}

// EngineGameVariantManifest reads a published engine game variant's discovery document, at
// {Discovery}/engineGameVariants/{id}/versions/{version} (names.go's kindEngine). A UGC game
// variant's discovery document links to its engine game variant (EngineGameVariantLink); see
// EngineGameVariantLink.
func (c *Client) EngineGameVariantManifest(ctx context.Context, id, version string) (GameVariantManifest, error) {
	return c.gameVariantManifest(ctx, kindEngine, id, version)
}

// EngineGameVariantLink reads a UGC game variant discovery document's link to its engine game
// variant (the field is EngineGameVariantLink, carrying AssetId and VersionId, the same shape
// as every other discovery link this package reads, e.g. import.go's MapLink). It returns
// empty strings when the document has no such link or cannot be parsed: the caller skips the
// engine game variant fetch in that case rather than treating it as an error.
func EngineGameVariantLink(raw []byte) (id, version string) {
	var d struct {
		Link struct {
			ID      string `json:"AssetId"`
			Version string `json:"VersionId"`
		} `json:"EngineGameVariantLink"`
	}
	if json.Unmarshal(raw, &d) != nil {
		return "", ""
	}
	return d.Link.ID, d.Link.Version
}

// gameVariantPathSafe says whether a manifest path may be fetched and stored: non-empty, local
// (no absolute path, no ".." in it), no backslash, colon or NUL. The manifest is published by
// another player, and the path later names a file on disk.
func gameVariantPathSafe(p string) bool {
	return p != "" && filepath.IsLocal(p) && !strings.Contains(p, "..") && !strings.ContainsAny(p, "\\:\x00")
}

// gameVariantFilesFrom downloads an already-read manifest's files from its blob prefix,
// unauthenticated, as MapFiles does — skipping any path keep rejects into Skipped instead. The
// file-count and byte-size limits apply only to the files it keeps: paths it skips never count
// against them.
func (c *Client) gameVariantFilesFrom(ctx context.Context, m GameVariantManifest, keep func(string) bool) (GameVariantFiles, error) {
	out := GameVariantFiles{AssetID: m.AssetID, Version: m.Version, Prefix: m.Prefix, Files: make(map[string][]byte)}
	var kept []string
	for _, p := range m.Paths {
		if !gameVariantPathSafe(p) {
			slog.Warn("game variant file refused: unsafe path in the manifest", "asset", m.AssetID, "path", p)
			out.Skipped = append(out.Skipped, p)
			continue
		}
		if !keep(p) {
			out.Skipped = append(out.Skipped, p)
			continue
		}
		kept = append(kept, p)
	}
	total := 0
	for i, p := range kept {
		if i >= maxGameVariantFiles {
			return GameVariantFiles{}, gameVariantTooLargeError(i, total, kept[i:])
		}
		data, err := c.get(ctx, blobURL(m.Prefix, p), false)
		if err != nil {
			return GameVariantFiles{}, err
		}
		total += len(data)
		if total > maxGameVariantBytes {
			return GameVariantFiles{}, gameVariantTooLargeError(i+1, total, kept[i+1:])
		}
		out.Files[p] = data
		out.Paths = append(out.Paths, p)
	}
	return out, nil
}

// GameVariantFilesFrom downloads an already-read UGC game variant manifest's non-media files
// (isGameVariantMedia decides what counts as media; everything else is kept).
func (c *Client) GameVariantFilesFrom(ctx context.Context, m GameVariantManifest) (GameVariantFiles, error) {
	return c.gameVariantFilesFrom(ctx, m, func(p string) bool { return !isGameVariantMedia(p) })
}

// EngineGameVariantFilesFrom downloads an already-read engine game variant manifest's files,
// keeping only a root file (no "/" in its path) with a .bin or .txt extension
// (isEngineGameVariantKept); everything else (localization files, anything under a subfolder)
// is skipped.
func (c *Client) EngineGameVariantFilesFrom(ctx context.Context, m GameVariantManifest) (GameVariantFiles, error) {
	return c.gameVariantFilesFrom(ctx, m, isEngineGameVariantKept)
}

// GameVariantFiles reads a published UGC game variant's manifest (GameVariantManifest) and
// downloads its non-media files (GameVariantFilesFrom).
func (c *Client) GameVariantFiles(ctx context.Context, id, version string) (GameVariantFiles, error) {
	m, err := c.GameVariantManifest(ctx, id, version)
	if err != nil {
		return GameVariantFiles{}, err
	}
	return c.GameVariantFilesFrom(ctx, m)
}

// gameVariantTooLargeError names the cause of a kept-files limit the way its hit should be
// diagnosed: how many files were kept so far, their total size, and the next paths waiting (so
// a strange asset's shape is visible without re-fetching it).
func gameVariantTooLargeError(count, totalBytes int, next []string) error {
	const previewCount = 3
	preview := next
	if len(preview) > previewCount {
		preview = preview[:previewCount]
	}
	return fmt.Errorf("game variant files too large: %d files, %.1f MiB so far, next %s", count, float64(totalBytes)/(1<<20), strings.Join(preview, ", "))
}
