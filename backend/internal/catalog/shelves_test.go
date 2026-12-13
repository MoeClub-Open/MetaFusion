package catalog

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/metafusion/metafusion-app/migrations"
)

func presetBySlug(t *testing.T, slug string) Shelf {
	t.Helper()
	shelves, err := shelfSeeds()
	if err != nil {
		t.Fatal(err)
	}
	for _, sh := range shelves {
		if sh.Slug == slug {
			return sh
		}
	}
	t.Fatalf("missing shelf preset: %s", slug)
	return Shelf{}
}

// 白名单与求值必须一一对应：validateShelf 放行、求值却没人消费的取值就是空承诺
// （历史上 `created` 正是如此——写进库等于静默按 updated_at 排序）。
func TestShelfSortWhitelistMatchesEvaluation(t *testing.T) {
	for _, key := range shelfSortKeys {
		if err := validateShelf(Shelf{Slug: "sort-check", Names: names4("排序检查", "排序檢查", "並び順", "Sort check"), Sort: key}); err != nil {
			t.Fatalf("sort=%q 应被接受，实际被拒：%v", key, err)
		}
		if got := shelfOrderClause(key); got == "" {
			t.Fatalf("sort=%q 被白名单接受，却没有求值实现（空承诺）", key)
		}
	}
	// 非法取值仍要拒，且只暴露稳定码（错误串就是机器码本身）。
	err := validateShelf(Shelf{Slug: "sort-check", Names: names4("排序检查", "排序檢查", "並び順", "Sort check"), Sort: "newest"})
	if err == nil || err.Error() != "invalid_sort" {
		t.Fatalf("非法 sort 必须以 invalid_sort 拒绝，实际：%v", err)
	}
}

// query 形状校验是系统货架与用户首页分区共用的同一份检查（validateShelfQuery）：
// 空白码与非法字段码一律拒绝，否则就是"写进去必然取不到值"的空承诺
// （shelfFilter 会把空白项整条丢掉）。
func TestShelfQueryShapeValidation(t *testing.T) {
	base := Shelf{Slug: "query-check", Names: names4("形状检查", "形狀檢查", "形チェック", "Query check"), Sort: "updated"}
	// 空 query 表示收录全部作品，必须仍然放行。
	if err := validateShelf(base); err != nil {
		t.Fatalf("空 query 应被接受：%v", err)
	}
	for _, tc := range []struct {
		name  string
		query ShelfQuery
		want  string
	}{
		{"无效实体种类", ShelfQuery{Kinds: []string{"work", "album"}}, "invalid_kind"},
		{"空标签码", ShelfQuery{Tags: []string{"film", " "}}, "invalid_tags"},
		{"非法字段码", ShelfQuery{Fields: map[string][]string{"Not-A-Code": {"x"}}}, "invalid_fields"},
		{"空字段取值", ShelfQuery{Fields: map[string][]string{"tags": {""}}}, "invalid_fields"},
		{"非法词表键", ShelfQuery{VocabTerms: map[string][]string{"-bad": {"x"}}}, "invalid_vocab_terms"},
		{"空关系码", ShelfQuery{Relations: []string{""}}, "invalid_relations"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sh := base
			sh.Query = tc.query
			err := validateShelf(sh)
			if err == nil || err.Error() != tc.want {
				t.Fatalf("got %v want %s", err, tc.want)
			}
		})
	}
}

func TestShelfKindsAndAlbumDefaults(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	album := f.save(Entity{Kind: "work", Title: "Album", Attributes: map[string]any{"creation_form": "original_album"}})
	song := f.save(Entity{Kind: "work", Title: "Song", Attributes: map[string]any{"creation_form": "song"}})
	x := f.save(Entity{Kind: "expression", Title: "Recording", WorkID: song.ID})
	r := f.save(Entity{Kind: "release", Title: "Release", Subjects: []Subject{{WorkID: album.ID, Role: "primary"}, {WorkID: song.ID, Role: "compilation", Position: 1}}})
	m := f.save(Entity{Kind: "medium", Title: "Disc", ReleaseID: r.ID})
	track := f.save(Entity{Kind: "track", Title: "Track", MediumID: m.ID, Position: 1, Contents: []Inclusion{{ExpressionID: x.ID, Position: 1}}})
	music := presetBySlug(t, "music")
	if got := shelfItemIDs(t, f, ctx, music); !reflect.DeepEqual(got, []string{album.ID}) {
		t.Fatalf("default music items = %v", got)
	}
	// 单类型与混合分区不能共用缓存，total 在截断前计算。
	for _, tc := range []struct {
		kinds []string
		total int
		first string
	}{
		{nil, 2, album.ID},
		{[]string{"track"}, 1, track.ID},
		{[]string{"expression", "track"}, 2, x.ID},
	} {
		sh := Shelf{Query: ShelfQuery{Kinds: tc.kinds}, Sort: "title"}
		got, err := f.s.getOrEvalShelf(ctx, "test", sh, 1, 0, false)
		if err != nil || got.total != tc.total || len(got.items) != 1 || got.items[0].ID != tc.first {
			t.Fatalf("kinds=%v total=%d items=%v err=%v", tc.kinds, got.total, got.items, err)
		}
	}
}

