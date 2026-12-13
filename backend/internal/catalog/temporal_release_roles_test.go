package catalog

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestTemporalReleaseRoleDiffIgnoresPresentation(t *testing.T) {
	a := TemporalAgentFact{RelationID: "r1", AgentID: "a", SourceOrigin: "relation", Title: "Publisher", Channel: "store"}
	b := TemporalAgentFact{RelationID: "r2", AgentID: "a", SourceOrigin: "relation", Title: "Publisher", Channel: "direct"}
	before := EntityAsOfResponse{Kind: "release", Publishers: []TemporalAgentFact{a, b}, PublisherState: "confirmed"}
	after := before
	stamp := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	a.Title, a.RecordedAt = "Localized title", &stamp
	after.Publishers = []TemporalAgentFact{b, a}
	if diffs := diffTemporalSnapshots(before, after); len(diffs) != 0 {
		t.Fatalf("reordered or relabeled facts caused a false diff: %+v", diffs)
	}
	after.Publishers[1].Channel = "retail"
	if diffs := diffTemporalSnapshots(before, after); len(diffs) != 1 || diffs[0].Field != "publishers" {
		t.Fatalf("changed channel missing: %+v", diffs)
	}
}

// 联合发行、同一主体多渠道及地区运营交接必须保留每一条关系的身份和有效期。
func TestPostgresTemporalReleaseRoles(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Regional service"})
	release := f.save(Entity{
		Kind: "release", Title: "Multi-region edition",
		Subjects:   []Subject{{WorkID: work.ID, Role: "primary", Position: 1}},
		Attributes: map[string]any{"edition_date": "2021-02-04"},
	})
	agent := func(title string) Entity {
		return f.save(Entity{Kind: "agent", Title: title, Attributes: map[string]any{"agent_type": "organization"}})
	}
	main, partner, overseas := agent("Main publisher"), agent("Partner"), agent("Overseas publisher")
	add := func(kind string, target Entity, attrs map[string]any) Relation {
		t.Helper()
		r, err := f.s.SaveRelation(ctx, RelationEdit{
			Relation: Relation{Type: kind, SourceID: release.ID, TargetID: target.ID, Attributes: attrs},
			EditNote: "release role", Sources: fixtureSources(),
		}, f.u)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	store := add("published_by", main, map[string]any{"region": "JP", "channel": "store"})
	direct := add("published_by", main, map[string]any{"region": "JP", "channel": "direct"})
	joint := add("published_by", partner, map[string]any{"region": "JP"})
	us := add("published_by", overseas, map[string]any{"region": "US", "platform": "ios"})
	old := add("operated_by", main, map[string]any{"region": "JP", "credit_role": "beta", "valid_from": "2021-02-04", "valid_to": "2022-01-01"})
	next := add("operated_by", main, map[string]any{"region": "JP", "credit_role": "live", "begin_date": "2022-01-01", "end_date": "2023-12-31"})

	cmp, err := f.s.EntityTemporalCompare(ctx, work.ID, TemporalCompareQuery{From: "2021-12-31", To: "2022-01-01", Region: "JP"}, &f.u)
	if err != nil {
		t.Fatal(err)
	}
	for _, snap := range []EntityAsOfResponse{cmp.FromSnapshot, cmp.ToSnapshot} {
		if len(snap.Releases) != 1 || len(snap.Releases[0].Publishers) != 3 || len(snap.Publishers) != 3 {
			t.Fatalf("lost a co-publisher or a distinct channel: %+v", snap.Publishers)
		}
		for _, r := range []Relation{store, direct, joint} {
			if !slices.ContainsFunc(snap.Publishers, func(p TemporalAgentFact) bool {
				return p.RelationID == r.ID && p.SourceOrigin == "relation" && p.AgentID == r.TargetID && p.Channel == attrString(r.Attributes, "channel")
			}) {
				t.Fatalf("missing publisher %s: %+v", r.ID, snap.Publishers)
			}
		}
		if _, leaked := snap.Entities[overseas.ID]; leaked {
			t.Fatal("out-of-scope publisher included in entity summaries")
		}
	}
	idx := slices.IndexFunc(cmp.FieldChanges, func(d TemporalFieldDiff) bool { return d.Field == "release.operators" && d.ReleaseID == release.ID })
	if idx < 0 {
		t.Fatalf("same-agent role transition missing: %+v", cmp.FieldChanges)
	}
	before, _ := cmp.FieldChanges[idx].FromValue.([]TemporalAgentFact)
	after, _ := cmp.FieldChanges[idx].ToValue.([]TemporalAgentFact)
	if len(before) != 1 || before[0].RelationID != old.ID || before[0].ValidTo != "2022-01-01" ||
		len(after) != 1 || after[0].RelationID != next.ID || after[0].BeginDate != "2022-01-01" ||
		after[0].EndDate != "2023-12-31" || after[0].ValidTo != "" || after[0].CreditRole != "live" || after[0].Title != main.Title {
		t.Fatalf("incomplete role diff: %+v => %+v", before, after)
	}

	for _, id := range []string{work.ID, release.ID} {
		snap, err := f.s.EntityAsOf(ctx, id, TemporalAsOfQuery{At: "2022", Region: "US", Platform: "ios"}, &f.u)
		if err != nil {
			t.Fatal(err)
		}
		if len(snap.Publishers) != 1 || snap.Publishers[0].RelationID != us.ID || len(snap.Operators) != 0 {
			t.Fatalf("wrong regional roles for %s: %+v %+v", id, snap.Publishers, snap.Operators)
		}
		if id == release.ID && (len(snap.ActiveRelations) != 1 || snap.ActiveRelations[0].Key != us.ID) {
			t.Fatalf("semantic links do not match publisher scope: %+v", snap.ActiveRelations)
		}
	}
	// 终止日未知时，已结束的运营关系不可显示为「确认仍在运营」。
	add("operated_by", partner, map[string]any{"region": "JP", "valid_from": "2024-01-01", "ended": true})
	snap, err := f.s.EntityAsOf(ctx, work.ID, TemporalAsOfQuery{At: "2024-06-01", Region: "JP"}, &f.u)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Operators) != 1 || !snap.Operators[0].Ended || snap.OperatorState != "disputed" || !slices.Contains(snap.DisputedFields, "operators") {
		t.Fatalf("uncertain end date lost: %+v %v %v", snap.Operators, snap.OperatorState, snap.DisputedFields)
	}
}
