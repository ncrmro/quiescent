package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"regexp"
	"sort"
	"strings"
)

var (
	// ErrDuplicateKey is returned when a JSON object contains duplicate keys.
	ErrDuplicateKey = errors.New("duplicate JSON key")
	// ErrUnknownOrCaseMismatchKey is returned when a JSON object contains an unexpected or wrong-case key.
	ErrUnknownOrCaseMismatchKey = errors.New("unknown or case-mismatched JSON key")
	// ErrMissingRequiredKey is returned when a JSON object omits a required schema key.
	ErrMissingRequiredKey = errors.New("missing required JSON key")
	// ErrSchemaValidation is returned when decoded values violate MinimalOntologyGraph constraints.
	ErrSchemaValidation = errors.New("schema validation failed")
)

var (
	idPattern     = regexp.MustCompile(`^[A-Z][A-Za-z0-9]*:[a-z0-9][a-z0-9-]*$`)
	pascalPattern = regexp.MustCompile(`^[A-Z][A-Za-z0-9]*$`)
	datePattern   = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

// Graph matches the shared ultra-minimal Draft-07 graph.schema.json (schema_version 1.0.0).
type Graph struct {
	SchemaVersion string `json:"schema_version"`
	Root          string `json:"root"`
	Nodes         []Node `json:"nodes"`
	Edges         []Edge `json:"edges"`
}

// Node represents an ontology entity in the graph.
type Node struct {
	ID         string         `json:"id"`
	Type       string         `json:"type"`
	Label      string         `json:"label"`
	Text       string         `json:"text,omitempty"`
	Properties map[string]any `json:"properties"`
	Provenance Provenance     `json:"provenance"`
}

// Edge represents a typed directed relationship between two nodes.
type Edge struct {
	ID         string         `json:"id"`
	From       string         `json:"from"`
	To         string         `json:"to"`
	Type       string         `json:"type"`
	Properties map[string]any `json:"properties"`
	Provenance Provenance     `json:"provenance"`
}

// Provenance identifies the source repository and file path for a node or edge.
type Provenance struct {
	Repo    string `json:"repo"`
	Ref     string `json:"ref,omitempty"`
	Path    string `json:"path"`
	Locator string `json:"locator,omitempty"`
}

// SubgraphResult is the output of a bounded BFS query.
type SubgraphResult struct {
	SeedID  string         `json:"seed_id"`
	MaxHops int            `json:"max_hops"`
	Hops    map[string]int `json:"hops"`
	Graph   Graph          `json:"graph"`
}

type objectSchema struct {
	allowed  map[string]bool
	required []string
	children map[string]string
}

var strictSchemas = map[string]objectSchema{
	"$": {
		allowed:  setOf("schema_version", "root", "nodes", "edges"),
		required: []string{"schema_version", "root", "nodes", "edges"},
		children: map[string]string{
			"nodes": "node",
			"edges": "edge",
		},
	},
	"node": {
		allowed:  setOf("id", "type", "label", "text", "properties", "provenance"),
		required: []string{"id", "type", "label", "properties", "provenance"},
		children: map[string]string{
			"properties": "open_map",
			"provenance": "provenance",
		},
	},
	"edge": {
		allowed:  setOf("id", "from", "to", "type", "properties", "provenance"),
		required: []string{"id", "from", "to", "type", "properties", "provenance"},
		children: map[string]string{
			"properties": "open_map",
			"provenance": "provenance",
		},
	},
	"provenance": {
		allowed:  setOf("repo", "ref", "path", "locator"),
		required: []string{"repo", "path"},
	},
}

func setOf(keys ...string) map[string]bool {
	m := make(map[string]bool, len(keys))
	for _, k := range keys {
		m[k] = true
	}
	return m
}

// ValidateStrictJSON scans raw JSON tokens using json.Decoder.Token() BEFORE
// json.Unmarshal so that:
//  1. Exact-case key matching is enforced (rejecting Go's case-insensitive
//     struct field matching, e.g. "Root" vs "root").
//  2. Duplicate keys in any JSON object are rejected.
//  3. Required keys for every schema object are verified present.
//  4. Trailing tokens after the root JSON value are rejected.
func ValidateStrictJSON(data []byte) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	tok, err := dec.Token()
	if err != nil {
		return fmt.Errorf("json syntax error: %w", err)
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return fmt.Errorf("%w: root JSON value must be an object", ErrSchemaValidation)
	}
	if err := scanObjectStrict(dec, "$", "$"); err != nil {
		return err
	}
	if extra, err := dec.Token(); err != io.EOF {
		return fmt.Errorf("%w: unexpected trailing JSON token %v", ErrSchemaValidation, extra)
	}
	return nil
}

