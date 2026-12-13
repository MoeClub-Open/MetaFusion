package catalog

import (
	"context"
	"reflect"
	"testing"
)

func TestInclusionEmptyLocatorIdentity(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	track := Entity{Kind: "track", Title: "Track", State: "active", MediumID: id,
		Contents: []Inclusion{{ExpressionID: id, Position: 1}, {ExpressionID: id, Position: 2, Locator: Locator{}}}}
	err := Defaults().validateEntity(track, func(string, []string) error { return nil }, false)
	if err == nil || err.Error() != "duplicate_content" {
		t.Fatalf("nil and empty locator both denote the whole recording: %v", err)
	}
}

func TestMergeTrackInclusions(t *testing.T) {
	a := Source{Kind: "url", Citation: "A", URL: "https://example.org/credits"}
	b := Source{Kind: "url", Citation: "B", URL: a.URL}
	target := Inclusion{ExpressionID: "A", Position: 2, Sources: []Source{a}}
	matching := Inclusion{ExpressionID: "A", Position: 2, Sources: []Source{a, b}, Locator: Locator{}, Attributes: map[string]any{}}
	part := Inclusion{ExpressionID: "A", Position: 1, Locator: Locator{"relative_to": "track", "time_start_ms": 30}}
	merged, err := mergeTrackInclusions("T", []Inclusion{target}, []Inclusion{part, matching})
	if err != nil || len(merged) != 2 || !reflect.DeepEqual(merged[0], part) || !reflect.DeepEqual(merged[1].Sources, []Source{a, b}) {
		t.Fatalf("slices and sources: %#v, %v", merged, err)
	}
	repeated, err := mergeTrackInclusions("T", merged, []Inclusion{part, matching})
	if err != nil || !reflect.DeepEqual(repeated, merged) {
		t.Fatalf("repeating an identical merge changed the result: %#v, %v", repeated, err)
	}
	for _, other := range []Inclusion{
		{ExpressionID: "B", Position: 2},
		{ExpressionID: "A", Position: 3, Locator: Locator{}},
		{ExpressionID: "A", Position: 2, Attributes: map[string]any{"note": "conflict"}},
		{ExpressionID: "A", Position: 2, Locator: part.Locator},
	} {
		if rows, err := mergeTrackInclusions("T", []Inclusion{target}, []Inclusion{other}); rows != nil || err == nil || err.Error() != "merge_content_conflict" {
			t.Fatalf("must reject ambiguous inclusion %#v: %#v, %v", other, rows, err)
		}
	}
}

func TestPostgresMergeTrackInclusions(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Song"})
	x := f.save(Entity{Kind: "expression", Title: "Recording A", WorkID: work.ID})
	y := f.save(Entity{Kind: "expression", Title: "Recording B", WorkID: work.ID})
	release := f.save(Entity{Kind: "release", Title: "Album", Subjects: []Subject{{WorkID: work.ID, Role: "primary"}}})
	medium := f.save(Entity{Kind: "medium", Title: "Disc", ReleaseID: release.ID})
	saveTrack := func(title string, items ...Inclusion) Entity {
		return f.save(Entity{Kind: "track", Title: title, MediumID: medium.ID, Contents: items})
	}
	merge := func(a, b Entity) error {
		_, err := f.s.Lifecycle(ctx, a.ID, LifecycleEdit{ExpectedVersion: a.Version, TargetID: b.ID, EditNote: "merge recordings"}, f.u)
		return err
	}
	getTrack := func(track Entity) Entity {
		t.Helper()
		got, err := f.s.Get(ctx, track.ID, nil)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	// 改写表达身份后两个位置指向同一切片。整个生命周期事务必须回滚，包括其他受影响的 Track。
	first := saveTrack("First", Inclusion{ExpressionID: x.ID, Position: 1})
	collision := saveTrack("Both", Inclusion{ExpressionID: x.ID, Position: 1}, Inclusion{ExpressionID: y.ID, Position: 2})
	if err := merge(x, y); err == nil || err.Error() != "merge_content_conflict" || errDetails(err)["track_id"] != collision.ID {
		t.Fatalf("expected inclusion conflict on expression merge: %v", err)
	}
	for _, track := range []Entity{first, collision} {
		got := getTrack(track)
		if got.Version != track.Version || len(got.Contents) != len(track.Contents) || got.Contents[0].ExpressionID != x.ID {
			t.Fatalf("failed merge changed dependent track: %+v", got)
		}
	}
	if got, err := f.s.Get(ctx, x.ID, nil); err != nil || got.State != "active" || got.Version != x.Version {
		t.Fatalf("failed merge changed source: %+v, %v", got, err)
	}

	// 相同表达的不同合法切片必须保留；相同切片的两条来源也都应在目标读取时可见。
	a := Source{Kind: "publication", Citation: "Sleeve"}
	b := Source{Kind: "publication", Citation: "Booklet"}
	part := Inclusion{ExpressionID: x.ID, Position: 1, Locator: Locator{"relative_to": "track", "time_start_ms": 0, "time_end_ms": 30}}
	common := Inclusion{ExpressionID: x.ID, Position: 2, Locator: Locator{"relative_to": "track", "time_start_ms": 60, "time_end_ms": 90}, Sources: []Source{a}}
	target := saveTrack("Target", common)
	common.Sources = []Source{a, b}
	source := saveTrack("Source", part, common)
	if err := merge(source, target); err != nil {
		t.Fatal(err)
	}
	got := getTrack(target)
	if got.Version != target.Version+1 || len(got.Contents) != 2 || got.Contents[0].Position != 1 || got.Contents[1].Position != 2 ||
		!reflect.DeepEqual(got.Contents[1].Sources, []Source{a, b}) {
		t.Fatalf("incomplete merged contents: %+v", got)
	}
}
