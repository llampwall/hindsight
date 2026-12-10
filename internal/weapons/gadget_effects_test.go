// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// TestGadgetSingleDependency: the choice of a sofa tag's single bloc/scen dependency.
func TestGadgetSingleDependency(t *testing.T) {
	// A single bloc dependency is kept with its group.
	id, group, err := singleGadgetDependency([]library.TagDependency{
		{Group: "effe", ID: 0x0e2ec46b}, {Group: "bloc", ID: 0xd2939254}, {Group: "gldf", ID: 0x11223344},
	})
	if err != nil || id != 0xd2939254 || group != "bloc" {
		t.Errorf("bloc: id %08x group %q err %v", id, group, err)
	}
	// A single scen dependency is kept.
	id, group, err = singleGadgetDependency([]library.TagDependency{
		{Group: "scen", ID: 0x547e170b}, {Group: "effe", ID: 0x0e2ec46b},
	})
	if err != nil || id != 0x547e170b || group != "scen" {
		t.Errorf("scen: id %08x group %q err %v", id, group, err)
	}
	// None is an error.
	if _, _, err = singleGadgetDependency([]library.TagDependency{{Group: "effe", ID: 0x1}}); err == nil {
		t.Error("no bloc/scen dependency: expected an error")
	}
	// Several is an error.
	if _, _, err = singleGadgetDependency([]library.TagDependency{
		{Group: "bloc", ID: 0x1}, {Group: "scen", ID: 0x2},
	}); err == nil {
		t.Error("several bloc/scen dependencies: expected an error")
	}
}
