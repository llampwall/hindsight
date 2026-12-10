// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package theater

import "github.com/llampwall/infinite-theater-3d/internal/hostserver"

// ErrBuilding is the refusal of RemoveMatch and RemoveMap while a build that reads the files to
// remove is running, in this process or in another one that shares the data folder. Nothing was
// removed; ask again when the build is over.
var ErrBuilding = hostserver.ErrBuilding

// Usage is the room Config.DataDir takes, in bytes, told apart by what holds it.
type Usage struct {
	// Libraries is the one-time libraries (weapons, first-person view, armor pieces, icons,
	// sounds, backdrop, the coatings export). They are never removed by this package.
	Libraries int64
	// Maps has one entry per map that has a built file or a registered match, sorted by key.
	Maps []MapUsage
	// Other is everything else under the folder: definitions shared by every registration,
	// files no registered match or built map owns, temporary files.
	Other int64
}

// MapUsage is one map's share of the folder.
type MapUsage struct {
	// MapKey names the map in the scene's folder; RemoveMap takes it.
	MapKey string
	// Bytes is the whole share: the map's files, its registered matches' folders and the shared
	// cache files of their layers.
	Bytes int64
	// MapBytes is the map's own files, every quality.
	MapBytes int64
	// LayerBytes is the map object layers of the map's matches, every quality: their shared
	// cache files and the copies in the match folders. It is part of Bytes.
	LayerBytes int64
	// MatchIDs are the registered matches of the map, sorted.
	MatchIDs []string
}

// Usage measures Config.DataDir. It reads the folder and changes nothing.
func (h *Host) Usage() (Usage, error) {
	u, err := h.s.Usage()
	if err != nil {
		return Usage{}, err
	}
	out := Usage{Libraries: u.Libraries, Other: u.Other}
	for _, m := range u.Maps {
		out.Maps = append(out.Maps, MapUsage(m))
	}
	return out, nil
}

// RemoveMatch removes a registered match: its folder (the data Register stored and the layer
// copies in it) and the shared cache files of its layers that no other match of the map reads.
// Its map stays. Afterwards the match reads StateAbsent until it is registered again. A match
// that is not there frees 0 and is no error. ErrBuilding when the match's layer or its map is
// being built, with nothing removed; the match's queued builds are taken out of the queue.
func (h *Host) RemoveMatch(matchID string) (freed int64, err error) { return h.s.RemoveMatch(matchID) }

// RemoveMap removes a map's built files, every quality, and the layers built for its registered
// matches, then leaves the matches registered, so the map builds again when a match asks. A map
// that is not there frees 0 and is no error. ErrBuilding when the map or one of its matches'
// layers is being built, with nothing removed; their queued builds are taken out of the queue.
func (h *Host) RemoveMap(mapKey string) (freed int64, err error) { return h.s.RemoveMap(mapKey) }
