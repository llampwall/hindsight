// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package firstperson

import (
	"bytes"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// TestStoreSharedImage: rigs built side by side each cover their images with a depot of their own, in
// one folder, so several write the same image at once. Each succeeds and the file is whole.
func TestStoreSharedImage(t *testing.T) {
	dir := t.TempDir()
	data := bytes.Repeat([]byte("arm mask "), 200_000)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			d := &depot{dir: dir, seen: map[string]bool{}}
			<-start
			if _, err := d.store(data, "image/ktx2"); err != nil {
				t.Error(err)
			}
		}()
	}
	close(start)
	wg.Wait()
	files, _ := os.ReadDir(dir)
	if len(files) != 1 {
		t.Fatalf("%d files, want the one image: %v", len(files), files)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, files[0].Name())); !bytes.Equal(got, data) {
		t.Fatalf("the image is torn: %d bytes of %d", len(got), len(data))
	}
}
