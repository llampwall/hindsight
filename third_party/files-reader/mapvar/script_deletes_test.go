// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapvar

import (
	"encoding/json"
	"reflect"
	"sort"
	"testing"
)

// serenityShapeGraph mirrors Serenity's graph 3 (libtool forgescript, brain #4669): On Round Start
// -> Wait 0.1 s -> Branch on the never-set global bool "IsClassic" (declared false) -> false:
// For Each Object over the declared list "Overshield" -> Delete Object on Current Object. The true
// branch goes through a Get Is Game Mode branch, which the walk does not follow.
const serenityShapeGraph = `{"GraphType":"ForgeScriptingGraph","Nodes":[
 {"m_nodeID":2,"m_nodeType":"Declare Object List Variable","m_implementationNodeData":[{"values":[{"dataKey":"Identifier","dataValue":18},{"dataKey":"Scope","dataValue":1}]}]},
 {"m_nodeID":77,"m_nodeType":"Combine Object Lists"},
 {"m_nodeID":18,"m_nodeType":"Object List"},
 {"m_nodeID":34,"m_nodeType":"Object Reference","m_implementationNodeData":[{"values":[{"dataKey":"EntryId","dataValue":4659}]}]},
 {"m_nodeID":33,"m_nodeType":"Object Reference","m_implementationNodeData":[{"values":[{"dataKey":"EntryId","dataValue":4655}]}]},
 {"m_nodeID":75,"m_nodeType":"Object Reference","m_implementationNodeData":[{"values":[{"dataKey":"EntryId","dataValue":4669}]}]},
 {"m_nodeID":76,"m_nodeType":"Object List"},
 {"m_nodeID":44,"m_nodeType":"Declare Bool Variable","m_implementationNodeData":[{"values":[{"dataKey":"Initial Value","dataValue":false},{"dataKey":"Identifier","dataValue":19},{"dataKey":"Scope","dataValue":1}]}]},
 {"m_nodeID":83,"m_nodeType":"On Round Start"},
 {"m_nodeID":42,"m_nodeType":"Wait For N Seconds","m_implementationNodeData":[{"values":[{"dataKey":"Seconds","dataValue":0.1}]}]},
 {"m_nodeID":43,"m_nodeType":"Branch"},
 {"m_nodeID":45,"m_nodeType":"Get Bool Variable","m_implementationNodeData":[{"values":[{"dataKey":"Identifier","dataValue":19},{"dataKey":"Scope","dataValue":1}]}]},
 {"m_nodeID":71,"m_nodeType":"Branch"},
 {"m_nodeID":70,"m_nodeType":"Get Is Game Mode","m_implementationNodeData":[{"values":[{"dataKey":"Game Mode","dataValue":9}]}]},
 {"m_nodeID":74,"m_nodeType":"For Each Object"},
 {"m_nodeID":72,"m_nodeType":"Get Object List Variable","m_implementationNodeData":[{"values":[{"dataKey":"Identifier","dataValue":18},{"dataKey":"Scope","dataValue":1}]}]},
 {"m_nodeID":73,"m_nodeType":"Delete Object"},
 {"m_nodeID":48,"m_nodeType":"For Each Object"},
 {"m_nodeID":46,"m_nodeType":"Get Object List Variable","m_implementationNodeData":[{"values":[{"dataKey":"Identifier","dataValue":18},{"dataKey":"Scope","dataValue":1}]}]},
 {"m_nodeID":47,"m_nodeType":"Delete Object"}
],"Connections":[
 {"m_originNode":34,"m_originPin":"Object","m_destinationNode":18,"m_destinationPin":"Object 1"},
 {"m_originNode":33,"m_originPin":"Object","m_destinationNode":18,"m_destinationPin":"Object 2"},
 {"m_originNode":75,"m_originPin":"Object","m_destinationNode":76,"m_destinationPin":"Object 1"},
 {"m_originNode":18,"m_originPin":"Object List","m_destinationNode":77,"m_destinationPin":"Object List A"},
 {"m_originNode":76,"m_originPin":"Object List","m_destinationNode":77,"m_destinationPin":"Object List B"},
 {"m_originNode":77,"m_originPin":"Combined List","m_destinationNode":2,"m_destinationPin":"Initial Value"},
 {"m_originNode":83,"m_originPin":"EventTriggered","m_destinationNode":42,"m_destinationPin":"ActionStart"},
 {"m_originNode":42,"m_originPin":"ActionComplete","m_destinationNode":43,"m_destinationPin":"ActionStart"},
 {"m_originNode":45,"m_originPin":"Out","m_destinationNode":43,"m_destinationPin":"Condition"},
 {"m_originNode":43,"m_originPin":"Execute If True","m_destinationNode":71,"m_destinationPin":"ActionStart"},
 {"m_originNode":70,"m_originPin":"Is Game Mode","m_destinationNode":71,"m_destinationPin":"Condition"},
 {"m_originNode":71,"m_originPin":"Execute If False","m_destinationNode":74,"m_destinationPin":"ActionStart"},
 {"m_originNode":72,"m_originPin":"Out","m_destinationNode":74,"m_destinationPin":"Objects"},
 {"m_originNode":74,"m_originPin":"Execute Per Object","m_destinationNode":73,"m_destinationPin":"ActionStart"},
 {"m_originNode":74,"m_originPin":"Current Object","m_destinationNode":73,"m_destinationPin":"Object To Delete"},
 {"m_originNode":43,"m_originPin":"Execute If False","m_destinationNode":48,"m_destinationPin":"ActionStart"},
 {"m_originNode":46,"m_originPin":"Out","m_destinationNode":48,"m_destinationPin":"Objects"},
 {"m_originNode":48,"m_originPin":"Execute Per Object","m_destinationNode":47,"m_destinationPin":"ActionStart"},
 {"m_originNode":48,"m_originPin":"Current Object","m_destinationNode":47,"m_destinationPin":"Object To Delete"}
]}`

