package himodule

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

// A module whose header announces more entries than the file holds (a copy cut short, a game
// update in progress) is refused with an error: it never reaches the table reads that panic.
func TestOpenRefusesForgedEntryCount(t *testing.T) {
	buf := make([]byte, headerSize)
	copy(buf, "mohd")
	binary.LittleEndian.PutUint32(buf[0x10:], 100000) // fileCount; numBlocks stays 0
	path := filepath.Join(t.TempDir(), "forged.module")
	if err := os.WriteFile(path, buf, 0o600); err != nil {
		t.Fatal(err)
	}
	m, err := Open(path)
	if err == nil {
		_ = m.Close()
		t.Fatal("Open accepted a header that announces 100000 entries in a 72-byte file")
	}
}

func TestOpenRefusesForgedBlockAndResourceCounts(t *testing.T) {
	for name, off := range map[string]int{"blocks": 0x2C, "resources": offHdrResCount} {
		buf := make([]byte, headerSize)
		copy(buf, "mohd")
		binary.LittleEndian.PutUint32(buf[off:], 0xFFFFFFF0)
		path := filepath.Join(t.TempDir(), name+".module")
		if err := os.WriteFile(path, buf, 0o600); err != nil {
			t.Fatal(err)
		}
		if m, err := Open(path); err == nil {
			_ = m.Close()
			t.Fatalf("%s: Open accepted a forged count", name)
		}
	}
}

// Extract and Ressources read counts and indexes taken from the file: out of range, they
// return an error.
func TestExtractAndRessourcesRefuseForgedRanges(t *testing.T) {
	path := writeTestModule(t, t.TempDir(), testCompanion())
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// Entry 1 claims the resources 0..0xFFFFFFF0 while the header declares none.
	binary.LittleEndian.PutUint32(raw[headerSize+entryStride+offResourceIndex:], 0xFFFFFFF0)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	m, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	files := m.Files("")
	if _, err := m.Extract(File{FirstBlock: 1 << 31, BlockCount: 1, UncompSize: 4}); err == nil {
		t.Error("Extract accepted a first block far outside the table")
	}
	if _, err := m.Extract(File{FirstBlock: 0, BlockCount: 1 << 30, UncompSize: 4}); err == nil {
		t.Error("Extract accepted a block count far outside the table")
	}
	if _, err := m.Ressources(files[0]); err == nil {
		t.Error("Ressources accepted a range larger than the declared resources")
	}
}
