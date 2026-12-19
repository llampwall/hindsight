// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapvar

// script_deletes.go (LOCAL-CHANGE (infinite-theater-3d)): the placed objects a variant's own Forge
// node-graph script deletes at round start, so they are never drawn.
//
// Encoding, ported from infinite-library 21245ef0 (cmd/libtool/forgescript.go,
// mapextractor/internal/filesreader/mapvar/node_graph.go; docs/research/forge-node-graph.md),
// all CONFIRMED there on Serenity's four graphs:
//   - root[7].1[] is ForgeGraphContentBond: field 0 m_id, field 4 the graph as JSON text.
//   - a Script Brain object's #8 bag field 22 [0].0 is m_graphId, the m_id of the graph it runs.
//   - a wire ending at a node's "ActionStart" pin is an exec wire; every other wire carries data.
//   - an "Object Reference" node's "EntryId" is the object's root[3] index.
//   - a variable node's "Identifier" indexes root[10][1].
//
// The walk (the rule; node semantics read from the editor names, INFERRED, not traced in the exe):
// from each On Round Start / On Game Start event of a graph some brain runs, follow exec wires.
// Wait For N Seconds passes through. A Branch whose Condition is a Get Bool Variable of a global
// boolean that no node of any graph sets takes the declared initial value. For Each Object over a
// Get Object List Variable of a declared list, with a Delete Object on its Current Object, deletes
// the list's objects; a Delete Object on an Object Reference deletes that object. Any other node,
// or any input not of those shapes, stops the walk there (the object keeps being drawn).

import (
	"encoding/json"
	"strconv"
	"strings"
)

const (
	rootFieldNodeGraphs   uint16 = 7
	nodeGraphDocsField    uint16 = 1
	nodeGraphJSONField    uint16 = 4
	bagScriptBrain        uint16 = 22
	nodeGraphExecPin             = "ActionStart"
	nodeGraphMaxWalkNodes        = 4096
	deleteObjectPin              = "Object To Delete" // Delete Object's input (libtool forgescript, Serenity graph 3)
)

type sgValue struct {
	DataKey   string          `json:"dataKey"`
	DataValue json.RawMessage `json:"dataValue"`
}

type sgNode struct {
	ID   int    `json:"m_nodeID"`
	Type string `json:"m_nodeType"`
	Impl []struct {
		Values []*sgValue `json:"values"`
	} `json:"m_implementationNodeData"`
}

type sgConn struct {
	Origin    int    `json:"m_originNode"`
	OriginPin string `json:"m_originPin"`
	Dest      int    `json:"m_destinationNode"`
	DestPin   string `json:"m_destinationPin"`
}

type sgGraph struct {
	Nodes       []sgNode `json:"Nodes"`
	Connections []sgConn `json:"Connections"`
}

// param returns a node's stored value for `key`, unquoted, and whether it has one.
func (n *sgNode) param(key string) (string, bool) {
	for _, im := range n.Impl {
		for _, v := range im.Values {
			if v != nil && v.DataKey == key {
				s := strings.TrimSpace(string(v.DataValue))
				if u, err := strconv.Unquote(s); err == nil {
					s = u
				}
				return s, true
			}
		}
	}
	return "", false
}

// nodeGraphDocs reads root[7].1[]: each document's m_id and JSON text.
func nodeGraphDocs(root Value) map[uint32]string {
	sec, ok := root.Field(rootFieldNodeGraphs)
	if !ok {
		return nil
	}
	docs, ok := sec.Field(nodeGraphDocsField)
	if !ok {
		return nil
	}
	out := map[uint32]string{}
	for _, d := range docs.Items {
		id := uint32(0xFFFFFFFF)
		if f, ok := d.Field(0); ok {
			id = uint32(f.Uint)
			if f.Uint == 0 && f.Int != 0 {
				id = uint32(f.Int)
			}
		}
		if s, ok := d.Field(nodeGraphJSONField); ok && s.Str != "" {
			out[id] = s.Str
		}
	}
	return out
}

