// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, the one helper of The Library's labels.go
// (infinite-library 85a64c2) the ported readers need.
package library

import "github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"

// HashName returns the StringID of a label text: the murmur3 hash of the text, as the game computes it.
func HashName(text string) uint32 { return uint32(mapvar.LabelHash(text)) }