// 翻页仍按该分区的完整规则求值，偏移改变不能污染预览或改变总数。
func TestShelfFeedPagesKeepCompoundFilters(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	save := func(title, kind, tag string) Entity {
		return f.save(Entity{Kind: "agent", Title: title, Attributes: map[string]any{
			"agent_type": kind, "tags": []string{tag},
		}})
	}
	save("A", "person", "live")
	save("B", "organization", "studio")
	first := save("C", "organization", "live")
	second := save("D", "organization", "tour")
	sh := presetBySlug(t, "films")
	sh.Slug, sh.Sort = "live-organizers", "title"
	sh.Query = ShelfQuery{Kinds: []string{"agent"}, Tags: []string{"tour", "live"},
		VocabTerms: map[string][]string{"agent_type": {"organization"}}}
	if _, err := f.s.CreateShelf(ctx, sh); err != nil {
		t.Fatal(err)
	}
	for _, page := range []struct {
		offset int
		want   string
	}{{0, first.ID}, {1, second.ID}, {0, first.ID}} {
		got, _, err := f.s.EvaluateShelfFeed(ctx, sh.Slug, 1, page.offset, nil)
		if err != nil || len(got) != 1 || got[0].Total != 2 || len(got[0].Items) != 1 || got[0].Items[0].ID != page.want {
			t.Fatalf("offset=%d got=%v err=%v", page.offset, got, err)
		}
	}
}

func TestAlbumShelfMigrationPreservesOverrides(t *testing.T) {
	f := newFixture(t)
	sql, err := migrations.FS.ReadFile("000053_album_shelf.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	previous := `{"vocab_terms":{"creation_form":["song","single","ep","original_album","doujin_album","soundtrack","compilation_album","music_video","music"]}}`
	seed, _ := json.Marshal(presetBySlug(t, "music").Query)
	custom := `{"tags":["live"],"vocab_terms":{"creation_form":["song"]}}`
	for _, tc := range []struct{ before, want string }{{previous, string(seed)}, {custom, custom}} {
		if _, err := f.s.DB.Exec("UPDATE catalog.shelves SET query=$1 WHERE slug='music'", tc.before); err != nil {
			t.Fatal(err)
		}
		if _, err := f.s.DB.Exec(string(sql)); err != nil {
			t.Fatal(err)
		}
		var ok bool
		if err := f.s.DB.QueryRow("SELECT query=$1::jsonb FROM catalog.shelves WHERE slug='music'", tc.want).Scan(&ok); err != nil || !ok {
			t.Fatalf("music migration before=%s err=%v", tc.before, err)
		}
	}
}

// created 必须真的按创建时间倒序。实体表没有 created_at 列，实现取的是 UUIDv7 id 的字节序，
// 所以这条用例同时钉住「实体 id 仍由 NewV7 生成」这一前提：改回随机 id 它会红。
func TestShelfSortCreatedOrdersByCreationTime(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	older := f.save(Entity{Kind: "work", Title: "货架排序甲", Attributes: map[string]any{"tags": []any{"novel"}}})
	// UUIDv7 的时间戳是毫秒级：同一毫秒内两条的顺序由随机位决定，跨毫秒才稳定可比。
	time.Sleep(5 * time.Millisecond)
	newer := f.save(Entity{Kind: "work", Title: "货架排序乙", Attributes: map[string]any{"tags": []any{"novel"}}})

	// 让先建的那条变成「后更新」的：updated 与 created 的顺序因此相反。
	renamed := older
	renamed.Title = "货架排序甲（改名）"
	if _, err := f.s.Save(ctx, Edit{Entity: renamed, ExpectedVersion: older.Version,
		EditNote: "夹具：制造 updated 与 created 相反的顺序", Sources: fixtureSources()}, f.u); err != nil {
		t.Fatalf("更新首条实体：%v", err)
	}

	sh, err := f.s.CreateShelf(ctx, Shelf{
		Slug:  "sort-created-check",
		Names: names4("排序检查", "排序檢查", "並び順", "Sort check"),
		Query: ShelfQuery{Tags: []string{"novel"}},
		Sort:  "created",
	})
	if err != nil {
		t.Fatalf("建货架：%v", err)
	}

	created := shelfItemIDs(t, f, ctx, sh)
	if len(created) != 2 || created[0] != newer.ID || created[1] != older.ID {
		t.Fatalf("sort=created 应按创建时间倒序 [新, 旧]，实际 %v（新=%s 旧=%s）", created, newer.ID, older.ID)
	}
	// 同一规则重复求值必须同序（id 唯一，序是确定的）。
	if again := shelfItemIDs(t, f, ctx, sh); len(again) != 2 || again[0] != created[0] || again[1] != created[1] {
		t.Fatalf("sort=created 重复求值结果不稳定：%v vs %v", created, again)
	}

	// 同一批数据换成 updated：顺序必须反过来，证明两者不是同一条路径。
	sh.Sort = "updated"
	if _, err := f.s.UpdateShelf(ctx, sh.ID, sh); err != nil {
		t.Fatalf("改货架排序方式：%v", err)
	}
	updated := shelfItemIDs(t, f, ctx, sh)
	if len(updated) != 2 || updated[0] != older.ID || updated[1] != newer.ID {
		t.Fatalf("sort=updated 应按最后更新时间倒序 [后改, 后建]，实际 %v", updated)
	}
}

// shelfItemIDs 取货架求值结果的 id 序列（匿名视角：只见 published）。
func shelfItemIDs(t *testing.T, f fixture, ctx context.Context, sh Shelf) []string {
	t.Helper()
	items, err := f.s.ListShelfItems(ctx, sh, 10, nil)
	if err != nil {
		t.Fatalf("货架求值：%v", err)
	}
	out := make([]string, 0, len(items))
	for _, e := range items {
		out = append(out, e.ID)
	}
	return out
}

// CountShelfItems 返回规则命中的真实总数，不受 ListShelfItems 的 limit 限制：
// 首页数量徽标据此显示实际筛选结果，而不是受限后的条数。
func TestCountShelfItemsIgnoresLimit(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	// 保存 4 部音乐作品（隔离库中只有这些 music）。
	const total = 4
	for i := 0; i < total; i++ {
		f.save(Entity{Kind: "work", Title: "计数音乐" + string(rune('1'+i)), Attributes: map[string]any{"tags": []any{"music"}}})
	}
	sh := Shelf{Slug: "count-check", Names: names4("计数检查", "計數檢查", "集計チェック", "Count check"),
		Sort: "updated", Query: ShelfQuery{Tags: []string{"music"}}}

	// limit=2 时列表只给 2 条。
	items, err := f.s.ListShelfItems(ctx, sh, 2, nil)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("受限列表应返回 2，实际 %d", len(items))
	}
	// 计数不受 limit 限制，返回全部 4 部。
	got, err := f.s.CountShelfItems(ctx, sh, nil)
	if err != nil {
		t.Fatalf("count: %v", err)
	}
	if got != total {
		t.Fatalf("total=%d，应 %d", got, total)
	}
}