// scriptBrainGraphs lists the m_graphId of every object whose #8 bag carries ScriptBrainProperties.
func scriptBrainGraphs(root Value) map[uint32]bool {
	objs, ok := root.Field(3)
	if !ok {
		return nil
	}
	out := map[uint32]bool{}
	for _, raw := range objs.Items {
		bag, ok := raw.Field(8)
		if !ok {
			continue
		}
		sb, ok := bag.Field(bagScriptBrain)
		if !ok || len(sb.Items) == 0 {
			continue
		}
		if g, ok := sb.Items[0].Field(0); ok {
			id := uint32(g.Uint)
			if g.Uint == 0 && g.Int != 0 {
				id = uint32(g.Int)
			}
			out[id] = true
		}
	}
	return out
}

// ScriptDeletedAtStart returns the root[3] indexes the variant's scripts delete at round start.
func ScriptDeletedAtStart(root Value) map[int]bool {
	docs := nodeGraphDocs(root)
	if len(docs) == 0 {
		return nil
	}
	run := scriptBrainGraphs(root)
	var graphs, running []sgGraph
	for id, text := range docs {
		var g sgGraph
		if err := json.Unmarshal([]byte(text), &g); err != nil {
			continue
		}
		graphs = append(graphs, g)
		if run[id] {
			running = append(running, g)
		}
	}
	return deletedAtStart(graphs, running)
}

