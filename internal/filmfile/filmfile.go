// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package filmfile reads and writes the single-file Halo Infinite theater film (`.film`).
//
// What a `.film` is (the Library's film-format research, CONFIRMED there on a real
// plain film against a service film): the service film's chunks, unwrapped and back to back.
// The Header chunk (chunk_00.bin, 0x1E1B80 bytes, the same layout as the service header) sits at
// offset 0; every data chunk follows with no table and no per-chunk prefix, each a clear packet
// stream ending on a CHUNK_END packet (type 7, size 0), the final chunk opening with a type-9
// packet; a 16-byte type-7 end marker whose size field holds its own file offset closes the file.
// The service stores the same chunks zlib-compressed on its CDN; the match store keeps them
// inflated, so a stored chunk is byte for byte a `.film` chunk.
//
// What the plain container does not carry and a stored service match has: the manifest (chunk
// types and the service's own start_ms, which differ from the packet-derived ones by a few ms on
// the final chunk), the match id, the stats (game variant, players, teams), the map variant
// (`map.mvar`, needed for a Forge map) and the map/mode pair. A plain film's header also leaves
// the map and mode asset ids zero (the service's header fills them), so a plain film's map comes
// from its file name or from the user.
//
// Export format (the smallest extension that keeps every real plain `.film` readable): the plain
// container exactly as above, followed after the end marker by an optional extras trailer. Every
// reader of the plain layout stops at the end marker, so a trailer is invisible to it, and a plain
// file has no trailer. The trailer is:
//
//	magic "HSFILMX1" | u32 count | count × (u16 name length | name | u32 data length | data)
//
// (little endian). Its entry ChunkTableName holds the exact chunk list (index, type, start_ms,
// size) so a header chunk of any size and the service's own start_ms survive the round trip;
// every other entry is a store file carried verbatim (manifest.json, stats.json, map.mvar, ...,
// and a file inside a carried store folder under its slash path, customization/<xuid>.json).
package filmfile

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

// HeaderSize is the fixed size of the Header chunk (chunk_00.bin), the writer's in-memory header
// image (exe 0x1E1B80).
const HeaderSize = 0x1E1B80

const (
	packetHeaderSize   = 16
	packetTypeChunkEnd = 7
	packetTypeFinal    = 9

	// Manifest chunk types, as the service manifest writes them.
	ChunkTypeHeader      = 1
	ChunkTypeReplication = 2
	ChunkTypeFinal       = 3
)

// trailerMagic opens the extras trailer after the end marker.
const trailerMagic = "HSFILMX1"

// trailerEntryMin is the smallest size of one trailer entry: u16 name length, empty name, u32
// data length, empty data.
const trailerEntryMin = 2 + 4

// ChunkTableName is the trailer entry holding the exact chunk list (JSON, ChunkTable).
const ChunkTableName = "chunks.json"

// Chunk is one chunk of the film.
type Chunk struct {
	Index   int
	Type    int
	StartMS int
	Packets int
	// Complete is false for a data chunk that ends without its CHUNK_END (a `.temp`'s last).
	Complete bool
	Data     []byte
}

// Film is a split film.
type Film struct {
	Chunks []Chunk
	// EndMarker is true when the file closed with the type-7 end marker (a finished `.film`).
	EndMarker bool
	// TornBytes counts trailing bytes that were not a whole packet (dropped).
	TornBytes int
	// FirstTS and LastTS are the first and last packet timestamps in microseconds.
	FirstTS, LastTS uint64
	// Extras are the trailer's files by name (nil for a plain plain film). ChunkTableName is
	// consumed by the split and not listed here.
	Extras map[string][]byte
}

// DurationMS is the span from the first to the last data packet.
func (f Film) DurationMS() int {
	if f.LastTS < f.FirstTS {
		return 0
	}
	return int((f.LastTS - f.FirstTS) / 1000)
}

// ErrTooShort is returned for a file shorter than the Header chunk.
var ErrTooShort = errors.New("filmfile: file shorter than the header chunk")

// ErrNotFilm is returned when the bytes after the header are not a packet stream.
var ErrNotFilm = errors.New("filmfile: not a theater film")

// Split cuts a plain `.film` or `.temp` into its chunks. The end marker is stripped; a trailing
// chunk without CHUNK_END is kept (Complete false); a torn final packet is dropped. A trailer is
// not read (Decode reads it).
func Split(data []byte) (Film, error) {
	f, _ := split(data)
	if len(data) < HeaderSize {
		return Film{}, ErrTooShort
	}
	return f, nil
}

