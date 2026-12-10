// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package firstperson

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// testRig builds the smallest rig PreparerExport can run on (one empty model).
func testRig() *himap.RigPremierePersonne {
	return &himap.RigPremierePersonne{Modele: &himap.ModeleAPeau{Maillage: &himap.MaillageMonde{}}}
}

// TestRigMemoSharesOneBuild: N concurrent callers of one key get one build and one shared
// rig; two keys get two builds.
func TestRigMemoSharesOneBuild(t *testing.T) {
	memo := &rigMemo{entry: map[cleFull]*rigInFlight{}}
	keyA := rigKey{mode: 1, graphe: 2}
	keyB := rigKey{mode: 3, graphe: 4}
	var mu sync.Mutex
	perKey := map[cleFull]int{}

	const n = 16
	var wg sync.WaitGroup
	pointer := map[cleFull]*himap.RigPremierePersonne{}
	for i := 0; i < n; i++ {
		key := keyA
		if i%2 == 1 {
			key = keyB
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			k := key.cle()
			rig, err := memo.get(key, func() (*himap.RigPremierePersonne, error) {
				mu.Lock()
				perKey[k]++
				mu.Unlock()
				return testRig(), nil
			})
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			if pointer[k] == nil {
				pointer[k] = rig
			} else if pointer[k] != rig {
				t.Errorf("key %v: two different rigs handed out", k)
			}
			mu.Unlock()
		}()
	}
	wg.Wait()
	if perKey[keyA.cle()] != 1 || perKey[keyB.cle()] != 1 {
		t.Fatalf("builds per key: %v, want one each", perKey)
	}
}

// TestRigMemoRetriesAFailedBuild: a failing build drops its entry, so the next caller
// retries; a success is kept.
func TestRigMemoRetriesAFailedBuild(t *testing.T) {
	memo := &rigMemo{entry: map[cleFull]*rigInFlight{}}
	key := rigKey{mode: 1, graphe: 2}
	calls := 0
	failFirst := true
	_, err := memo.get(key, func() (*himap.RigPremierePersonne, error) {
		calls++
		if failFirst {
			return nil, errors.New("read failed")
		}
		return testRig(), nil
	})
	if err == nil {
		t.Fatal("first get should fail")
	}
	rig, err := memo.get(key, func() (*himap.RigPremierePersonne, error) {
		calls++
		failFirst = false
		return testRig(), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("builds = %d, want 2 (retry after failure)", calls)
	}
	rig2, err := memo.get(key, func() (*himap.RigPremierePersonne, error) {
		calls++
		return testRig(), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 2 || rig2 != rig {
		t.Fatalf("success not sticky: calls=%d same=%v", calls, rig2 == rig)
	}
}

// TestRigPoolSizeCapsAtGOMAXPROCS: the worker pool never exceeds GOMAXPROCS. An
// uncapped context (no worker cap) is passed, so the bound that must hold is GOMAXPROCS.
func TestRigPoolSizeCapsAtGOMAXPROCS(t *testing.T) {
	got := rigPoolSize(context.Background())
	if got < 1 || got > parallel.Workers() {
		t.Fatalf("rigPoolSize = %d, want 1..%d", got, parallel.Workers())
	}
	fmt.Println("rigPoolSize =", got)
}