func TestTrimShelfFeedEntityAndCacheKey(t *testing.T) {
	sh := Shelf{
		Slug: "custom",
		Sort: "updated",
		Query: ShelfQuery{
			Fields:     map[string][]string{"language": {"ja"}},
			VocabTerms: map[string][]string{"creation_form": {"tv_anime"}},
		},
	}
	in := Entity{
		ID:    "11111111-1111-1111-1111-111111111111",
		Kind:  "work",
		Title: "Base",
		Translations: map[string]Translation{
			"zh-CN": {Title: "译名", Nonofficial: true, Summary: "long summary", Body: "long article body", Aliases: []string{"alias"}},
		},
		Attributes: map[string]any{
			"creation_form":  "tv_anime",
			"content_rating": "r18",
			"tags":           []string{"anime"},
			"language":       "ja",
			"infobox":        []any{"heavy"},
		},
		ExternalLinks: []ExternalLink{{Kind: "bangumi", URL: "https://bgm.tv/subject/1"}},
		Pictures:      []Picture{{URL: "https://example.test/1.jpg"}, {URL: "https://example.test/2.jpg"}},
	}
	trimmed := trimShelfFeedEntity(in, sh)
	if trimmed.Translations["zh-CN"].Title != "译名" || !trimmed.Translations["zh-CN"].Nonofficial {
		t.Fatalf("expected title and nonofficial preserved, got %+v", trimmed.Translations["zh-CN"])
	}
	if trimmed.Translations["zh-CN"].Body != "" || trimmed.Translations["zh-CN"].Summary != "" || len(trimmed.Translations["zh-CN"].Aliases) != 0 {
		t.Fatalf("expected heavy translation fields stripped, got %+v", trimmed.Translations["zh-CN"])
	}
	if len(trimmed.Pictures) != 1 || trimmed.Pictures[0].URL != "https://example.test/1.jpg" {
		t.Fatalf("expected only cover picture kept, got %+v", trimmed.Pictures)
	}
	if trimmed.ExternalLinks != nil || trimmed.Attributes["infobox"] != nil {
		t.Fatalf("expected heavy links/infobox stripped, got links=%+v attrs=%+v", trimmed.ExternalLinks, trimmed.Attributes)
	}
	if trimmed.Attributes["creation_form"] != "tv_anime" || trimmed.Attributes["content_rating"] != "r18" || trimmed.Attributes["language"] != "ja" {
		t.Fatalf("expected card and queried attrs preserved, got %+v", trimmed.Attributes)
	}
	if shelfEvalCacheKey(sh, 14, 0, false) == shelfEvalCacheKey(sh, 14, 0, true) {
		t.Fatal("cache key must separate hideAdult states")
	}
	var args []any
	where := strings.Join(shelfFilter(sh, &args, "e"), " AND ")
	if !strings.Contains(where, "e.document->'attributes'->>'creation_form' = ANY(") {
		t.Fatalf("expected literal creation_form predicate for partial index match, got %s", where)
	}
}