// split is Split that also returns the offset just past the end marker (0 when there is none).
func split(data []byte) (Film, int) {
	if len(data) < HeaderSize {
		return Film{}, 0
	}
	f := Film{Chunks: []Chunk{{Index: 0, Type: ChunkTypeHeader, Complete: true, Data: data[:HeaderSize]}}}
	off := HeaderSize
	start, packets := off, 0
	var chunkFirstTS uint64
	var firstType int
	after := 0
	cut := func(end int, complete bool) {
		typ := ChunkTypeReplication
		if firstType == packetTypeFinal {
			typ = ChunkTypeFinal
		}
		startMS := 0
		if chunkFirstTS >= f.FirstTS {
			startMS = int((chunkFirstTS - f.FirstTS) / 1000)
		}
		f.Chunks = append(f.Chunks, Chunk{
			Index: len(f.Chunks), Type: typ, StartMS: startMS, Packets: packets,
			Complete: complete, Data: data[start:end],
		})
		start, packets = end, 0
	}
	for off+packetHeaderSize <= len(data) {
		typ := int(binary.LittleEndian.Uint16(data[off:]))
		size := int(binary.LittleEndian.Uint32(data[off+4:]))
		ts := binary.LittleEndian.Uint64(data[off+8:])
		if typ == packetTypeChunkEnd && size != 0 {
			// End marker: its size field is its own file offset. Stop; never a chunk.
			f.EndMarker = size == off
			if f.EndMarker {
				after = off + packetHeaderSize
			}
			break
		}
		if off+packetHeaderSize+size > len(data) {
			break // torn packet
		}
		if size == 0 && typ != packetTypeChunkEnd {
			break // degenerate header: not a packet stream
		}
		if packets == 0 {
			chunkFirstTS, firstType = ts, typ
			if f.FirstTS == 0 {
				f.FirstTS = ts
			}
		}
		f.LastTS = ts
		packets++
		off += packetHeaderSize + size
		if typ == packetTypeChunkEnd {
			cut(off, true)
		}
	}
	if packets > 0 {
		cut(off, false)
	}
	if !f.EndMarker {
		f.TornBytes = len(data) - off
	}
	return f, after
}

// TableEntry is one chunk of the trailer's chunk table.
type TableEntry struct {
	Index     int   `json:"index"`
	ChunkType int   `json:"chunk_type"`
	StartMS   int   `json:"start_ms"`
	SizeBytes int64 `json:"size_bytes"`
}

// ChunkTable is the trailer's chunk list, in the service manifest's shape.
type ChunkTable struct {
	Chunks []TableEntry `json:"chunks"`
}

// Decode reads a whole `.film` (or `.temp`): a plain film is split by its packets; a film with a
// trailer is cut by the trailer's chunk table, so its chunks come back byte for byte as written.
func Decode(data []byte) (Film, error) {
	if len(data) < HeaderSize {
		// A trailer-carrying film may have a short header chunk: look for a trailer first.
		if f, ok, err := decodeWithTrailer(data); ok || err != nil {
			return f, err
		}
		return Film{}, ErrTooShort
	}
	if f, ok, err := decodeWithTrailer(data); ok || err != nil {
		return f, err
	}
	f, _ := split(data)
	if len(f.Chunks) < 2 {
		return Film{}, ErrNotFilm
	}
	return f, nil
}

// decodeWithTrailer finds the trailer through the end marker a Write puts before it: the
// marker's size field is its own offset, and the trailer starts right after it. ok is false when
// the file has no trailer (a plain film).
func decodeWithTrailer(data []byte) (Film, bool, error) {
	// The first magic whose 16 preceding bytes are an end marker naming its own offset (the
	// magic may also occur inside a carried file, after the real one).
	at, m := -1, 0
	for from := 0; ; {
		i := bytes.Index(data[from:], []byte(trailerMagic))
		if i < 0 {
			return Film{}, false, nil
		}
		i += from
		if i >= packetHeaderSize {
			mk := i - packetHeaderSize
			if binary.LittleEndian.Uint16(data[mk:]) == packetTypeChunkEnd && int(binary.LittleEndian.Uint32(data[mk+4:])) == mk {
				at, m = i, mk
				break
			}
		}
		from = i + 1
	}
	extras, err := readTrailer(data[at:])
	if err != nil {
		return Film{}, true, err
	}
	raw, ok := extras[ChunkTableName]
	if !ok {
		return Film{}, true, fmt.Errorf("filmfile: trailer without %s", ChunkTableName)
	}
	delete(extras, ChunkTableName)
	var table ChunkTable
	if err := json.Unmarshal(raw, &table); err != nil {
		return Film{}, true, fmt.Errorf("filmfile: chunk table: %w", err)
	}
	f := Film{EndMarker: true, Extras: extras}
	off := 0
	for _, e := range table.Chunks {
		if e.SizeBytes < 0 || int64(off)+e.SizeBytes > int64(m) {
			return Film{}, true, fmt.Errorf("filmfile: chunk %d overruns the film", e.Index)
		}
		f.Chunks = append(f.Chunks, Chunk{
			Index: e.Index, Type: e.ChunkType, StartMS: e.StartMS, Complete: true,
			Data: data[off : off+int(e.SizeBytes)],
		})
		off += int(e.SizeBytes)
	}
	if off != m {
		return Film{}, true, fmt.Errorf("filmfile: chunk table covers %d of %d bytes", off, m)
	}
	return f, true, nil
}

