package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func loadFixtureBytes(t *testing.T) []byte {
	t.Helper()
	fixturePath := filepath.Join("testdata", "artera-mars-aiaa.valid.json")
	data, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("failed to read fixture %s: %v", fixturePath, err)
	}
	return data
}

func TestValidArteraMarsAIAAFixture(t *testing.T) {
	data := loadFixtureBytes(t)
	g, err := ParseGraph(data)
	if err != nil {
		t.Fatalf("expected valid Artera/Mars/AIAA fixture to pass, got error: %v", err)
	}
	if g.SchemaVersion != "1.0.0" {
		t.Fatalf("expected schema_version 1.0.0, got %q", g.SchemaVersion)
	}
	if g.Root != "Person:nicholas-romero" {
		t.Fatalf("expected root Person:nicholas-romero, got %q", g.Root)
	}
	if len(g.Nodes) != 11 {
		t.Fatalf("expected 11 nodes, got %d", len(g.Nodes))
	}
	if len(g.Edges) != 12 {
		t.Fatalf("expected 12 edges, got %d", len(g.Edges))
	}
}

func TestRejectCaseVariantRootKey(t *testing.T) {
	valid := string(loadFixtureBytes(t))

	// Top-level case variant: "Root" instead of "root" (Go encoding/json normally accepts this!).
	badRoot := strings.Replace(valid, `"root":`, `"Root":`, 1)
	if badRoot == valid {
		t.Fatal("failed to construct Root case-variant payload")
	}
	_, err := ParseGraph([]byte(badRoot))
	if err == nil {
		t.Fatal("expected ParseGraph to REJECT case-variant \"Root\" key, but it succeeded")
	}
	if !errors.Is(err, ErrUnknownOrCaseMismatchKey) {
		t.Fatalf("expected ErrUnknownOrCaseMismatchKey, got: %v", err)
	}

	// Nested case variant: "Label" instead of "label" inside a node object.
	badNested := strings.Replace(valid, `"label":`, `"Label":`, 1)
	_, err = ParseGraph([]byte(badNested))
	if err == nil {
		t.Fatal("expected ParseGraph to REJECT nested case-variant \"Label\" key, but it succeeded")
	}
	if !errors.Is(err, ErrUnknownOrCaseMismatchKey) {
		t.Fatalf("expected ErrUnknownOrCaseMismatchKey for nested key, got: %v", err)
	}
}

func TestRejectDuplicateKey(t *testing.T) {
	valid := string(loadFixtureBytes(t))

	// Top-level duplicate "root" key.
	dupTop := strings.Replace(
		valid,
		`"root": "Person:nicholas-romero",`,
		`"root": "Person:nicholas-romero", "root": "Person:shen-ge",`,
		1,
	)
	if dupTop == valid {
		t.Fatal("failed to construct duplicate top-level key payload")
	}
	_, err := ParseGraph([]byte(dupTop))
	if err == nil {
		t.Fatal("expected ParseGraph to REJECT duplicate top-level key, but it succeeded")
	}
	if !errors.Is(err, ErrDuplicateKey) {
		t.Fatalf("expected ErrDuplicateKey, got: %v", err)
	}

	// Nested duplicate "path" key inside provenance.
	dupNested := strings.Replace(
		valid,
		`"path": "Person/nicholas-romero.md"`,
		`"path": "Person/nicholas-romero.md", "path": "Person/other.md"`,
		1,
	)
	_, err = ParseGraph([]byte(dupNested))
	if err == nil {
		t.Fatal("expected ParseGraph to REJECT duplicate nested key, but it succeeded")
	}
	if !errors.Is(err, ErrDuplicateKey) {
		t.Fatalf("expected ErrDuplicateKey for nested duplicate, got: %v", err)
	}
}

func TestBFS2HopsFromBakerLecture(t *testing.T) {
	g, err := ParseGraph(loadFixtureBytes(t))
	if err != nil {
		t.Fatalf("unexpected parse error: %v", err)
	}

	seed := "Relationship:nicholas-romero-shen-ge-baker-lecture"
	res, err := SubgraphBFS(g, seed, 2)
	if err != nil {
		t.Fatalf("SubgraphBFS failed: %v", err)
	}

	requiredNodes := []string{
		"Relationship:nicholas-romero-shen-ge-baker-lecture",
		"Person:nicholas-romero",
		"Person:shen-ge",
		"Person:heddin",
		"Organization:rice-university",
		"Organization:baker-institute",
		"Event:becoming-martian-2026-02-19",
	}
	for _, id := range requiredNodes {
		hop, ok := res.Hops[id]
		if !ok {
			t.Errorf("expected node %q in 2-hop BFS subgraph, but it was missing", id)
			continue
		}
		if hop > 2 {
			t.Errorf("expected node %q within 2 hops, got hop=%d", id, hop)
		}
	}

	// Paper is 2 hops away via Shen Ge and Heddin (WaitingToRead).
	if hop, ok := res.Hops["Paper:artera-2026-aiaa-v2"]; !ok || hop != 2 {
		t.Errorf("expected Paper:artera-2026-aiaa-v2 at hop 2, got ok=%v hop=%d", ok, hop)
	}

	// Nodes 3 hops away must NOT be included in a 2-hop BFS.
	excludedNodes := []string{
		"Person:raphael",
		"Organization:artera",
		"ResearchQuestion:rq-0003",
	}
	for _, id := range excludedNodes {
		if hop, ok := res.Hops[id]; ok {
			t.Errorf("expected 3-hop node %q to be excluded from 2-hop BFS, but found at hop=%d", id, hop)
		}
	}

	md := FormatMarkdown(res)
	for _, needle := range []string{
		"# Subgraph Summary: `Relationship:nicholas-romero-shen-ge-baker-lecture`",
		"Nicholas Romero",
		"Shen Ge",
		"Heddin",
		"Rice University",
		"Baker Institute for Public Policy",
		"Becoming Martian Civic Scientist Lecture",
	} {
		if !strings.Contains(md, needle) {
			t.Errorf("expected Markdown summary to contain %q", needle)
		}
	}
}

func TestRejectSchemaConstraintViolations(t *testing.T) {
	valid := string(loadFixtureBytes(t))

	cases := []struct {
		name    string
		mutate  func(string) string
		wantErr error
	}{
		{
			name: "wrong schema_version",
			mutate: func(s string) string {
				return strings.Replace(s, `"1.0.0"`, `"2.0.0"`, 1)
			},
			wantErr: ErrSchemaValidation,
		},
		{
			name: "missing required key",
			mutate: func(s string) string {
				return strings.Replace(s, `"root": "Person:nicholas-romero",`, "", 1)
			},
			wantErr: ErrMissingRequiredKey,
		},
		{
			name: "invalid date format",
			mutate: func(s string) string {
				return strings.Replace(s, `"2026-02-19"`, `"02/19/2026"`, 1)
			},
			wantErr: ErrSchemaValidation,
		},
		{
			name: "unknown node structural key",
			mutate: func(s string) string {
				return strings.Replace(s, `"label": "Nicholas Romero",`, `"label": "Nicholas Romero", "extra_structural": "nope",`, 1)
			},
			wantErr: ErrUnknownOrCaseMismatchKey,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseGraph([]byte(tc.mutate(valid)))
			if err == nil {
				t.Fatalf("expected error %v, got nil", tc.wantErr)
			}
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("expected error %v, got %v", tc.wantErr, err)
			}
		})
	}
}
