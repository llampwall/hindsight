// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, fix/own-sbsp): ported from The Library's copy of this package
// (sbsp_layout.go), trimmed to the fields this copy reads. It replaces the embedded sbsp.xml.
//
// sbsp_layout.go: the own table of the `sbsp` (scenario structure BSP) fields the structure reader
// reads. It holds only what the reader needs: the size of the root struct, the offset of every
// tag-block field of the root struct (the reader matches them by rank against the tag's own
// struct table, sbsp.go), our name for the tag-block fields it reads and the size of their
// records, and the offset of the world bounds.
//
// SOURCE. The game's own container tables: each sbsp's struct table names every tag-block field
// of its root block by offset (rootBlockRefs), and its data blocks give the root block's size and
// each block's record size (sbsp_digest_gamefiles_test.go checks the table against every installed
// sbsp). The world bounds are three (min, max) pairs of f32 between the sixth and seventh tag-block
// fields; every installed sbsp reads them there (TestSbspReaderDigests records them).
package himap

// sbspRootSize is the size of the sbsp root struct: the root block of every installed sbsp.
const sbspRootSize = 9496

// Our names for the root tag-block fields the reader resolves.
const (
	// instancesBlockName: the placed instances of instanced geometry (instances.go), records of
	// instanceStride bytes.
	instancesBlockName = "instanced geometry instances"
	// physicsBlockName: the placed collision instances, records of 192 bytes.
	physicsBlockName = "instanced physics instances"
)

// sbspBlockField is one tag-block field of the sbsp root struct: our name for it ("" for a field
// the reader does not read, listed for its rank), its offset, and the size of one record of its
// block (0 when not read).
type sbspBlockField struct {
	name       string
	off        int
	recordSize int
}

// sbspRootBlocks lists every tag-block field of the sbsp root struct, in offset order (each
// field is 20 bytes: a 16-byte pointer and a u32 count).
var sbspRootBlocks = []sbspBlockField{
	{off: 0x088}, {off: 0x09C}, {off: 0x0B0}, {off: 0x0C4}, {off: 0x0D8}, {off: 0x0EC},
	{off: 0x118}, {off: 0x12C}, {off: 0x140}, {off: 0x154}, {off: 0x168}, {off: 0x17C}, {off: 0x190},
	{name: instancesBlockName, off: 0x1A4, recordSize: 320},
	{off: 0x1C4},
	{name: physicsBlockName, off: 0x1E4, recordSize: 192},
	{off: 0x214}, {off: 0x228}, {off: 0x23C}, {off: 0x250}, {off: 0x264}, {off: 0x278}, {off: 0x28C},
	{off: 0x2AC}, {off: 0x2C0}, {off: 0x2D4}, {off: 0x2E8}, {off: 0x2FC}, {off: 0x310}, {off: 0x324},
	{off: 0x338}, {off: 0x360}, {off: 0x374}, {off: 0x39C}, {off: 0x3B4},
	{off: 0x2488}, {off: 0x24A8}, {off: 0x24C8}, {off: 0x24E8}, {off: 0x24FC},
}

// sbspWorldBoundsOff is the offset of the world bounds in the root struct: x, y, z, each a
// (min, max) pair of f32, 24 bytes in all (Bounds).
const (
	sbspWorldBoundsOff  = 0x100
	sbspWorldBoundsSize = 24
)

// sbspBlockRank returns the rank of the root tag-block field named name, -1 when the table has
// none.
func sbspBlockRank(name string) int {
	for i, f := range sbspRootBlocks {
		if f.name == name {
			return i
		}
	}
	return -1
}

// sbspBlockName returns our name for the root tag-block field of rank r, "" when the reader does
// not read it or r is outside the table.
func sbspBlockName(r int) string {
	if r < 0 || r >= len(sbspRootBlocks) {
		return ""
	}
	return sbspRootBlocks[r].name
}