func scanObjectStrict(dec *json.Decoder, schemaKey, path string) error {
	isOpen := schemaKey == "open_map"
	var spec objectSchema
	if !isOpen {
		var ok bool
		spec, ok = strictSchemas[schemaKey]
		if !ok {
			return fmt.Errorf("%w: unexpected nested object at %s", ErrSchemaValidation, path)
		}
	}
	seen := make(map[string]bool)

	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return fmt.Errorf("json syntax error at %s: %w", path, err)
		}
		key, ok := tok.(string)
		if !ok {
			return fmt.Errorf("expected string key at %s, got %T", path, tok)
		}
		if seen[key] {
			return fmt.Errorf("%w: %q at %s", ErrDuplicateKey, key, path)
		}
		if !isOpen && !spec.allowed[key] {
			return fmt.Errorf("%w: %q at %s", ErrUnknownOrCaseMismatchKey, key, path)
		}
		seen[key] = true

		childSchema := ""
		if isOpen {
			childSchema = "open_map"
		} else {
			childSchema = spec.children[key]
		}
		childPath := path + "." + key
		if err := scanValueStrict(dec, childSchema, childPath); err != nil {
			return err
		}
	}

	// Consume closing '}'
	endTok, err := dec.Token()
	if err != nil {
		return fmt.Errorf("json syntax error closing %s: %w", path, err)
	}
	if d, ok := endTok.(json.Delim); !ok || d != '}' {
		return fmt.Errorf("expected '}' at %s, got %v", path, endTok)
	}

	for _, req := range spec.required {
		if !seen[req] {
			return fmt.Errorf("%w: %q at %s", ErrMissingRequiredKey, req, path)
		}
	}
	return nil
}

func scanValueStrict(dec *json.Decoder, childSchema, path string) error {
	tok, err := dec.Token()
	if err != nil {
		return fmt.Errorf("json syntax error at %s: %w", path, err)
	}
	delim, isDelim := tok.(json.Delim)
	if !isDelim {
		// Primitive value (string, number, bool, null)
		return nil
	}
	switch delim {
	case '{':
		if childSchema == "" {
			return fmt.Errorf("%w: unexpected object at %s", ErrSchemaValidation, path)
		}
		return scanObjectStrict(dec, childSchema, path)
	case '[':
		idx := 0
		for dec.More() {
			elemPath := fmt.Sprintf("%s[%d]", path, idx)
			if err := scanValueStrict(dec, childSchema, elemPath); err != nil {
				return err
			}
			idx++
		}
		endTok, err := dec.Token()
		if err != nil {
			return fmt.Errorf("json syntax error closing array %s: %w", path, err)
		}
		if d, ok := endTok.(json.Delim); !ok || d != ']' {
			return fmt.Errorf("expected ']' at %s, got %v", path, endTok)
		}
		return nil
	default:
		return fmt.Errorf("unexpected delimiter %q at %s", delim, path)
	}
}

// ParseGraph strictly validates JSON keys and schema rules, then decodes into Graph.
func ParseGraph(data []byte) (*Graph, error) {
	if err := ValidateStrictJSON(data); err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()

	var g Graph
	if err := dec.Decode(&g); err != nil {
		return nil, fmt.Errorf("json decode error: %w", err)
	}
	if err := ValidateGraph(&g); err != nil {
		return nil, err
	}
	return &g, nil
}

// LoadGraphFile reads and strictly validates a graph.json file from disk.
func LoadGraphFile(path string) (*Graph, error) {
	var (
		data []byte
		err  error
	)
	if path == "-" {
		data, err = io.ReadAll(os.Stdin)
	} else {
		data, err = os.ReadFile(path)
	}
	if err != nil {
		return nil, err
	}
	return ParseGraph(data)
}

