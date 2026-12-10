// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package filmfile

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// packet is one clear packet: type, payload size, timestamp (microseconds), payload.
func packet(typ int, ts uint64, payload []byte) []byte {
	b := make([]byte, packetHeaderSize+len(payload))
	binary.LittleEndian.PutUint16(b[0:], uint16(typ))
	binary.LittleEndian.PutUint32(b[4:], uint32(len(payload)))
	binary.LittleEndian.PutUint64(b[8:], ts)
	copy(b[packetHeaderSize:], payload)
	return b
}

func cat(parts ...[]byte) []byte { return bytes.Join(parts, nil) }

// plainFilm builds a synthetic plain `.film`: header, two replication chunks, a final chunk and the
// end marker (the plain layout).
func plainFilm() ([]byte, [][]byte) {
	header := bytes.Repeat([]byte{0xAB}, HeaderSize)
	c1 := cat(packet(1, 1_000_000, []byte("state")), packet(0, 1_010_000, []byte{1, 2}), packet(7, 1_020_000, nil))
	c2 := cat(packet(1, 21_000_000, []byte("more")), packet(0, 21_500_000, []byte{3}), packet(7, 22_000_000, nil))
	c3 := cat(packet(9, 30_000_000, []byte{0, 0, 0, 1}), packet(7, 30_000_001, nil))
	body := cat(header, c1, c2, c3)
	marker := make([]byte, packetHeaderSize)
	binary.LittleEndian.PutUint16(marker[0:], packetTypeChunkEnd)
	binary.LittleEndian.PutUint32(marker[4:], uint32(len(body)))
	return cat(body, marker), [][]byte{header, c1, c2, c3}
}

func TestFilmfileReadsLANLayout(t *testing.T) {
	data, want := plainFilm()
	f, err := Decode(data)
	if err != nil {
		t.Fatal(err)
	}
	if !f.EndMarker || f.Extras != nil || len(f.Chunks) != len(want) {
		t.Fatalf("end %v extras %v chunks %d", f.EndMarker, f.Extras, len(f.Chunks))
	}
	types := []int{ChunkTypeHeader, ChunkTypeReplication, ChunkTypeReplication, ChunkTypeFinal}
	for i, c := range f.Chunks {
		if !bytes.Equal(c.Data, want[i]) || c.Type != types[i] {
			t.Fatalf("chunk %d: type %d, %d bytes", i, c.Type, len(c.Data))
		}
	}
	if f.Chunks[2].StartMS != 20_000 {
		t.Fatalf("chunk 2 start %d", f.Chunks[2].StartMS)
	}
}

// TestFilmfileRoundTrip: chunks (with a short header chunk and service start_ms that differ from
// the packet times) and extras written by Write come back byte for byte from Read, and the file
// stays readable by the plain plain splitter.
func TestFilmfileRoundTrip(t *testing.T) {
	header := bytes.Repeat([]byte{0x11}, 4096) // a header of any size survives through the table
	c1 := cat(packet(1, 5, []byte("x")), packet(7, 6, nil))
	c2 := cat(packet(9, 99_000, []byte{1, 2, 3, 4}), packet(7, 99_001, nil))
	chunks := []Chunk{
		{Index: 0, Type: ChunkTypeHeader, Data: header},
		{Index: 1, Type: ChunkTypeReplication, StartMS: 0, Data: c1},
		{Index: 2, Type: ChunkTypeFinal, StartMS: 91_698, Data: c2},
	}
	extras := map[string][]byte{
		"manifest.json": []byte(`{"chunks":[]}`),
		"map.mvar":      append([]byte("HSFILMX1 inside a carried file"), 0, 1, 2),
		"stats.json":    []byte(`{"gameVariantName":"Slayer"}`),
	}
	path := filepath.Join(t.TempDir(), "match.film")
	if err := Write(path, chunks, extras); err != nil {
		t.Fatal(err)
	}
	f, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Chunks) != len(chunks) {
		t.Fatalf("chunks %d", len(f.Chunks))
	}
	for i, c := range f.Chunks {
		w := chunks[i]
		if c.Index != w.Index || c.Type != w.Type || c.StartMS != w.StartMS || !bytes.Equal(c.Data, w.Data) {
			t.Fatalf("chunk %d differs: %+v", i, c)
		}
	}
	if len(f.Extras) != len(extras) {
		t.Fatalf("extras %v", f.Extras)
	}
	for k, v := range extras {
		if !bytes.Equal(f.Extras[k], v) {
			t.Fatalf("extra %s differs", k)
		}
	}
	// Written again from what was read: the same bytes.
	a, _ := os.ReadFile(path)
	b, err := Encode(f.Chunks, f.Extras)
	if err != nil || !bytes.Equal(a, b) {
		t.Fatalf("re-encode differs (err %v)", err)
	}
}

