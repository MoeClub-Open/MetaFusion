package catalog

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/lib/pq"
)

type workspaceMergeObject struct {
	Object         WorkspaceObject
	Current        json.RawMessage
	CurrentVersion int64
	Merged         json.RawMessage
}
type collaborationAttributionKey struct{}
type collaborationReferencesKey struct{}

func collaborationAttribution(ctx context.Context, u User) User {
	if author, ok := ctx.Value(collaborationAttributionKey{}).(CollaborationAuthor); ok && author.ID != "" {
		u.ID = author.ID
		u.Username = author.Name
	}
	return u
}

// Compute a minimal object delta. Arrays have an intentional, stable boundary:
// ordered entries are resolved together, rather than merging shifted indexes.
func workspaceDocumentPatch(base, after json.RawMessage, target string) []CommitPatch {
	b, a := workspaceEditableMap(base, target), workspaceEditableMap(after, target)
	out := []CommitPatch{}
	var walk func(map[string]json.RawMessage, map[string]json.RawMessage, string)
	walk = func(before, next map[string]json.RawMessage, prefix string) {
		keys := map[string]bool{}
		for k := range before {
			keys[k] = true
		}
		for k := range next {
			keys[k] = true
		}
		for _, k := range sortedMapKeys(keys) {
			bv, bok := before[k]
			av, aok := next[k]
			if equalCommitValue(bv, bok, av, aok) {
				continue
			}
			path := prefix + "/" + strings.ReplaceAll(strings.ReplaceAll(k, "~", "~0"), "/", "~1")
			var bm, am map[string]json.RawMessage
			if bok && aok && json.Unmarshal(bv, &bm) == nil && json.Unmarshal(av, &am) == nil && bm != nil && am != nil {
				walk(bm, am, path)
				continue
			}
			p := CommitPatch{Path: path, Remove: !aok}
			if aok {
				p.Value = av
			}
			out = append(out, p)
		}
	}
	walk(b, a, "")
	return out
}
func workspaceSameFact(a, b json.RawMessage, target string) bool {
	if rawNull(a) || rawNull(b) {
		return rawNull(a) && rawNull(b)
	}
	if bytes.Equal(bytes.TrimSpace(a), bytes.TrimSpace(b)) {
		return true
	}
	if target == "entity" {
		var left, right Entity
		_ = json.Unmarshal(a, &left)
		_ = json.Unmarshal(b, &right)
		if (left.State == "deleted") != (right.State == "deleted") {
			return false
		}
	}
	return equalDocument(json.RawMessage(encode(workspaceEditableMap(a, target))), json.RawMessage(encode(workspaceEditableMap(b, target))))
}
func mergeWorkspaceObject(o WorkspaceObject, current json.RawMessage, version int64) (json.RawMessage, []WorkspaceConflict, error) {
	conflict := func(kind string) []WorkspaceConflict {
		return []WorkspaceConflict{{Target: o.Target, ID: o.ID, BaseVersion: o.BaseVersion, CurrentVersion: version, Pointer: "", Base: decodePointerValue(o.Base, !rawNull(o.Base)), Current: decodePointerValue(current, !rawNull(current)), Proposed: decodePointerValue(o.Committed, !rawNull(o.Committed)), BasePresent: !rawNull(o.Base), CurrentPresent: !rawNull(current), ProposedPresent: !rawNull(o.Committed), Remove: rawNull(o.Committed), Kind: kind}}
	}
	// 生命周期请求绑定完整快照，不能对它做逐字段自动合并或冲突覆盖。
	if m := lifecycleOf(o.Committed); m != nil {
		if m.ExpectedVersion != version || rawNull(current) {
			return nil, nil, errVersionConflict
		}
		return o.Committed, nil, nil
	}
	if workspaceSameFact(o.Base, o.Committed, o.Target) {
		return current, nil, nil
	}
	if rawNull(o.Base) {
		if rawNull(current) {
			if version > 0 {
				return current, conflict("object_deleted"), nil
			}
			return o.Committed, nil, nil
		}
		if workspaceSameFact(current, o.Committed, o.Target) {
			return current, nil, nil
		}
		return current, conflict("object_created"), nil
	}
	if rawNull(o.Committed) {
		if rawNull(current) {
			return nil, nil, nil
		}
		// 关系可能已删除后按原 ID 恢复。即使内容相同，也要用三方冲突让用户核对新版本。
		sameVersion := o.Target != "relation" || o.BaseVersion == 0 || version == o.BaseVersion
		if sameVersion && workspaceSameFact(o.Base, current, o.Target) {
			return nil, nil, nil
		}
		return current, conflict("delete_modified"), nil
	}
	if rawNull(current) {
		return nil, conflict("object_deleted"), nil
	}
	merged, conflicts, _, err := mergeCommitPatch(commitMap(json.RawMessage(o.Base)), commitMap(json.RawMessage(current)), workspaceDocumentPatch(o.Base, o.Committed, o.Target))
	if err != nil {
		return nil, nil, err
	}
	if o.Target == "entity" {
		var old, next Entity
		_ = json.Unmarshal(current, &old)
		_ = json.Unmarshal(o.Committed, &next)
		if old.State == "deleted" && next.State == "active" {
			merged["state"] = json.RawMessage(`"active"`)
		}
	}
	out := []WorkspaceConflict{}
	for _, c := range conflicts {
		parts, _ := pointerParts(c.Pointer)
		_, basePresent, _ := pointerValue(commitMap(json.RawMessage(o.Base)), parts)
		_, currentPresent, _ := pointerValue(commitMap(json.RawMessage(current)), parts)
		out = append(out, WorkspaceConflict{Target: o.Target, ID: o.ID, BaseVersion: o.BaseVersion, CurrentVersion: version, Pointer: c.Pointer, Base: c.Base, Current: c.Current, Proposed: c.Proposed, BasePresent: basePresent, CurrentPresent: currentPresent, ProposedPresent: !c.Remove, Remove: c.Remove, Kind: c.Kind})
	}
	return json.RawMessage(encode(merged)), out, nil
}
func workspaceMergePlan(ctx context.Context, tx *sql.Tx, w Workspace, u User, resolutions []WorkspaceResolution) ([]workspaceMergeObject, error) {
	resolutionMap := map[string]WorkspaceResolution{}
	for _, r := range resolutions {
		key := r.Target + ":" + r.ID + ":" + r.Pointer
		if _, exists := resolutionMap[key]; exists || r.Remove && len(r.Value) > 0 || !r.Remove && !json.Valid(r.Value) {
			return nil, fmt.Errorf("invalid_resolution")
		}
		resolutionMap[key] = r
	}
	used := map[string]bool{}
	plan := []workspaceMergeObject{}
	all := []WorkspaceConflict{}
	mainByObj, err := workspaceMainObjectsBatch(ctx, tx, w.Objects, u)
	if err != nil {
		return nil, err
	}
	for _, o := range w.Objects {
		snap := mainByObj[workspaceObjectKey(o.Target, o.ID)]
		current, version := snap.Document, snap.Version
		if m := lifecycleOf(o.Committed); m != nil && !u.Can(lifecyclePermission(m.Action)) {
			return nil, errForbidden
		}
		if o.Target == "entity" && rawNull(current) && version > 0 && !rawNull(o.Committed) && u.Can(PermissionEntityRestore) {
			var base Entity
			_ = json.Unmarshal(o.Base, &base)
			if base.State == "deleted" && snap.DeletedEntity != nil && snap.DeletedEntity.State == "deleted" {
				current = json.RawMessage(encode(*snap.DeletedEntity))
			}
		}
		merged, conflicts, err := mergeWorkspaceObject(o, current, version)
		if err != nil {
			return nil, err
		}
		for _, c := range conflicts {
			key := c.Target + ":" + c.ID + ":" + c.Pointer
			r, ok := resolutionMap[key]
			if !ok {
				all = append(all, c)
				continue
			}
			used[key] = true
			if r.CurrentVersion != version {
				return nil, fmt.Errorf("resolution_version_conflict")
			}
			if c.Pointer == "" {
				if r.Remove {
					merged = nil
				} else {
					if rawNull(current) && version > 0 {
						return nil, errInvalidState
					}
					merged = r.Value
					if !rawNull(current) {
						merged, err = normalizeWorkspaceDocument(merged, current, o.Target, o.ID, false)
					} else {
						var doc map[string]json.RawMessage
						if json.Unmarshal(merged, &doc) != nil {
							return nil, fmt.Errorf("invalid_document")
						}
						doc["id"] = json.RawMessage(encode(o.ID))
						merged = json.RawMessage(encode(doc))
					}
				}
			} else {
				parts, e := pointerParts(c.Pointer)
				if e != nil {
					return nil, e
				}
				doc := commitMap(json.RawMessage(merged))
				err = putPointer(doc, parts, r.Value, r.Remove)
				merged = json.RawMessage(encode(doc))
			}
			if err != nil {
				return nil, err
			}
		}
		plan = append(plan, workspaceMergeObject{o, current, version, merged})
	}
	if len(all) > 0 {
		return nil, &workspaceConflictError{all}
	}
	for key := range resolutionMap {
		if !used[key] {
			return nil, fmt.Errorf("invalid_resolution")
		}
	}
	return plan, nil
}
func commitContributesToObject(c CollaborationCommit, p workspaceMergeObject) bool {
	if c.Kind != "edit" || workspaceSameFact(p.Current, p.Merged, p.Object.Target) {
		return false
	}
	for _, co := range c.Changes {
		if co.Target != p.Object.Target || co.ID != p.Object.ID {
			continue
		}
		if m := lifecycleOf(p.Merged); m != nil {
			if equalDocument(co.After, p.Merged) {
				return true
			}
			continue
		}
		if rawNull(co.Before) && !rawNull(co.After) && !rawNull(p.Merged) {
			return true
		}
		if rawNull(co.After) && rawNull(p.Merged) {
			return true
		}
		if rawNull(p.Merged) {
			continue
		}
		final := commitMap(json.RawMessage(p.Merged))
		current := commitMap(json.RawMessage(p.Current))
		for _, patch := range workspaceDocumentPatch(co.Before, co.After, co.Target) {
			parts, _ := pointerParts(patch.Path)
			value, ok, err := pointerValue(final, parts)
			old, oldOK, oldErr := pointerValue(current, parts)
			if err == nil && oldErr == nil && !equalCommitValue(old, oldOK, value, ok) && equalCommitValue(value, ok, patch.Value, !patch.Remove) {
				return true
			}
			if err == nil && oldErr == nil && ok && !patch.Remove && versionTextContribution(co.Before, co.After, p.Current, p.Merged, parts) {
				return true
			}
		}
	}
	return false
}