func readTrailer(b []byte) (map[string][]byte, error) {
	bad := errors.New("filmfile: torn trailer")
	b = b[len(trailerMagic):]
	if len(b) < 4 {
		return nil, bad
	}
	n := int(binary.LittleEndian.Uint32(b))
	b = b[4:]
	// The count comes from a shared file, so it is bounded by what the rest of the file can
	// hold: an entry takes at least trailerEntryMin bytes. A larger count is a torn trailer,
	// refused before the table is allocated.
	if n > len(b)/trailerEntryMin {
		return nil, bad
	}
	out := make(map[string][]byte, n)
	for i := 0; i < n; i++ {
		if len(b) < 2 {
			return nil, bad
		}
		nl := int(binary.LittleEndian.Uint16(b))
		b = b[2:]
		if len(b) < nl+4 {
			return nil, bad
		}
		name := string(b[:nl])
		b = b[nl:]
		dl := int(binary.LittleEndian.Uint32(b))
		b = b[4:]
		if len(b) < dl {
			return nil, bad
		}
		out[name] = b[:dl]
		b = b[dl:]
	}
	return out, nil
}

// Read reads a film from disk (read only) and decodes it.
func Read(path string) (Film, error) {
	data, err := os.ReadFile(path) //nolint:gosec // caller-chosen input file
	if err != nil {
		return Film{}, err
	}
	return Decode(data)
}

// SplitFile reads a plain film from disk (read only) and splits it.
func SplitFile(path string) (Film, error) {
	data, err := os.ReadFile(path) //nolint:gosec // caller-chosen input file
	if err != nil {
		return Film{}, err
	}
	return Split(data)
}

// Encode writes chunks (in order, chunk 0 the header) as a `.film`: the chunks back to back, the
// end marker, then the trailer with the chunk table and extras (names sorted, so the bytes are
// stable).
func Encode(chunks []Chunk, extras map[string][]byte) ([]byte, error) {
	var buf bytes.Buffer
	table := ChunkTable{}
	for _, c := range chunks {
		buf.Write(c.Data)
		table.Chunks = append(table.Chunks, TableEntry{
			Index: c.Index, ChunkType: c.Type, StartMS: c.StartMS, SizeBytes: int64(len(c.Data)),
		})
	}
	end := buf.Len()
	if end > 0xFFFFFFFF {
		return nil, errors.New("filmfile: film larger than 4 GiB")
	}
	var marker [packetHeaderSize]byte
	binary.LittleEndian.PutUint16(marker[0:], packetTypeChunkEnd)
	binary.LittleEndian.PutUint32(marker[4:], uint32(end))
	buf.Write(marker[:])
	tableJSON, err := json.Marshal(table)
	if err != nil {
		return nil, err
	}
	all := map[string][]byte{ChunkTableName: tableJSON}
	for k, v := range extras {
		if k == ChunkTableName {
			return nil, fmt.Errorf("filmfile: extra name %q is reserved", k)
		}
		all[k] = v
	}
	names := make([]string, 0, len(all))
	for k := range all {
		if len(k) == 0 || len(k) > 0xFFFF {
			return nil, fmt.Errorf("filmfile: bad extra name %q", k)
		}
		names = append(names, k)
	}
	sort.Strings(names)
	buf.WriteString(trailerMagic)
	var u4 [4]byte
	binary.LittleEndian.PutUint32(u4[:], uint32(len(names)))
	buf.Write(u4[:])
	for _, k := range names {
		var u2 [2]byte
		binary.LittleEndian.PutUint16(u2[:], uint16(len(k)))
		buf.Write(u2[:])
		buf.WriteString(k)
		binary.LittleEndian.PutUint32(u4[:], uint32(len(all[k])))
		buf.Write(u4[:])
		buf.Write(all[k])
	}
	return buf.Bytes(), nil
}

// Write encodes chunks and extras (Encode) to path, through a temporary file beside it so a
// failed write never leaves a half film under the chosen name.
func Write(path string, chunks []Chunk, extras map[string][]byte) error {
	data, err := Encode(chunks, extras)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".film-*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		_ = os.Remove(name)
		return err
	}
	return nil
}

// Manifest renders the film's chunk list in the service manifest shape the decoder reads
// (filmcache.ParseManifest: chunks[].index, chunk_type, start_ms, size_bytes).
func (f Film) Manifest() ([]byte, error) {
	out := ChunkTable{}
	for _, c := range f.Chunks {
		out.Chunks = append(out.Chunks, TableEntry{
			Index: c.Index, ChunkType: c.Type, StartMS: c.StartMS, SizeBytes: int64(len(c.Data)),
		})
	}
	return json.MarshalIndent(out, "", "  ")
}

// WriteDir writes chunk_NN.bin for every chunk into chunkDir and the manifest to manifestPath
// (skipped when empty). Both folders must already exist.
func (f Film) WriteDir(chunkDir, manifestPath string) error {
	for _, c := range f.Chunks {
		p := filepath.Join(chunkDir, fmt.Sprintf("chunk_%02d.bin", c.Index))
		if err := os.WriteFile(p, c.Data, 0o644); err != nil { //nolint:gosec // output folder
			return err
		}
	}
	if manifestPath == "" {
		return nil
	}
	m, err := f.Manifest()
	if err != nil {
		return err
	}
	return os.WriteFile(manifestPath, m, 0o644) //nolint:gosec // output folder
}