// ValidateGraph enforces value-level and referential invariants from graph.schema.json.
func ValidateGraph(g *Graph) error {
	if g.SchemaVersion != "1.0.0" {
		return fmt.Errorf("%w: schema_version must be \"1.0.0\", got %q", ErrSchemaValidation, g.SchemaVersion)
	}
	if !idPattern.MatchString(g.Root) {
		return fmt.Errorf("%w: root %q does not match id pattern", ErrSchemaValidation, g.Root)
	}
	if g.Nodes == nil || len(g.Nodes) < 1 {
		return fmt.Errorf("%w: nodes must be a non-empty array", ErrSchemaValidation)
	}
	if g.Edges == nil {
		return fmt.Errorf("%w: edges must be an array (not null)", ErrSchemaValidation)
	}

	nodeIDs := make(map[string]bool, len(g.Nodes))
	for i, n := range g.Nodes {
		if !idPattern.MatchString(n.ID) {
			return fmt.Errorf("%w: nodes[%d].id %q does not match id pattern", ErrSchemaValidation, i, n.ID)
		}
		if nodeIDs[n.ID] {
			return fmt.Errorf("%w: duplicate node id %q", ErrSchemaValidation, n.ID)
		}
		nodeIDs[n.ID] = true

		if !pascalPattern.MatchString(n.Type) {
			return fmt.Errorf("%w: nodes[%d].type %q must be PascalCase", ErrSchemaValidation, i, n.Type)
		}
		if len(n.Label) == 0 {
			return fmt.Errorf("%w: nodes[%d].label must be non-empty", ErrSchemaValidation, i)
		}
		if n.Properties == nil {
			return fmt.Errorf("%w: nodes[%d].properties must be an object (not null)", ErrSchemaValidation, i)
		}
		if rawDate, ok := n.Properties["date"]; ok {
			if dateStr, ok := rawDate.(string); ok && dateStr != "" && !datePattern.MatchString(dateStr) {
				return fmt.Errorf("%w: nodes[%d].properties.date %q must match YYYY-MM-DD", ErrSchemaValidation, i, dateStr)
			}
		}
		if len(n.Provenance.Repo) == 0 || len(n.Provenance.Path) == 0 {
			return fmt.Errorf("%w: nodes[%d].provenance repo and path must be non-empty", ErrSchemaValidation, i)
		}
	}

	if !nodeIDs[g.Root] {
		return fmt.Errorf("%w: root %q not found in nodes", ErrSchemaValidation, g.Root)
	}

	edgeIDs := make(map[string]bool, len(g.Edges))
	for i, e := range g.Edges {
		if len(e.ID) == 0 {
			return fmt.Errorf("%w: edges[%d].id must be non-empty", ErrSchemaValidation, i)
		}
		if edgeIDs[e.ID] {
			return fmt.Errorf("%w: duplicate edge id %q", ErrSchemaValidation, e.ID)
		}
		edgeIDs[e.ID] = true

		if !idPattern.MatchString(e.From) || !idPattern.MatchString(e.To) {
			return fmt.Errorf("%w: edges[%d] from/to must match id pattern", ErrSchemaValidation, i)
		}
		if !nodeIDs[e.From] {
			return fmt.Errorf("%w: edges[%d].from %q not found in nodes", ErrSchemaValidation, i, e.From)
		}
		if !nodeIDs[e.To] {
			return fmt.Errorf("%w: edges[%d].to %q not found in nodes", ErrSchemaValidation, i, e.To)
		}
		if !pascalPattern.MatchString(e.Type) {
			return fmt.Errorf("%w: edges[%d].type %q must be PascalCase", ErrSchemaValidation, i, e.Type)
		}
		if e.Properties == nil {
			return fmt.Errorf("%w: edges[%d].properties must be an object (not null)", ErrSchemaValidation, i)
		}
		if len(e.Provenance.Repo) == 0 || len(e.Provenance.Path) == 0 {
			return fmt.Errorf("%w: edges[%d].provenance repo and path must be non-empty", ErrSchemaValidation, i)
		}
	}
	return nil
}

// SubgraphBFS performs an undirected bounded breadth-first search starting at
// seedID up to maxHops edges away (maxHops < 0 means unbounded) and returns
// the induced subgraph with deterministically sorted nodes and edges.
func SubgraphBFS(g *Graph, seedID string, maxHops int) (*SubgraphResult, error) {
	nodeByID := make(map[string]Node, len(g.Nodes))
	for _, n := range g.Nodes {
		nodeByID[n.ID] = n
	}
	if _, ok := nodeByID[seedID]; !ok {
		return nil, fmt.Errorf("seed node %q not found in graph", seedID)
	}

	adj := make(map[string][]string, len(g.Nodes))
	for _, e := range g.Edges {
		adj[e.From] = append(adj[e.From], e.To)
		adj[e.To] = append(adj[e.To], e.From)
	}
	for k := range adj {
		sort.Strings(adj[k])
	}

	hops := map[string]int{seedID: 0}
	queue := []string{seedID}

	for len(queue) > 0 {
		curr := queue[0]
		queue = queue[1:]
		depth := hops[curr]
		if maxHops >= 0 && depth >= maxHops {
			continue
		}
		for _, next := range adj[curr] {
			if _, seen := hops[next]; !seen {
				hops[next] = depth + 1
				queue = append(queue, next)
			}
		}
	}

	subNodes := make([]Node, 0, len(hops))
	for id := range hops {
		subNodes = append(subNodes, nodeByID[id])
	}
	sort.Slice(subNodes, func(i, j int) bool {
		hi, hj := hops[subNodes[i].ID], hops[subNodes[j].ID]
		if hi != hj {
			return hi < hj
		}
		return subNodes[i].ID < subNodes[j].ID
	})

	subEdges := make([]Edge, 0)
	for _, e := range g.Edges {
		if _, okFrom := hops[e.From]; okFrom {
			if _, okTo := hops[e.To]; okTo {
				subEdges = append(subEdges, e)
			}
		}
	}
	sort.Slice(subEdges, func(i, j int) bool {
		return subEdges[i].ID < subEdges[j].ID
	})

	return &SubgraphResult{
		SeedID:  seedID,
		MaxHops: maxHops,
		Hops:    hops,
		Graph: Graph{
			SchemaVersion: g.SchemaVersion,
			Root:          seedID,
			Nodes:         subNodes,
			Edges:         subEdges,
		},
	}, nil
}

