package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"

	"github.com/metafusion/metafusion-app/internal/migrator"
	"github.com/metafusion/metafusion-app/internal/testutil"
	"github.com/metafusion/metafusion-app/migrations"
)

func TestPostgresReleaseRoleMigration(t *testing.T) {
	ctx := context.Background()
	db := testutil.Database(t)
	if err := migrator.New(db, catalogMigrationsBefore(t, "000054")).Up(ctx); err != nil {
		t.Fatal(err)
	}
	// 在 053 建立真实的目录 head，让断言同时覆盖历史版本和新提交的 before_document。
	s := &Store{DB: db}
	agent, work, release, other, deleted, existing := newID(), newID(), newID(), newID(), newID(), newID()
	d := Defaults()
	for _, code := range []string{"publisher", "operator"} {
		d.Fields[code] = Field{Type: "entity", Enabled: true, Kinds: []string{"agent"}, ApplicableKinds: []string{"release"}}
	}
	template := d.Templates["release"]
	template.Sections = append(template.Sections,
		Section{Names: template.Names, Fields: []string{"publisher", "operator"}},
		Section{Names: template.Names, Fields: []string{"publisher", "isbn", "operator", "barcode"}})
	template.Columns = []string{"operator", "catalog_number", "publisher"}
	template.BadgeFields = []string{"publisher", "edition_type"}
	template.FacetFields = []string{"country", "operator"}
	d.Templates["release"] = template
	edge := Relation{ID: existing, Version: 3, Type: "published_by", SourceID: release, TargetID: agent,
		Position: 7, Attributes: map[string]any{"region": "JP", "valid_from": "2020-01-01"}}
	if err := s.writeCatalog(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO catalog.definition_config(document,etag) VALUES($1,'old')`, encode(d)); err != nil {
			return err
		}
		for _, e := range []Entity{
			{ID: agent, Kind: "agent", State: "active"},
			{ID: work, Kind: "work", State: "active"},
			{ID: release, Kind: "release", State: "active", Attributes: map[string]any{"publisher": agent, "operator": agent, "catalog_number": "CAT-1"}},
			{ID: other, Kind: "release", State: "active", Attributes: map[string]any{"publisher": agent}},
			{ID: deleted, Kind: "release", State: "deleted", Attributes: map[string]any{"publisher": agent}},
		} {
			e.Version, e.Title, e.CreatedBy = 4, e.ID, agent
			if _, err := tx.Exec(`INSERT INTO catalog.entities(id,kind,version,title,state,created_by,document)
				VALUES($1,$2,4,$3,$4,$5,$6)`, e.ID, e.Kind, e.Title, e.State, e.CreatedBy, encode(e)); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(`INSERT INTO catalog.release_subjects(release_id,work_id,role,position,attributes)
			VALUES($1,$2,'main',1,'{"scope":"retained"}')`, release, work); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO catalog.relations(id,version,type,source_id,target_id,document)
			VALUES($1,3,'published_by',$2,$3,$4)`, existing, release, agent, encode(edge))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var oldHead string
	if err := db.QueryRow("SELECT commit_id FROM catalog.catalog_head").Scan(&oldHead); err != nil {
		t.Fatal(err)
	}
	check := func(query string, args ...any) {
		t.Helper()
		var ok bool
		if err := db.QueryRow(query, args...).Scan(&ok); err != nil || !ok {
			t.Fatalf("assertion failed (%v): %s", err, query)
		}
	}
	migration, err := migrations.FS.ReadFile("000054_release_role_relations.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	// 故意制造无法无损转换的配置和事实，各自回滚，再在同一基线执行正式升级。
	for _, tc := range []struct{ setup, want string }{
		{`UPDATE catalog.entities SET state='deleted' WHERE kind='agent'`, "active agent"},
		{`UPDATE catalog.relations SET source_id=target_id,target_id=source_id`, "reversed release role"},
		{`UPDATE catalog.entities SET document=jsonb_set(document,'{attributes,attribute_history}','[{"field":"publisher"}]') WHERE kind='release'`, "attribute_history"},
		{`UPDATE catalog.definition_config SET document=jsonb_set(document,'{relations,operated_by,enabled}','false')`, "operated_by"},
		{`UPDATE catalog.definition_config SET document=jsonb_set(document,'{relations,operated_by,max_outgoing}','1')`, "constrained relation"},
		{`UPDATE catalog.definition_config SET document=jsonb_set(document,'{fields,publisher,type}','"text"')`, "custom field"},
		{`UPDATE catalog.definition_config SET document=jsonb_set(document,'{fields,published_by}','{}')`, "reserved relation names"},
		{`UPDATE catalog.definition_config SET document=jsonb_set(document,'{fields,operated_by}','{}')`, "reserved relation names"},
		{`UPDATE catalog.definition_config SET document=jsonb_set(document,'{templates,release,match}','[{"field":"operator","operator":"exists"}]')`, "template release"},
		{`INSERT INTO catalog.user_preferences(user_id,home_shelves) VALUES(gen_random_uuid(),'{"sections":[{"slug":"mine","query":{"fields":{"publisher":["x"]}}}]}')`, "personal shelf mine"},
		{`INSERT INTO catalog.shelves(slug,query) VALUES('custom','{"fields":{"operator":["x"]}}')`, "shelf custom"},
		// 最末一步写搜索事件失败时，已经写入的关系、修订、提交也必须一起回滚。
		{`ALTER TABLE catalog.outbox ADD CONSTRAINT simulate_outbox_failure CHECK(type <> 'relation.saved')`, "simulate_outbox_failure"},
	} {
		tx, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(tc.setup); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		_, err = tx.Exec(string(migration))
		tx.Rollback()
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("want %q, got %v", tc.want, err)
		}
		check(`SELECT commit_id=$1 AND (SELECT version=53 FROM catalog.schema_contract)
			AND (SELECT etag='old' FROM catalog.definition_config) AND (SELECT count(*)=1 FROM catalog.relations)
			AND NOT EXISTS(SELECT FROM catalog.revisions) AND NOT EXISTS(SELECT FROM catalog.outbox)
			AND (SELECT bool_and(version=4) FROM catalog.entities)
			FROM catalog.catalog_head`, oldHead)
	}
	if err := migrator.New(db, catalogMigrationsBefore(t, "000055")).Up(ctx); err != nil {
		t.Fatal(err)
	}
	check(`SELECT count(*)=3 AND count(*) FILTER(WHERE type='operated_by' AND source_id=$1)=1
		AND count(*) FILTER(WHERE type='published_by' AND source_id=$2)=1
		AND bool_and(target_id=$3) FROM catalog.relations`, release, other, agent)
	check(`SELECT version=3 AND document=$2::jsonb FROM catalog.relations WHERE id=$1`, existing, encode(edge))
	check(`SELECT version=4 AND document->'attributes' ? 'publisher' FROM catalog.entities WHERE id=$1`, deleted)
	check(`SELECT c.parent_id=$1 AND c.actor_id='system' AND c.snapshot_scope='catalog' AND o.operation='integrate'
		FROM catalog.catalog_head h JOIN catalog.commits c ON c.id=h.commit_id JOIN catalog.commit_operations o ON o.commit_id=c.id`, oldHead)
	check(`SELECT v.document=o.before_document AND o.base_version=4 AND o.before_document->'attributes' ?& ARRAY['publisher','operator']
		AND o.after_document->'attributes'='{"catalog_number":"CAT-1"}' AND o.after_document->>'version'='5'
		AND o.after_document->'subjects'=o.before_document->'subjects' AND o.after_document#>>'{subjects,0,attributes,scope}'='retained'
		FROM catalog.catalog_versions c JOIN catalog.catalog_record_versions v USING(sequence)
		JOIN catalog.commit_objects o USING(target,target_id) JOIN catalog.catalog_head h ON h.commit_id=o.commit_id
		WHERE c.commit_id=$1 AND o.target_id=$2`, oldHead, release)
	check(`SELECT count(*)=4 AND count(*) FILTER(WHERE v.target='relation' AND o.base_version=0 AND o.before_document IS NULL)=2
		AND bool_and(v.document=o.after_document AND r.snapshot=v.document AND b.payload=v.document AND b.type=v.target||'.saved')
		FROM catalog.catalog_head h JOIN catalog.catalog_versions c USING(commit_id) JOIN catalog.catalog_record_versions v USING(sequence)
		JOIN catalog.commit_objects o ON o.commit_id=h.commit_id AND o.target_id=v.target_id
		JOIN catalog.revision_commits rc ON rc.commit_id=h.commit_id
		JOIN catalog.revisions r ON r.id=rc.revision_id AND r.target_id=v.target_id::text
		JOIN catalog.outbox b ON b.entity_id=r.target_id AND b.version=r.version`)
	check(`SELECT NOT EXISTS(SELECT FROM catalog.pending_record_versions)`)
	var raw []byte
	if err := db.QueryRow(`SELECT document FROM catalog.definition_config WHERE etag<>'old'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var updated Definitions
	if err := json.Unmarshal(raw, &updated); err != nil {
		t.Fatal(err)
	}
	if err := updated.Validate(); err != nil {
		t.Fatal(err)
	}
	got := updated.Templates["release"]
	if len(got.Sections) != len(template.Sections)-1 || strings.Join(got.Sections[len(got.Sections)-1].Fields, ",") != "isbn,barcode" ||
		strings.Join(got.Columns, ",") != "catalog_number" || strings.Join(got.BadgeFields, ",") != "edition_type" ||
		strings.Join(got.FacetFields, ",") != "country" || updated.Fields["publisher"].Type != "" || updated.Fields["operator"].Type != "" {
		t.Fatalf("unexpected migrated template: %+v", got)
	}
}