func workspacePlanOrder(plan []workspaceMergeObject) ([]workspaceMergeObject, error) {
	byID := map[string]int{}
	for i, p := range plan {
		if p.Object.Target == "entity" && !rawNull(p.Merged) {
			byID[p.Object.ID] = i
		}
	}
	state := make([]int, len(plan))
	out := make([]workspaceMergeObject, 0, len(plan))
	var visit func(int) error
	visit = func(index int) error {
		if state[index] == 2 {
			return nil
		}
		if state[index] == 1 {
			return fmt.Errorf("invalid_reference_cycle")
		}
		state[index] = 1
		p := plan[index]
		if p.Object.Target == "entity" && !rawNull(p.Merged) {
			var entity Entity
			if err := json.Unmarshal(p.Merged, &entity); err != nil {
				return err
			}
			deps := map[int]bool{}
			add := func(id string) {
				if dep, ok := byID[id]; ok && dep != index && rawNull(plan[dep].Current) {
					deps[dep] = true
				}
			}
			for _, id := range []string{entity.WorkID, entity.ContentUnitID, entity.ReleaseID, entity.MediumID, entity.ParentID} {
				add(id)
			}
			for _, subject := range entity.Subjects {
				add(subject.WorkID)
			}
			for _, content := range entity.Contents {
				add(content.ExpressionID)
			}
			ordered := make([]int, 0, len(deps))
			for dep := range deps {
				ordered = append(ordered, dep)
			}
			sort.Slice(ordered, func(i, j int) bool { return plan[ordered[i]].Object.ID < plan[ordered[j]].Object.ID })
			for _, dep := range ordered {
				if err := visit(dep); err != nil {
					return err
				}
			}
		}
		state[index] = 2
		out = append(out, p)
		return nil
	}
	// Delete edges first; then create/update their endpoints before adding edges.
	for i, p := range plan {
		if p.Object.Target == "relation" && rawNull(p.Merged) {
			if err := visit(i); err != nil {
				return nil, err
			}
		}
	}
	for i, p := range plan {
		if p.Object.Target == "entity" {
			if err := visit(i); err != nil {
				return nil, err
			}
		}
	}
	for i := range plan {
		if err := visit(i); err != nil {
			return nil, err
		}
	}
	return out, nil
}
func (s *Store) applyWorkspacePlan(ctx context.Context, tx *sql.Tx, w Workspace, plan []workspaceMergeObject, commits []CollaborationCommit, u User) error {
	// 必须在本次事务的任何事实写入前统一复核，允许同一副本先补全合并目标、显式删除重复关系。
	if err := validateLifecyclePlan(ctx, tx, plan, u); err != nil {
		return err
	}
	plannedEntities := map[string]Entity{}
	for _, p := range plan {
		if p.Object.Target == "entity" && !rawNull(p.Merged) {
			if m := lifecycleOf(p.Merged); m != nil && m.Action != "restore" {
				continue
			}
			var e Entity
			if err := json.Unmarshal(p.Merged, &e); err != nil {
				return err
			}
			e.State = "active"
			plannedEntities[e.ID] = e
		}
	}
	ctx = context.WithValue(ctx, collaborationReferencesKey{}, plannedEntities)
	changedSet := make(map[string]bool, len(plan))
	identityKeys := map[string]bool{}
	entitiesForIdentityLock := make([]Entity, 0, len(plan))
	for _, p := range plan {
		if workspaceSameFact(p.Current, p.Merged, p.Object.Target) {
			continue
		}
		changedSet[workspaceObjectKey(p.Object.Target, p.Object.ID)] = true
		if p.Object.Target != "entity" {
			continue
		}
		for _, raw := range []json.RawMessage{p.Current, p.Merged} {
			if rawNull(raw) {
				continue
			}
			var e Entity
			if err := json.Unmarshal(raw, &e); err != nil {
				return err
			}
			entitiesForIdentityLock = append(entitiesForIdentityLock, e)
		}
	}
	if err := addIdentityWriteKeysBatch(ctx, tx, entitiesForIdentityLock, identityKeys); err != nil {
		return err
	}
	if err := lockIdentityWriteKeys(ctx, tx, identityKeys); err != nil {
		return err
	}
	if err := lockDefinitionsShared(ctx, tx); err != nil {
		return err
	}
	defs, err := definitions(ctx, tx)
	if err != nil {
		return err
	}
	releases := map[string]bool{}
	mediumIDs := map[string]bool{}
	for _, p := range plan {
		if p.Object.Target != "entity" || rawNull(p.Merged) || !changedSet[workspaceObjectKey(p.Object.Target, p.Object.ID)] {
			continue
		}
		var e Entity
		_ = json.Unmarshal(p.Merged, &e)
		if e.ReleaseID != "" {
			releases[e.ReleaseID] = true
		}
		if e.Kind == "release" && !rawNull(p.Current) {
			releases[e.ID] = true
		}
		if e.MediumID != "" {
			mediumIDs[e.MediumID] = true
		}
	}
	if len(mediumIDs) > 0 {
		rows, err := tx.QueryContext(ctx, `SELECT release_id::text FROM catalog.mediums WHERE id = ANY($1::uuid[])`, pq.Array(keysOf(mediumIDs)))
		if err != nil {
			return err
		}
		for rows.Next() {
			var rid string
			if err = rows.Scan(&rid); err != nil {
				rows.Close()
				return err
			}
			if rid != "" {
				releases[rid] = true
			}
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
	}
	if err := lockReleases(ctx, tx, sortedMapKeys(releases)); err != nil {
		return err
	}
	plan, err = workspacePlanOrder(plan)
	if err != nil {
		return err
	}
	// 关系和普通编辑先执行，生命周期操作在同一个可串行化事务的最后执行。
	sort.SliceStable(plan, func(i, j int) bool { return lifecycleOf(plan[i].Merged) == nil && lifecycleOf(plan[j].Merged) != nil })
	commitsByObj := make(map[string][]CollaborationCommit, len(changedSet))
	for _, c := range commits {
		if c.Kind != "edit" {
			continue
		}
		seen := make(map[string]bool, len(c.Changes))
		for _, co := range c.Changes {
			key := workspaceObjectKey(co.Target, co.ID)
			if !changedSet[key] || seen[key] {
				continue
			}
			seen[key] = true
			commitsByObj[key] = append(commitsByObj[key], c)
		}
	}
	for _, p := range plan {
		key := workspaceObjectKey(p.Object.Target, p.Object.ID)
		if !changedSet[key] {
			continue
		}
		marker := lifecycleOf(p.Merged)
		if marker == nil && !u.Can(PermissionReviewManage) {
			if p.Object.Target == "relation" && !rawNull(p.Merged) && !u.Can(PermissionRelationEdit) {
				return errForbidden
			}
			if p.Object.Target == "entity" {
				if !u.Can(PermissionEntityEdit) {
					var e Entity
					_ = json.Unmarshal(p.Current, &e)
					if rawNull(p.Current) || !canEditEntity(u, e) {
						return errForbidden
					}
				}
			}
		}
		contributors := []CollaborationCommit{}
		for _, c := range commitsByObj[key] {
			if commitContributesToObject(c, p) {
				contributors = append(contributors, c)
			}
		}
		if len(contributors) == 0 {
			return fmt.Errorf("invalid_commit_provenance")
		}
		author := contributors[len(contributors)-1].Author
		if rawNull(p.Current) && !rawNull(p.Merged) {
			for _, c := range contributors {
				created := false
				for _, co := range c.Changes {
					if co.ID == p.Object.ID && co.Target == p.Object.Target && rawNull(co.Before) && !rawNull(co.After) {
						author = c.Author
						created = true
						break
					}
				}
				if created {
					break
				}
			}
		}
		// Authorization belongs to the current merger. Audit attribution belongs
		// to the actual contributing author; old permission snapshots are never
		// restored or trusted as a capability.
		actor := u
		if u.Can(PermissionReviewManage) {
			actor.Permissions = append(append([]string{}, u.Permissions...), PermissionEntityEdit, PermissionRelationEdit)
			actor.FromPAT = false
		}
		writeCtx := context.WithValue(ctx, collaborationAttributionKey{}, author)
		origin := contributors[len(contributors)-1]
		if _, err = tx.ExecContext(ctx, `SELECT set_config('metafusion.commit_id',$1,true)`, origin.ID); err != nil {
			return err
		}
		if marker != nil {
			if marker.Action == "restore" {
				err = s.restoreLifecycleTx(writeCtx, tx, p.Object.ID, p.CurrentVersion, u, origin.Message, marker.Sources)
			} else {
				if len(changedSet) > 1 {
					if err = checkLifecycleOverlap(ctx, tx, p.Object.ID, marker, u); err != nil {
						return err
					}
				}
				_, err = s.lifecycleTx(writeCtx, tx, p.Object.ID, LifecycleEdit{ExpectedVersion: p.CurrentVersion, EditNote: origin.Message, TargetID: marker.TargetID, Sources: marker.Sources}, u)
			}
			if err != nil {
				return err
			}
		} else if p.Object.Target == "entity" {
			if rawNull(p.Merged) {
				return errInvalidState
			}
			var e Entity
			if err = json.Unmarshal(p.Merged, &e); err != nil {
				return err
			}
			input := Edit{Entity: e, ExpectedVersion: p.CurrentVersion, EditNote: origin.Message, definitions: &defs, identityLocksHeld: true}
			if rawNull(p.Current) {
				input.Entity.ID = ""
				input.Entity.Version = 0
				input.Entity.State = ""
				input.Entity.ReviewStatus = ""
				input.Entity.CreatedBy = ""
				input.Entity.RedirectID = ""
				input.createID = p.Object.ID
				input.ExpectedVersion = 0
			}
			if _, err = s.saveEntityTx(writeCtx, tx, input, actor); err != nil {
				return err
			}
		} else if rawNull(p.Merged) {
			if err = s.deleteRelationTx(writeCtx, tx, p.Object.ID, p.CurrentVersion, origin.Message, nil, actor); err != nil {
				return err
			}
		} else {
			var r Relation
			if err = json.Unmarshal(p.Merged, &r); err != nil {
				return err
			}
			input := RelationEdit{Relation: r, ExpectedVersion: p.CurrentVersion, EditNote: origin.Message, definitions: &defs}
			if rawNull(p.Current) {
				input.Relation.ID = ""
				input.Relation.Version = 0
				input.createID = p.Object.ID
				input.ExpectedVersion = 0
			}
			if _, err = s.saveRelationTx(writeCtx, tx, input, actor); err != nil {
				return err
			}
		}
		var revisionID int64
		if err = tx.QueryRowContext(ctx, `SELECT id FROM catalog.revisions WHERE target_id=$1 ORDER BY version DESC,id DESC LIMIT 1`, p.Object.ID).Scan(&revisionID); err != nil {
			return err
		}
		for _, c := range contributors {
			if _, err = tx.ExecContext(ctx, `INSERT INTO catalog.revision_commits(revision_id,commit_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, revisionID, c.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) mergeWorkspaceTx(ctx context.Context, tx *sql.Tx, w Workspace, pr *PullRequest, u User) (WorkspacePushResult, error) {
	if err := setCatalogVersionActor(ctx, tx, u, w.HeadCommitID, w.Name); err != nil {
		return WorkspacePushResult{}, err
	}
	out := WorkspacePushResult{Applied: true, Commits: []CollaborationCommit{}, PullRequest: pr}
	if w.DirtyCount > 0 {
		return out, fmt.Errorf("uncommitted_changes")
	}
	commits, err := workspaceCommitsFrom(ctx, tx, w.ID, true)
	if err != nil {
		return out, err
	}
	if len(commits) == 0 {
		return out, fmt.Errorf("no_changes")
	}
	plan, err := workspaceMergePlan(ctx, tx, w, u, nil)
	if err != nil {
		return out, err
	}
	if err = s.validateWorkspaceCoverAssets(ctx, tx, plan, commits, u); err != nil {
		return out, err
	}
	if err = s.applyWorkspacePlan(ctx, tx, w, plan, commits, u); err != nil {
		return out, err
	}
	var prid any
	if pr != nil {
		prid = pr.ID
	}
	now := time.Now().UTC()
	if _, err = tx.ExecContext(ctx, `UPDATE catalog.commits SET merged_at=$2,merged_by=$3,pull_request_id=$4 WHERE id IN (SELECT commit_id FROM catalog.workspace_commits WHERE workspace_id=$1 AND active AND NOT integrated) AND merged_at IS NULL`, w.ID, now, u.ID, prid); err != nil {
		return out, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE catalog.workspace_commits SET integrated=true WHERE workspace_id=$1 AND active`, w.ID); err != nil {
		return out, err
	}
	changedObjs := make([]WorkspaceObject, 0)
	changedKey := make(map[string]bool)
	// 级联删除与合并可能更新副本内未直接编辑的引用对象。
	refreshAll := false
	for _, p := range plan {
		if lifecycleOf(p.Merged) != nil {
			refreshAll = true
			break
		}
	}
	for _, p := range plan {
		if refreshAll || !workspaceSameFact(p.Current, p.Merged, p.Object.Target) {
			changedObjs = append(changedObjs, p.Object)
			changedKey[workspaceObjectKey(p.Object.Target, p.Object.ID)] = true
		}
	}
	refreshed, err := workspaceMainObjectsBatch(ctx, tx, changedObjs, u)
	if err != nil {
		return out, err
	}
	for _, p := range plan {
		key := workspaceObjectKey(p.Object.Target, p.Object.ID)
		current, version := p.Current, p.CurrentVersion
		isChanged := changedKey[key]
		if isChanged {
			snap := refreshed[key]
			current, version = snap.Document, snap.Version
		}
		if !isChanged && p.Object.BaseVersion == version &&
			equalDocument(p.Object.Base, current) &&
			equalDocument(p.Object.Committed, current) &&
			equalDocument(p.Object.Document, current) {
			continue
		}
		if _, err = tx.ExecContext(ctx, `UPDATE catalog.workspace_objects SET base_version=$4,base_document=$5,head_document=$5,document=$5,updated_at=now() WHERE workspace_id=$1 AND target=$2 AND target_id=$3`, w.ID, p.Object.Target, p.Object.ID, version, nullableJSON(current)); err != nil {
			return out, err
		}
	}
	if err = bumpWorkspace(ctx, tx, w.ID); err != nil {
		return out, err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO catalog.workspace_events(workspace_id,request_id,request_hash,actor_id,action,old_head,new_head) VALUES($1,$2,'',$3,'push',$4,$4)`, w.ID, newID(), u.ID, w.HeadCommitID); err != nil {
		return out, err
	}
	if pr != nil {
		// 已锁定并授权的 PR 在退役后可能不再公开。直接返回本次合入结果，不能以公开读取作为事务成功条件。
		p := *pr
		err = tx.QueryRowContext(ctx, `UPDATE catalog.pull_requests SET status='merged',merged_at=$2,merged_by=$3,version=version+1,updated_at=now() WHERE id=$1
			RETURNING status,merged_at,merged_by,version,updated_at`, pr.ID, now, u.ID).Scan(&p.Status, &p.MergedAt, &p.MergedBy, &p.Version, &p.UpdatedAt)
		if err != nil {
			return out, err
		}
		p, err = loadPullRequestChanges(ctx, tx, p, u)
		if err != nil {
			return out, err
		}
		out.PullRequest = &p
		if err = notifyPullRequestDecision(ctx, tx, p, u, true); err != nil {
			return out, err
		}
	}
	absorbed, err := collaborationIDs(ctx, tx, `UPDATE catalog.pull_requests p SET status='merged',merged_at=$2,merged_by=$3,version=version+1,updated_at=now() WHERE p.status='open' AND p.source_head_id IN(SELECT commit_id FROM catalog.workspace_commits WHERE workspace_id=$1 AND active) AND EXISTS(SELECT 1 FROM catalog.pull_request_commits pc WHERE pc.pull_request_id=p.id) AND NOT EXISTS(SELECT 1 FROM catalog.pull_request_commits pc JOIN catalog.commits c ON c.id=pc.commit_id WHERE pc.pull_request_id=p.id AND c.merged_at IS NULL) RETURNING p.id::text`, w.ID, now, u.ID)
	if err != nil {
		return out, err
	}
	for _, id := range absorbed {
		p := PullRequest{ID: id}
		err = tx.QueryRowContext(ctx, `SELECT author_id,title FROM catalog.pull_requests WHERE id=$1`, id).Scan(&p.AuthorID, &p.Title)
		if err != nil {
			return out, err
		}
		p.Commits, err = pullRequestCommitsFrom(ctx, tx, p)
		if err != nil {
			return out, err
		}
		if err = notifyPullRequestDecision(ctx, tx, p, u, true); err != nil {
			return out, err
		}
	}
	canRead, err := workspaceReadable(ctx, tx, w.ID, u, false)
	if err != nil {
		return out, err
	}
	if canRead {
		current, err := workspaceFrom(ctx, tx, w.ID, u, false, false)
		if err != nil {
			return out, err
		}
		out.Workspace = &current
	}
	commitIDs := make([]string, len(commits))
	for i, c := range commits {
		commitIDs[i] = c.ID
	}
	reloadedCommits, err := collaborationCommitsBatch(ctx, tx, commitIDs)
	if err != nil {
		return out, err
	}
	out.Commits = reloadedCommits
	return out, nil
}
func workspacePushReplay(ctx context.Context, tx *sql.Tx, w Workspace, head string, u User) (WorkspacePushResult, bool, error) {
	if !collaborationID(head) {
		return WorkspacePushResult{}, false, nil
	}
	c, err := collaborationCommitFrom(ctx, tx, head)
	if errors.Is(err, sql.ErrNoRows) {
		return WorkspacePushResult{}, false, nil
	}
	if err != nil {
		return WorkspacePushResult{}, false, err
	}
	var integrated bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM catalog.workspace_commits WHERE workspace_id=$1 AND commit_id=$2 AND integrated)`, w.ID, head).Scan(&integrated); err != nil {
		return WorkspacePushResult{}, false, err
	}
	if !integrated {
		var member bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM catalog.workspace_commits WHERE workspace_id=$1 AND commit_id=$2 AND active)`, w.ID, head).Scan(&member); err != nil {
			return WorkspacePushResult{}, false, err
		}
		if !member || c.MergedAt == nil {
			return WorkspacePushResult{}, false, nil
		}
		if w.HeadCommitID != nil && *w.HeadCommitID == head {
			if _, err = tx.ExecContext(ctx, `UPDATE catalog.workspace_commits wc SET integrated=true FROM catalog.commits c WHERE wc.workspace_id=$1 AND wc.commit_id=c.id AND wc.active AND c.merged_at IS NOT NULL`, w.ID); err != nil {
				return WorkspacePushResult{}, false, err
			}
			if _, err = tx.ExecContext(ctx, `UPDATE catalog.workspace_objects SET base_document=head_document WHERE workspace_id=$1`, w.ID); err != nil {
				return WorkspacePushResult{}, false, err
			}
			if err = bumpWorkspace(ctx, tx, w.ID); err != nil {
				return WorkspacePushResult{}, false, err
			}
			w, err = workspaceFrom(ctx, tx, w.ID, u, false, false)
			if err != nil {
				return WorkspacePushResult{}, false, err
			}
		}
	}
	out := WorkspacePushResult{Applied: true, Workspace: &w, Commits: []CollaborationCommit{c}}
	var prid *string
	if err = tx.QueryRowContext(ctx, `SELECT (SELECT id::text FROM catalog.pull_requests WHERE workspace_id=$1 AND source_head_id=$2 AND status='merged' ORDER BY merged_at DESC LIMIT 1)`, w.ID, head).Scan(&prid); err != nil {
		return out, false, err
	}
	if prid != nil {
		p, e := pullRequestFrom(ctx, tx, *prid, u, false)
		if errors.Is(e, sql.ErrNoRows) {
			return out, true, nil
		}
		if e != nil {
			return out, false, e
		}
		out.PullRequest = &p
	}
	return out, true, nil
}
func (s *Store) PushWorkspace(ctx context.Context, id string, in WorkspacePush, u User) (WorkspacePushResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	var out WorkspacePushResult
	err := s.writeCatalog(ctx, func(tx *sql.Tx) error {
		w, err := workspaceFrom(ctx, tx, id, u, true, true)
		if err != nil {
			return err
		}
		replay, ok, err := workspacePushReplay(ctx, tx, w, in.ExpectedHead, u)
		if err != nil {
			return err
		}
		if ok {
			out = replay
			return nil
		}
		if err = workspaceAuthorizeSubmission(ctx, tx, w, u, false); err != nil {
			return err
		}
		if !u.CanBypassReview() && collaborationID(in.ExpectedHead) {
			var pid string
			err = tx.QueryRowContext(ctx, `SELECT id::text FROM catalog.pull_requests WHERE workspace_id=$1 AND source_head_id=$2 AND status='open'`, id, in.ExpectedHead).Scan(&pid)
			if err == nil {
				p, e := pullRequestFrom(ctx, tx, pid, u, false)
				if e != nil {
					return e
				}
				if in.Title == "" || strings.TrimSpace(in.Title) == p.Title {
					out = WorkspacePushResult{Workspace: &w, Commits: p.Commits, PullRequest: &p}
					return nil
				}
			} else if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		if err = checkWorkspace(w, in.ExpectedVersion, in.ExpectedHead); err != nil {
			return err
		}
		if in.ExpectedHead == "" {
			return fmt.Errorf("workspace_head_conflict")
		}
		if !u.CanBypassReview() {
			p, err := createPullRequestTx(ctx, tx, w, in, u)
			if err != nil {
				return err
			}
			commits, err := workspaceCommitsFrom(ctx, tx, w.ID, true)
			if err != nil {
				return err
			}
			out = WorkspacePushResult{Workspace: &w, Commits: commits, PullRequest: &p}
			return nil
		}
		var pr *PullRequest
		var pid string
		err = tx.QueryRowContext(ctx, `SELECT id::text FROM catalog.pull_requests WHERE workspace_id=$1 AND status='open'`, id).Scan(&pid)
		if err == nil {
			p, e := pullRequestFrom(ctx, tx, pid, u, true)
			if e != nil {
				return e
			}
			if p.SourceHeadID != in.ExpectedHead {
				if _, e = tx.ExecContext(ctx, `UPDATE catalog.pull_requests SET source_head_id=$2,version=version+1,updated_at=now() WHERE id=$1`, p.ID, in.ExpectedHead); e != nil {
					return e
				}
				p.SourceHeadID = in.ExpectedHead
			}
			pr = &p
			if err = freezePullRequestCommits(ctx, tx, p.ID, w.ID); err != nil {
				return err
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		out, err = s.mergeWorkspaceTx(ctx, tx, w, pr, u)
		return err
	})
	return out, err
}
func (s *Store) MergePullRequest(ctx context.Context, id string, in PullRequestMerge, u User) (WorkspacePushResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	var out WorkspacePushResult
	if !u.Can(PermissionReviewManage) {
		return out, errForbidden
	}
	err := s.writeCatalog(ctx, func(tx *sql.Tx) error {
		p, err := pullRequestFrom(ctx, tx, id, u, false)
		if err != nil {
			return err
		}
		w, err := workspaceFrom(ctx, tx, p.WorkspaceID, u, true, false)
		if err != nil {
			return err
		}
		p, err = pullRequestFrom(ctx, tx, id, u, true)
		if err != nil {
			return err
		}
		if p.Status == "merged" && p.SourceHeadID == in.ExpectedHead {
			out = WorkspacePushResult{Applied: true, Commits: p.Commits, PullRequest: &p}
			member, err := workspaceReadable(ctx, tx, w.ID, u, false)
			if err != nil {
				return err
			}
			if member {
				out.Workspace = &w
			}
			return nil
		}
		if p.Status != "open" {
			return fmt.Errorf("pull_request_closed")
		}
		if p.Version != in.ExpectedVersion {
			return fmt.Errorf("pull_request_version_conflict")
		}
		if p.SourceHeadID != in.ExpectedHead || w.HeadCommitID == nil || *w.HeadCommitID != p.SourceHeadID {
			return fmt.Errorf("workspace_head_conflict")
		}
		if w.State != "active" {
			return fmt.Errorf("workspace_archived")
		}
		out, err = s.mergeWorkspaceTx(ctx, tx, w, &p, u)
		return err
	})
	return out, err
}
func (s *Store) RebaseWorkspace(ctx context.Context, id string, in WorkspaceRebase, u User) (WorkspaceRebaseResult, error) {
	return s.replayWorkspaceHistory(ctx, id, in, u)
}

func notifyPullRequestDecision(ctx context.Context, tx *sql.Tx, p PullRequest, actor User, approved bool) error {
	typ := NotificationReviewRejected
	if approved {
		typ = NotificationReviewApproved
	}
	recipients := map[string]bool{p.AuthorID: true}
	for _, c := range p.Commits {
		recipients[c.Author.ID] = true
		for _, a := range c.Authors {
			recipients[a.ID] = true
		}
	}
	for recipient := range recipients {
		if recipient == "" || recipient == actor.ID {
			continue
		}
		if err := notify(ctx, tx, NotificationInput{RecipientID: recipient, Type: typ, ActorID: actor.ID, ActorName: actor.Username, SubjectType: "pull_request", SubjectID: p.ID, Payload: map[string]any{"pull_request_id": p.ID, "pull_request_title": p.Title}, DedupeKey: typ + ":pull_request:" + p.ID}); err != nil {
			return err
		}
	}
	return nil
}