// FormatMarkdown renders a SubgraphResult as a concise Markdown summary.
func FormatMarkdown(res *SubgraphResult) string {
	var b strings.Builder
	hopDesc := "unbounded"
	if res.MaxHops >= 0 {
		hopDesc = fmt.Sprintf("%d", res.MaxHops)
	}
	fmt.Fprintf(&b, "# Subgraph Summary: `%s`\n\n", res.SeedID)
	fmt.Fprintf(&b, "- **Schema Version**: `%s`\n", res.Graph.SchemaVersion)
	fmt.Fprintf(&b, "- **Hop Bound**: `%s`\n", hopDesc)
	fmt.Fprintf(&b, "- **Nodes**: %d | **Edges**: %d\n\n", len(res.Graph.Nodes), len(res.Graph.Edges))

	b.WriteString("## Nodes\n\n")
	b.WriteString("| Hop | ID | Type | Label | Provenance |\n")
	b.WriteString("| --- | --- | --- | --- | --- |\n")
	for _, n := range res.Graph.Nodes {
		prov := fmt.Sprintf("%s:%s", n.Provenance.Repo, n.Provenance.Path)
		fmt.Fprintf(&b, "| %d | `%s` | %s | %s | `%s` |\n", res.Hops[n.ID], n.ID, n.Type, n.Label, prov)
	}

	b.WriteString("\n## Edges\n\n")
	if len(res.Graph.Edges) == 0 {
		b.WriteString("_No edges in induced subgraph._\n")
	} else {
		b.WriteString("| ID | From | Type | To | Details | Provenance |\n")
		b.WriteString("| --- | --- | --- | --- | --- | --- |\n")
		for _, e := range res.Graph.Edges {
			details := formatEdgeProps(e.Properties)
			prov := fmt.Sprintf("%s:%s", e.Provenance.Repo, e.Provenance.Path)
			fmt.Fprintf(&b, "| `%s` | `%s` | `%s` | `%s` | %s | `%s` |\n", e.ID, e.From, e.Type, e.To, details, prov)
		}
	}
	return b.String()
}

func formatEdgeProps(p map[string]any) string {
	if len(p) == 0 {
		return "-"
	}
	keys := make([]string, 0, len(p))
	for k := range p {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%v", k, p[k]))
	}
	return strings.Join(parts, ", ")
}

func main() {
	filePath := flag.String("file", "", "Path to graph.json (or '-' for stdin)")
	nodeID := flag.String("node", "", "Seed node ID for bounded BFS (defaults to graph root)")
	hops := flag.Int("hops", 2, "Maximum BFS hop depth (-1 for unbounded)")
	format := flag.String("format", "md", "Output format: md or json")
	validateOnly := flag.Bool("validate-only", false, "Validate strict JSON schema and exit")
	flag.Parse()

	if *filePath == "" {
		fmt.Fprintln(os.Stderr, "usage: qgraph-go -file <graph.json> [-node <id>] [-hops 2] [-format md|json] [-validate-only]")
		os.Exit(2)
	}

	g, err := LoadGraphFile(*filePath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	if *validateOnly {
		fmt.Printf("OK: %s (%d nodes, %d edges, schema %s)\n", *filePath, len(g.Nodes), len(g.Edges), g.SchemaVersion)
		return
	}

	seed := *nodeID
	if seed == "" {
		seed = g.Root
	}
	res, err := SubgraphBFS(g, seed, *hops)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}

	switch *format {
	case "md":
		fmt.Print(FormatMarkdown(res))
	case "json":
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(res.Graph); err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			os.Exit(1)
		}
	default:
		fmt.Fprintf(os.Stderr, "error: unsupported format %q (expected md or json)\n", *format)
		os.Exit(2)
	}
}
