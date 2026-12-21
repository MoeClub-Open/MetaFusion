package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
)

func lifecycleCredit(t *testing.T, f fixture, work, agent Entity) Relation {
	t.Helper()
	edge, err := f.s.SaveRelation(context.Background(), RelationEdit{Relation: Relation{SourceID: work.ID, TargetID: agent.ID, Type: "written_by"}}, f.u)
	if err != nil {
		t.Fatal(err)
	}
	return edge
}

// 即使具备免审权，操作人仍要逐阶段满足正式关系删除权限。审核人也必须有该权限。
func TestPostgresWorkspaceRelationDeleteScope(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	work := f.save(Entity{Kind: "work", Title: "Written work"})
	agent := f.save(Entity{Kind: "agent", Title: "Author"})
	edge := lifecycleCredit(t, f, work, agent)
	editor := reviewEditor()
	editor.FromPAT, editor.CatalogReviewExempt = true, true
	op := WorkspaceOperation{Target: "relation", ID: edge.ID, Action: "delete", ExpectedVersion: &edge.Version}
	w := testWorkspace(t, f, editor)
	stage := func(u User) error {
		_, err := f.s.SaveWorkspaceChanges(ctx, w.ID, WorkspaceChanges{ExpectedVersion: w.Version, Operations: []WorkspaceOperation{op}}, u)
		return err
	}
	if err := stage(editor); !errors.Is(err, errForbidden) {
		t.Fatalf("edit-only: %v", err)
	}
	only := editor
	only.Permissions = []string{PermissionRelationDelete}
	only.CatalogReviewExempt = false
	stale := edge.Version + 1
	op.ExpectedVersion = &stale
	if err := stage(only); !errors.Is(err, errVersionConflict) {
		t.Fatalf("stale: %v", err)
	}
	op.ExpectedVersion = &edge.Version
	saved := testWorkspaceSave(t, f, w, only, op)
	w, _ = testWorkspaceCommit(t, f, saved.Workspace, only, "Remove credit")
	if _, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), editor); !errors.Is(err, errForbidden) {
		t.Fatalf("revoked: %v", err)
	}
	out, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), only)
	if err != nil || out.Applied || out.PullRequest == nil {
		t.Fatalf("PR: %v", err)
	}
	pr := out.PullRequest
	in := PullRequestMerge{ExpectedVersion: pr.Version, ExpectedHead: pr.SourceHeadID}
	reviewer := reviewEditor()
	reviewer.Permissions = []string{PermissionReviewManage}
	if _, err = f.s.MergePullRequest(ctx, pr.ID, in, reviewer); !errors.Is(err, errForbidden) {
		t.Fatalf("review alone: %v", err)
	}
	if _, err = relationByID(ctx, f.s.DB, edge.ID); err != nil {
		t.Fatal("edge lost before merge", err)
	}
	reviewer.Permissions = append(reviewer.Permissions, PermissionRelationDelete)
	if _, err = f.s.MergePullRequest(ctx, pr.ID, in, reviewer); err != nil {
		t.Fatal(err)
	}
	if _, err = relationByID(ctx, f.s.DB, edge.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("edge retained", err)
	}
}