// TestFilmfileExportOfLANLayoutStaysLANReadable: a full-size header written by Write splits with
// the plain plain reader into the same chunks (the trailer sits past the end marker).
func TestFilmfileExportOfLANLayoutStaysLANReadable(t *testing.T) {
	data, want := plainFilm()
	f, err := Decode(data)
	if err != nil {
		t.Fatal(err)
	}
	enc, err := Encode(f.Chunks, map[string][]byte{"stats.json": []byte("{}")})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(enc[:len(data)], data) {
		t.Fatal("the exported container is not the plain container")
	}
	plain, err := Split(enc)
	if err != nil || !plain.EndMarker || len(plain.Chunks) != len(want) {
		t.Fatalf("plain split of an export: err %v end %v chunks %d", err, plain.EndMarker, len(plain.Chunks))
	}
}

func TestFilmfileRejectsNonFilm(t *testing.T) {
	if _, err := Decode([]byte("hello")); err != ErrTooShort {
		t.Fatalf("short: %v", err)
	}
	if _, err := Decode(make([]byte, HeaderSize+64)); err != ErrNotFilm {
		t.Fatalf("zeros: %v", err)
	}
}

// TestFilmfileRealFilm reads a real plain film named by FILMFILE_REAL_FILM (game-derived, never in
// the repo; skipped when unset or absent).
func TestFilmfileRealFilm(t *testing.T) {
	in := os.Getenv("FILMFILE_REAL_FILM")
	if in == "" {
		t.Skip("FILMFILE_REAL_FILM is not set")
	}
	if _, err := os.Stat(in); err != nil {
		t.Skipf("film absent: %v", err)
	}
	f, err := Read(in)
	if err != nil {
		t.Fatal(err)
	}
	if !f.EndMarker || len(f.Chunks) != 10 || f.Chunks[9].Type != ChunkTypeFinal {
		t.Fatalf("end %v chunks %d", f.EndMarker, len(f.Chunks))
	}
	enc, err := Encode(f.Chunks, nil)
	if err != nil {
		t.Fatal(err)
	}
	g, err := Decode(enc)
	if err != nil || len(g.Chunks) != len(f.Chunks) {
		t.Fatalf("re-read: %v", err)
	}
	for i := range f.Chunks {
		if !bytes.Equal(f.Chunks[i].Data, g.Chunks[i].Data) {
			t.Fatalf("chunk %d differs", i)
		}
	}
}

// A shared film is untrusted: a trailer that announces 4 billion entries in a 28-byte file is
// refused at once, before any table is allocated.
func TestDecodeRefusesForgedTrailerCount(t *testing.T) {
	data := make([]byte, 16, 28)
	binary.LittleEndian.PutUint16(data, packetTypeChunkEnd) // end marker: size 0 = its own offset
	data = append(data, trailerMagic...)
	data = binary.LittleEndian.AppendUint32(data, 0xFFFFFFFF)
	if len(data) != 28 {
		t.Fatalf("forged film is %d bytes, want 28", len(data))
	}
	done := make(chan error, 1)
	go func() {
		_, err := Decode(data)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Decode accepted a trailer with 4 billion entries")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Decode did not return: the trailer count sizes an allocation")
	}
}
