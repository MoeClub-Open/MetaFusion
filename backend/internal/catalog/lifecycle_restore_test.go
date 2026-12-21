package catalog

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

// 与 Save 等夹具一致，便于直接构建测试事实，不在正式服务保留单对象写入入口。
func (s *Store) Lifecycle(ctx context.Context, id string, input LifecycleEdit, u User) (Entity, error) {
	var e Entity
	err := s.writeCatalog(ctx, func(tx *sql.Tx) error {
		if err := setCatalogVersionActor(ctx, tx, u, nil, input.EditNote); err != nil {
			return err
		}
		var err error
		e, err = s.lifecycleTx(ctx, tx, id, input, u)
		return err
	})
	return e, err
}

// 保持测试与合入器同样的显式事务边界，确保失败时实体、关系、审计一并回滚。
func restoreLifecycleFixture(f fixture, id string, version int64, u User) error {
	ctx := context.Background()
	return f.s.writeCatalog(ctx, func(tx *sql.Tx) error {
		return f.s.restoreLifecycleTx(ctx, tx, id, version, u, "restore test", fixtureSources())
	})
}

func TestPostgresLifecycleRestoreCascade(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Album"})
	release := f.save(Entity{Kind: "release", Title: "Standard", Subjects: []Subject{{WorkID: work.ID, Role: "primary", Position: 1}}})
	saveCredit := func(name string) Relation {
		t.Helper()
		agent := f.save(Entity{Kind: "agent", Title: name})
		r, err := f.s.SaveRelation(ctx, RelationEdit{Relation: Relation{SourceID: release.ID, TargetID: agent.ID,
			Type: "published_by", Position: 7, Attributes: map[string]any{"region": "JP"}}}, f.u)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	dropped, cascaded := saveCredit("Dropped label"), saveCredit("Restored label")
	deleter := User{ID: newID(), FromPAT: true, Permissions: []string{PermissionEntityDelete}}
	restorer := User{ID: newID(), FromPAT: true, Permissions: []string{PermissionEntityRestore}}
	if _, err := f.s.Lifecycle(ctx, release.ID, LifecycleEdit{ExpectedVersion: release.Version, TargetID: work.ID}, deleter); !errors.Is(err, errForbidden) {
		t.Fatalf("delete scope cannot merge: %v", err)
	}
	if _, err := f.s.Lifecycle(ctx, release.ID, LifecycleEdit{ExpectedVersion: release.Version}, restorer); !errors.Is(err, errForbidden) {
		t.Fatalf("restore scope cannot delete: %v", err)
	}
	// 同一事务先独立删去一条关系。两条关系均出现在正式合入的 before_document。
	var deleted Entity
	err := f.s.writeCatalog(ctx, func(tx *sql.Tx) error {
		if err := f.s.deleteRelationTx(ctx, tx, dropped.ID, dropped.Version, "drop", nil, f.u); err != nil {
			return err
		}
		var err error
		deleted, err = f.s.lifecycleTx(ctx, tx, release.ID, LifecycleEdit{ExpectedVersion: release.Version}, deleter)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var logged bool
	err = f.s.DB.QueryRowContext(ctx, `SELECT EXISTS(
		SELECT 1 FROM catalog.revisions r JOIN catalog.outbox o ON o.entity_id::text=r.target_id AND o.version=r.version
		WHERE r.target_id=$1 AND r.version=$2 AND r.snapshot->>'cascade_entity_id'=$3
		  AND o.type='relation.deleted' AND o.payload=r.snapshot AND r.actor_id=$4)`,
		cascaded.ID, cascaded.Version+1, release.ID, deleter.ID).Scan(&logged)
	if err != nil || !logged {
		t.Fatalf("missing deletion audit or outbox: %v", err)
	}
	if err := restoreLifecycleFixture(f, release.ID, deleted.Version, deleter); !errors.Is(err, errForbidden) {
		t.Fatalf("delete scope cannot restore: %v", err)
	}
	if err := restoreLifecycleFixture(f, release.ID, release.Version, restorer); !errors.Is(err, errVersionConflict) {
		t.Fatalf("stale restore must fail: %v", err)
	}
	if err := restoreLifecycleFixture(f, release.ID, deleted.Version, restorer); err != nil {
		t.Fatal(err)
	}
	active, err := get(ctx, f.s.DB, release.ID)
	if err != nil || active.State != "active" || active.Version != deleted.Version+1 || active.CreatedBy != release.CreatedBy ||
		len(active.Subjects) != 1 || active.Subjects[0].WorkID != work.ID || active.Subjects[0].Role != "primary" || active.Subjects[0].Position != 1 {
		t.Fatalf("release structure not restored: %+v %v", active, err)
	}
	relations, err := relationsWithEndpoint(ctx, f.s.DB, active.ID)
	cascaded.Version += 2
	if err != nil || len(relations) != 1 || encode(relations[0]) != encode(cascaded) {
		t.Fatalf("unexpected restored relations: %+v %v", relations, err)
	}
	if err := restoreLifecycleFixture(f, release.ID, deleted.Version, restorer); !errors.Is(err, errInvalidState) {
		t.Fatalf("repeated restore must fail: %v", err)
	}
	var restoredAudits int
	err = f.s.DB.QueryRowContext(ctx, `SELECT count(*) FROM catalog.revisions
		WHERE target_id IN ($1,$2) AND actor_id=$3 AND edit_note='restore test' AND sources=$4::jsonb`,
		release.ID, cascaded.ID, restorer.ID, encode(fixtureSources())).Scan(&restoredAudits)
	if err != nil || restoredAudits != 2 {
		t.Fatalf("restoration sources or attribution lost: %d %v", restoredAudits, err)
	}
	// 恢复权限不能用于自行提交另一份文档覆盖活动态。
	err = f.s.writeCatalog(ctx, func(tx *sql.Tx) error {
		_, err := f.s.saveEntityTx(ctx, tx, Edit{Entity: active, ExpectedVersion: active.Version}, restorer)
		return err
	})
	if !errors.Is(err, errForbidden) {
		t.Fatalf("restore must not grant ordinary edit: %v", err)
	}
}

func TestPostgresLifecycleRestoreInactiveEndpointRollsBack(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Work"})
	agent := f.save(Entity{Kind: "agent", Title: "Composer"})
	r, err := f.s.SaveRelation(ctx, RelationEdit{Relation: Relation{Type: "composed_by", SourceID: work.ID, TargetID: agent.ID}}, f.u)
	if err != nil {
		t.Fatal(err)
	}
	deleted := f.retire(agent)
	f.retire(work)
	if err := restoreLifecycleFixture(f, deleted.ID, deleted.Version, f.u); err == nil {
		t.Fatal("must reject an inactive source")
	}
	got, err := get(ctx, f.s.DB, agent.ID)
	if err != nil || got.State != "deleted" || got.Version != deleted.Version {
		t.Fatalf("partially restored record: %+v %v", got, err)
	}
	if _, err := relationByID(ctx, f.s.DB, r.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("dangling relation: %v", err)
	}
	var extra int
	err = f.s.DB.QueryRowContext(ctx, `SELECT count(*) FROM catalog.revisions WHERE target_id=$1 AND version>$2`, deleted.ID, deleted.Version).Scan(&extra)
	if err != nil || extra != 0 {
		t.Fatalf("rolled back revisions: %d %v", extra, err)
	}
}

func TestPostgresLifecycleRestorePriorCascadeAndMerge(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Earlier title"})
	agent := f.save(Entity{Kind: "agent", Title: "Composer"})
	r, err := f.s.SaveRelation(ctx, RelationEdit{Relation: Relation{Type: "composed_by", SourceID: work.ID, TargetID: agent.ID}}, f.u)
	if err != nil {
		t.Fatal(err)
	}
	// 复现旧版同一事务先删边再删实体且关系无独立修订的写法，不修改历史表。
	if err := f.s.writeCatalog(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM catalog.relations WHERE id=$1", r.ID); err != nil {
			return err
		}
		_, err := f.s.lifecycleTx(ctx, tx, work.ID, LifecycleEdit{ExpectedVersion: work.Version}, f.u)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := restoreLifecycleFixture(f, work.ID, work.Version+1, f.u); err != nil {
		t.Fatal(err)
	}
	if got, err := relationByID(ctx, f.s.DB, r.ID); err != nil || got.TargetID != agent.ID || got.Version != r.Version+2 {
		t.Fatalf("old cascade not restored: %+v %v", got, err)
	}
	// 合并迁移引用，只能以合并权限执行。合并后的重定向不能按删除快照恢复。
	merger := User{ID: newID(), FromPAT: true, Permissions: []string{PermissionEntityMerge}}
	target := f.save(Entity{Kind: "work", Title: "Current title"})
	merged, err := f.s.Lifecycle(ctx, work.ID, LifecycleEdit{ExpectedVersion: work.Version + 2, TargetID: target.ID}, merger)
	if err != nil || merged.State != "merged" {
		t.Fatalf("merge-only actor: %+v %v", merged, err)
	}
	if err := restoreLifecycleFixture(f, merged.ID, merged.Version, f.u); !errors.Is(err, errInvalidState) {
		t.Fatalf("merge redirect must not be restored: %v", err)
	}
	if got, err := relationByID(ctx, f.s.DB, r.ID); err != nil || got.SourceID != target.ID {
		t.Fatalf("merged edge lost: %+v %v", got, err)
	}
}

func TestPostgresLifecycleRestoreTrackContents(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Song"})
	expression := f.save(Entity{Kind: "expression", Title: "Live recording", WorkID: work.ID})
	release := f.save(Entity{Kind: "release", Title: "Album", Subjects: []Subject{{WorkID: work.ID, Role: "primary"}}})
	medium := f.save(Entity{Kind: "medium", Title: "Disc", ReleaseID: release.ID, Attributes: map[string]any{"format": "cd"}})
	track := f.save(Entity{Kind: "track", Title: "Song", MediumID: medium.ID, Contents: []Inclusion{{
		ExpressionID: expression.ID, Position: 2, Locator: Locator{"relative_to": "track", "time_start_ms": 30}, Sources: fixtureSources(),
	}}})
	deleted := f.retire(track)
	if got, err := get(ctx, f.s.DB, track.ID); err != nil || len(got.Contents) != 0 {
		t.Fatalf("track still includes deleted mappings: %+v %v", got.Contents, err)
	}
	if err := restoreLifecycleFixture(f, track.ID, deleted.Version, f.u); err != nil {
		t.Fatal(err)
	}
	got, err := get(ctx, f.s.DB, track.ID)
	if err != nil || got.MediumID != medium.ID || encode(got.Contents) != encode(track.Contents) {
		t.Fatalf("restored inclusion or locator changed: %+v %v", got, err)
	}
}

// 每条由生命周期动作派生的修订都需要关联原始提交，才能从关系历史追踪作者。
func TestPostgresLifecycleRestoreWorkspaceAttribution(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	work := f.save(Entity{Kind: "work", Title: "Original work"})
	agent := f.save(Entity{Kind: "agent", Title: "Author"})
	credit, err := f.s.SaveRelation(ctx, RelationEdit{Relation: Relation{Type: "written_by", SourceID: work.ID, TargetID: agent.ID}}, f.u)
	if err != nil {
		t.Fatal(err)
	}
	for i, action := range []string{"delete", "restore"} {
		u := User{ID: newID(), Username: action, FromPAT: true, CatalogReviewExempt: true,
			Permissions: []string{lifecyclePermission(action)}}
		preview, err := f.s.LifecycleImpact(ctx, work.ID, action, "", 10, 0, u)
		if err != nil || preview.Blocked || preview.Total != 1 || preview.Items[0].ID != credit.ID {
			t.Fatalf("%s preview: %+v %v", action, preview, err)
		}
		w := testWorkspace(t, f, u)
		saved := testWorkspaceSave(t, f, w, u, WorkspaceOperation{Target: "entity", ID: work.ID,
			Action: action, ExpectedVersion: &preview.Version, ImpactFingerprint: preview.Fingerprint, Sources: fixtureSources()})
		w, c := testWorkspaceCommit(t, f, saved.Workspace, u, action)
		result, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), u)
		if err != nil || !result.Applied {
			t.Fatalf("%s push failed: %v", action, err)
		}
		var n int
		err = f.s.DB.QueryRowContext(ctx, `SELECT count(*) FROM catalog.revisions r
			JOIN catalog.revision_commits rc ON rc.revision_id=r.id
			WHERE rc.commit_id=$1 AND r.actor_id=$2 AND r.target_id IN ($3,$4) AND r.version=$5`,
			c.ID, u.ID, work.ID, credit.ID, i+2).Scan(&n)
		if err != nil || n != 2 {
			t.Fatalf("%s source commit associated with %d revisions: %v", action, n, err)
		}
	}
}