func TestPostgresWorkspaceLifecycleFingerprintAtReview(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	work := f.save(Entity{Kind: "work", Title: "Before review"})
	deleter := reviewEditor()
	deleter.Permissions = []string{PermissionEntityDelete}
	w := testWorkspace(t, f, deleter, work)
	op := WorkspaceOperation{Target: "entity", ID: work.ID, Action: "delete"}
	saved := testWorkspaceSave(t, f, w, deleter, op)
	w, _ = testWorkspaceCommit(t, f, saved.Workspace, deleter, "Retire work")
	out, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), deleter)
	if err != nil || out.Applied || out.PullRequest == nil {
		t.Fatal("expected review", err)
	}
	pr := out.PullRequest
	if len(pr.Changes) != 1 || lifecycleOf(pr.Changes[0].Document) == nil {
		t.Fatal("frozen PR omitted delete action")
	}
	// 源版本未变化，PR 等待期间新加了一条边。
	edge := lifecycleCredit(t, f, work, f.save(Entity{Kind: "agent", Title: "New author"}))
	before := factCounts(t, f.s)
	_, err = f.s.MergePullRequest(ctx, pr.ID, PullRequestMerge{ExpectedVersion: pr.Version, ExpectedHead: pr.SourceHeadID}, f.u)
	if err == nil || err.Error() != "lifecycle_impact_conflict" || factCounts(t, f.s) != before {
		t.Fatal("stale impact applied", err)
	}
	if _, err = relationByID(ctx, f.s.DB, edge.ID); err != nil {
		t.Fatal(err)
	}
	// 重新预览并暂存必须产生新提交，不改动旧 PR 的冻结快照。
	saved = testWorkspaceSave(t, f, w, deleter, op)
	w, _ = testWorkspaceCommit(t, f, saved.Workspace, deleter, "Include new author")
	out, err = f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), deleter)
	if err != nil || out.PullRequest == nil || out.PullRequest.SourceHeadID == pr.SourceHeadID {
		t.Fatal("refresh PR", err)
	}
	pr = out.PullRequest
	if _, err = f.s.MergePullRequest(ctx, pr.ID, PullRequestMerge{ExpectedVersion: pr.Version, ExpectedHead: pr.SourceHeadID}, f.u); err != nil {
		t.Fatal(err)
	}
	if _, err = f.s.GetPullRequest(ctx, pr.ID, User{}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("merged deletion became public: %v", err)
	}
	if replay, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), deleter); err != nil || !replay.Applied {
		t.Fatal("push replay failed", err)
	}
}

func TestPostgresWorkspaceMergeAndDedupe(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	work := f.save(Entity{Kind: "work", Title: "Original work"})
	keep := f.save(Entity{Kind: "agent", Title: "Keep"})
	lose := f.save(Entity{Kind: "agent", Title: "Duplicate"})
	retained := lifecycleCredit(t, f, work, keep)
	duplicate := lifecycleCredit(t, f, work, lose)
	w := testWorkspace(t, f, f.u, keep)
	saved := testWorkspaceSave(t, f, w, f.u, workspaceUpdate(keep, patchValue("/title", "Canonical")),
		WorkspaceOperation{Target: "relation", Action: "delete", ID: duplicate.ID},
		WorkspaceOperation{Target: "entity", Action: "merge", ID: lose.ID, TargetID: keep.ID})
	w, _ = testWorkspaceCommit(t, f, saved.Workspace, f.u, "Deduplicate and merge")
	if _, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), f.u); err != nil {
		t.Fatal(err)
	}
	canonical, err := f.s.Resolve(ctx, lose.ID, nil)
	if err != nil || canonical.ID != keep.ID || canonical.Title != "Canonical" {
		t.Fatal("wrong canonical", err)
	}
	edges, err := relationsWithEndpoint(ctx, f.s.DB, work.ID)
	if err != nil || len(edges) != 1 || edges[0].ID != retained.ID {
		t.Fatal("unexpected relations", edges, err)
	}
}

func TestPostgresWorkspaceRejectUnpreviewedCascade(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	work := f.save(Entity{Kind: "work", Title: "Retiring"})
	agent := f.save(Entity{Kind: "agent", Title: "Another author"})
	w := testWorkspace(t, f, f.u)
	saved := testWorkspaceSave(t, f, w, f.u, WorkspaceOperation{Target: "entity", ID: work.ID, Action: "delete"},
		WorkspaceOperation{Target: "relation", Ref: "credit", Action: "create", Document: json.RawMessage(encode(Relation{Type: "written_by", SourceID: work.ID, TargetID: agent.ID}))})
	w, _ = testWorkspaceCommit(t, f, saved.Workspace, f.u, "Incompatible changes")
	before := factCounts(t, f.s)
	_, err := f.s.PushWorkspace(ctx, w.ID, pushWorkspaceInput(w), f.u)
	if err == nil || err.Error() != "lifecycle_impact_conflict" || factCounts(t, f.s) != before {
		t.Fatal("unpreviewed cascade", err)
	}
}
