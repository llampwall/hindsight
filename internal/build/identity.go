// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

// identity.go - what chunk_00 alone says about a match: the map it was played on, the module
// that map is drawn from, and the build key of the game that wrote the film.
//
// The decode reads these into its Report from the whole film; a host that registers a match
// reads them from the first chunk it holds. Both go through the same functions
// (resolveMapEntryFrom and Report.fillFromChunk0), so a build keyed by one is keyed identically
// by the other.

import (
	"fmt"
)

// Chunk0Identity is the part of a Report that chunk_00 gives: the fields the match summary
// (store.Match) records, and the inputs of the map mesh key and of the variant cache key.
type Chunk0Identity struct {
	// MapName is the map's display name (Report.MapName).
	MapName string
	// MapAssetID is the film's own map asset id (Report.MapAssetID).
	MapAssetID string
	// MapModule is the module the map is drawn from (Report.MapModule).
	MapModule string
	// Build is the film's build key, for example HI_1_13_0 (Report.Build).
	Build string
}

// Identity is the report's chunk_00 identity.
func (r Report) Identity() Chunk0Identity {
	return Chunk0Identity{MapName: r.MapName, MapAssetID: r.MapAssetID, MapModule: r.MapModule, Build: r.Build}
}

// fillFromChunk0 writes what chunk_00 names into the report: the map asset id and, when the
// report has no name yet, the map name (fillMapIdentity), and the film's build key.
func (r *Report) fillFromChunk0(in Input, chunk0 []byte) {
	fillMapIdentity(r, in, chunk0)
	r.Build = buildOfChunk0(chunk0)
}

// IdentityOfChunk0 resolves a film's identity from the decompressed bytes of its first chunk
// alone: it loads no other chunk and decodes nothing. For the same input it returns what Build
// reports for the same film (Report.Identity), error included: a map the film or the catalog
// cannot name is the same refusal, and matches refdata.ErrMapUnknown. in.ChunkDir is not read;
// in.MapName, in.MatchMap and in.ForgeMap steer the resolution as they do for a decode.
func IdentityOfChunk0(in Input, chunk0 []byte) (Chunk0Identity, error) {
	if len(chunk0) == 0 {
		return Chunk0Identity{}, fmt.Errorf("chunk_00 is empty")
	}
	entry, err := resolveMapEntryFrom(in, func() ([]byte, error) { return chunk0, nil })
	if err != nil {
		return Chunk0Identity{}, err
	}
	r := Report{MapName: in.MapName, MapModule: entry.Module}
	r.fillFromChunk0(in, chunk0)
	return r.Identity(), nil
}
