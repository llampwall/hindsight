// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The served document's stamp names every input besides the document: a change to an engine game
// variant (which equipmentPadsFor reads) changes it, as a change to the map variant does.
func TestServedDocStampNamesTheEngineVariants(t *testing.T) {
	root := newFakeStore(t)
	engine := filepath.Join(matchGameVariantDir(root, "abc"), "engine", "variant.bin")
	if err := root.WriteFile(engine, []byte("one")); err != nil {
		t.Fatal(err)
	}
	before := servedDocInputsStamp(root, "abc")
	if err := root.WriteFile(engine, []byte("other")); err != nil {
		t.Fatal(err)
	}
	if servedDocInputsStamp(root, "abc") == before {
		t.Fatal("an engine game variant changed and the stamp did not")
	}
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(engine, later, later); err != nil {
		t.Fatal(err)
	}
	if servedDocInputsStamp(root, "abc") == before {
		t.Fatal("stamp unchanged after the engine file's mtime moved")
	}
}

// The served document is keyed by the bytes it was made from, not by a stat of the replay file taken
// after the caller loaded it: bytes loaded before a rewrite never serve under the rewritten file, and
// the rewritten bytes are enriched afresh.
func TestServedDocKeyedByItsOwnBytes(t *testing.T) {
	root := newFakeStore(t)
	old, err := encodeReplayDocument(testWeaponDoc())
	if err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "replay.json.gz"), old); err != nil {
		t.Fatal(err)
	}
	first := replayWithEnrichments(context.Background(), root, "abc", testLabelCatalog, old)
	newer := testWeaponDoc()
	newer.MatchID = "abc-rewritten"
	fresh, err := encodeReplayDocument(newer)
	if err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "replay.json.gz"), fresh); err != nil {
		t.Fatal(err)
	}
	second := replayWithEnrichments(context.Background(), root, "abc", testLabelCatalog, fresh)
	if bytes.Equal(first, second) {
		t.Fatal("the rewritten document was served from the old one's cache entry")
	}
	if !bytes.Contains(gunzipBytesForTest(t, second), []byte("abc-rewritten")) {
		t.Fatal("the served document is not made from the rewritten bytes")
	}
	// The old bytes again (a caller that loaded before the rewrite) are enriched from themselves.
	if !bytes.Equal(replayWithEnrichments(context.Background(), root, "abc", testLabelCatalog, old), first) {
		t.Fatal("old bytes did not give the old served document")
	}
}