// deletedAtStart applies the walk (file comment) to the `running` graphs; `all` is every graph of
// the variant, which decides whether a variable is ever set.
func deletedAtStart(all, running []sgGraph) map[int]bool {
	// A variable is set when any node whose type starts with "Set " names its Identifier.
	set := map[string]bool{}
	for _, g := range all {
		for i := range g.Nodes {
			n := &g.Nodes[i]
			if strings.HasPrefix(n.Type, "Set ") {
				if id, ok := n.param("Identifier"); ok {
					set[id] = true
				}
			}
		}
	}
	out := map[int]bool{}
	for _, g := range running {
		walkStartGraph(g, set, out)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func walkStartGraph(g sgGraph, setVars map[string]bool, out map[int]bool) {
	nodes := map[int]*sgNode{}
	for i := range g.Nodes {
		nodes[g.Nodes[i].ID] = &g.Nodes[i]
	}
	execOut := map[int][]sgConn{}
	inputs := map[int][]sgConn{}
	for _, c := range g.Connections {
		if c.DestPin == nodeGraphExecPin {
			execOut[c.Origin] = append(execOut[c.Origin], c)
		} else {
			inputs[c.Dest] = append(inputs[c.Dest], c)
		}
	}
	input := func(id int, pin string) (sgConn, bool) {
		for _, c := range inputs[id] {
			if c.DestPin == pin {
				return c, true
			}
		}
		return sgConn{}, false
	}
	next := func(id int, pin string) []int {
		var ids []int
		for _, c := range execOut[id] {
			if c.OriginPin == pin {
				ids = append(ids, c.Dest)
			}
		}
		return ids
	}
	// declared: a "Declare ... Variable" node by its Identifier.
	declared := map[string]*sgNode{}
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if strings.HasPrefix(n.Type, "Declare ") && strings.HasSuffix(n.Type, " Variable") {
			if id, ok := n.param("Identifier"); ok {
				declared[id] = n
			}
		}
	}
	// objectsOf resolves a data wire to the object indexes it carries: an Object Reference, an
	// Object List of them, Combine Object Lists, or a declared object list's initial value.
	var objectsOf func(c sgConn, depth int) ([]int, bool)
	objectsOf = func(c sgConn, depth int) ([]int, bool) {
		n := nodes[c.Origin]
		if n == nil || depth > 32 {
			return nil, false
		}
		switch n.Type {
		case "Object Reference":
			s, ok := n.param("EntryId")
			if !ok {
				return nil, false
			}
			v, err := strconv.Atoi(s)
			return []int{v}, err == nil
		case "Object List", "Combine Object Lists":
			var all []int
			for _, in := range inputs[n.ID] {
				objs, ok := objectsOf(in, depth+1)
				if !ok {
					return nil, false
				}
				all = append(all, objs...)
			}
			return all, true
		case "Get Object List Variable":
			id, ok := n.param("Identifier")
			if !ok || setVars[id] {
				return nil, false
			}
			d := declared[id]
			if d == nil || d.Type != "Declare Object List Variable" {
				return nil, false
			}
			init, ok := input(d.ID, "Initial Value")
			if !ok {
				return nil, true // declared empty
			}
			return objectsOf(init, depth+1)
		}
		return nil, false
	}
	// boolOf resolves a Branch condition: a never-set global boolean's declared value.
	boolOf := func(c sgConn) (bool, bool) {
		n := nodes[c.Origin]
		if n == nil || n.Type != "Get Bool Variable" {
			return false, false
		}
		id, ok := n.param("Identifier")
		if !ok || setVars[id] {
			return false, false
		}
		d := declared[id]
		if d == nil || d.Type != "Declare Bool Variable" {
			return false, false
		}
		if sc, ok := d.param("Scope"); ok && sc != "1" {
			return false, false
		}
		if _, wired := input(d.ID, "Initial Value"); wired {
			return false, false
		}
		v, ok := d.param("Initial Value")
		if !ok {
			return false, true // the default of a bool is false
		}
		b, err := strconv.ParseBool(v)
		return b, err == nil
	}
	steps := 0
	var walk func(id int, loopItem []int)
	walk = func(id int, loopItem []int) {
		steps++
		n := nodes[id]
		if n == nil || steps > nodeGraphMaxWalkNodes {
			return
		}
		switch n.Type {
		case "On Round Start", "On Game Start":
			for _, d := range next(id, "EventTriggered") {
				walk(d, nil)
			}
		case "Wait For N Seconds":
			for _, d := range next(id, "ActionComplete") {
				walk(d, loopItem)
			}
		case "Branch":
			c, ok := input(id, "Condition")
			if !ok {
				return
			}
			b, ok := boolOf(c)
			if !ok {
				return
			}
			pin := "Execute If False"
			if b {
				pin = "Execute If True"
			}
			for _, d := range next(id, pin) {
				walk(d, loopItem)
			}
		case "For Each Object":
			c, ok := input(id, "Objects")
			if !ok {
				return
			}
			objs, ok := objectsOf(c, 0)
			if !ok {
				return
			}
			for _, d := range next(id, "Execute Per Object") {
				walkLoopBody(d, id, objs, nodes, input, out)
			}
		case "Delete Object":
			c, ok := input(id, deleteObjectPin)
			if !ok {
				return
			}
			if r := nodes[c.Origin]; r != nil && r.Type == "Object Reference" {
				if objs, ok := objectsOf(c, 0); ok {
					for _, o := range objs {
						out[o] = true
					}
				}
			}
			for _, d := range next(id, "ActionComplete") {
				walk(d, loopItem)
			}
		}
	}
	for i := range g.Nodes {
		if t := g.Nodes[i].Type; t == "On Round Start" || t == "On Game Start" {
			walk(g.Nodes[i].ID, nil)
		}
	}
}

// walkLoopBody marks `objs` deleted when the loop body's node is a Delete Object whose Object is
// the loop's Current Object (For Each Object `loop`).
func walkLoopBody(id, loop int, objs []int, nodes map[int]*sgNode, input func(int, string) (sgConn, bool), out map[int]bool) {
	n := nodes[id]
	if n == nil || n.Type != "Delete Object" {
		return
	}
	c, ok := input(id, deleteObjectPin)
	if !ok || c.Origin != loop || c.OriginPin != "Current Object" {
		return
	}
	for _, o := range objs {
		out[o] = true
	}
}