func parseScriptGraph(t *testing.T, s string) sgGraph {
	t.Helper()
	var g sgGraph
	if err := json.Unmarshal([]byte(s), &g); err != nil {
		t.Fatal(err)
	}
	return g
}

func sortedKeys(m map[int]bool) []int {
	var out []int
	for k := range m {
		out = append(out, k)
	}
	sort.Ints(out)
	return out
}

// TestScriptDeletedAtStartSerenityShape: the false branch of the never-set "IsClassic" runs, so
// the list's objects are deleted at round start.
func TestScriptDeletedAtStartSerenityShape(t *testing.T) {
	g := parseScriptGraph(t, serenityShapeGraph)
	got := sortedKeys(deletedAtStart([]sgGraph{g}, []sgGraph{g}))
	if want := []int{4655, 4659, 4669}; !reflect.DeepEqual(got, want) {
		t.Fatalf("deleted %v, want %v", got, want)
	}
}

// TestScriptDeletedAtStartConservative: a graph no brain runs deletes nothing; a variable some
// node sets stops the walk at its Branch (keep drawing).
func TestScriptDeletedAtStartConservative(t *testing.T) {
	g := parseScriptGraph(t, serenityShapeGraph)
	if got := deletedAtStart([]sgGraph{g}, nil); got != nil {
		t.Fatalf("graph no brain runs deleted %v", sortedKeys(got))
	}
	setter := parseScriptGraph(t, `{"Nodes":[{"m_nodeID":1,"m_nodeType":"Set Bool Variable","m_implementationNodeData":[{"values":[{"dataKey":"Identifier","dataValue":19}]}]}],"Connections":[]}`)
	if got := deletedAtStart([]sgGraph{g, setter}, []sgGraph{g}); got != nil {
		t.Fatalf("set variable still deleted %v", sortedKeys(got))
	}
}
