package catalog

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
)

// LifecycleImpact 的指纹总是覆盖整个集合，分页只影响返回给客户端的条目。
type LifecycleImpact struct {
	EntityID    string                `json:"entity_id"`
	Version     int64                 `json:"version"`
	Action      string                `json:"action"`
	TargetID    string                `json:"target_id,omitempty"`
	Total       int                   `json:"total"`
	Limit       int                   `json:"limit"`
	Offset      int                   `json:"offset"`
	Items       []LifecycleImpactItem `json:"items"`
	Blocked     bool                  `json:"blocked"`
	Fingerprint string                `json:"fingerprint"`
}
type LifecycleImpactItem struct {
	Target  string `json:"target"`
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Version int64  `json:"version"`
	Action  string `json:"action"`
}

func lifecyclePermission(action string) string {
	switch action {
	case "delete":
		return PermissionEntityDelete
	case "merge":
		return PermissionEntityMerge
	case "restore":
		return PermissionEntityRestore
	}
	return ""
}

func (s *Store) LifecycleImpact(ctx context.Context, id, action, targetID string, limit, offset int, u User) (LifecycleImpact, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return LifecycleImpact{}, err
	}
	defer tx.Rollback()
	out, _, _, err := inspectLifecycle(ctx, tx, id, action, targetID, u)
	if err != nil {
		return LifecycleImpact{}, err
	}
	out.Limit, out.Offset = collaborationPage(limit, offset)
	start := min(out.Offset, out.Total)
	out.Items = out.Items[start:min(start+out.Limit, out.Total)]
	return out, tx.Commit()
}

// 预览、暂存和正式合入使用同一份依赖分析。返回的实体分别是当前事实和操作所用快照。
func inspectLifecycle(ctx context.Context, tx *sql.Tx, id, action, targetID string, u User) (LifecycleImpact, Entity, Entity, error) {
	var current, snapshot Entity
	out := LifecycleImpact{EntityID: id, Action: action, TargetID: targetID, Items: []LifecycleImpactItem{}}
	fail := func(err error) (LifecycleImpact, Entity, Entity, error) {
		return LifecycleImpact{}, Entity{}, Entity{}, err
	}
	if !collaborationID(id) || lifecyclePermission(action) == "" || (action == "merge") != (targetID != "") || targetID != "" && !collaborationID(targetID) {
		return fail(fmt.Errorf("invalid_operation"))
	}
	if !u.Can(lifecyclePermission(action)) {
		return fail(errForbidden)
	}
	current, err := get(ctx, tx, id)
	if err != nil {
		return fail(err)
	}
	out.EntityID, out.Version = current.ID, current.Version
	id = current.ID
	snapshot = current
	edges := []Relation{}
	refs := map[string]string{}
	if action == "restore" {
		snapshot, edges, err = lifecycleRestoreSnapshot(ctx, tx, id)
		if err != nil {
			return fail(err)
		}
	} else {
		if current.State != "active" {
			return fail(errInvalidState)
		}
		keep := id
		if action == "merge" {
			target, err := get(ctx, tx, targetID)
			if err != nil {
				return fail(err)
			}
			if !validLifecycleTarget(current, target) {
				return fail(fmt.Errorf("invalid_merge_target"))
			}
			keep, out.TargetID = target.ID, target.ID
		}
		cfg, err := definitions(ctx, tx)
		if err != nil {
			return fail(err)
		}
		ids, err := mergeCandidateEntityIDs(ctx, tx, cfg.Document, id, keep)
		if err != nil {
			return fail(err)
		}
		for _, ref := range ids {
			switch {
			case ref == keep:
				refs[ref] = "target"
			case action == "merge":
				refs[ref] = "rewrite"
			default:
				refs[ref] = "block"
			}
		}
		edges, err = relationsWithEndpoint(ctx, tx, id)
		if err != nil {
			return fail(err)
		}
		seen := map[string]bool{}
		for _, r := range edges {
			seen[r.ID] = true
		}
		extra, err := relationsWithAttributeReference(ctx, tx, cfg.Document, id, seen)
		if err != nil {
			return fail(err)
		}
		edges = append(edges, extra...)
	}
	// 主体和收录行随所属记录一起移除或恢复，引用的作品和表达方式本身不会被删除。
	linkAction := "detach"
	switch action {
	case "merge":
		linkAction = "rewrite"
	case "restore":
		linkAction = "restore"
		// 已退役的上级不能成为活动记录的归属，恢复前先核对这些依赖。
		for _, parent := range []string{snapshot.WorkID, snapshot.ContentUnitID, snapshot.ParentID, snapshot.MediumID, snapshot.ReleaseID} {
			if parent != "" {
				refs[parent] = linkAction
			}
		}
	}
	for _, sub := range snapshot.Subjects {
		if refs[sub.WorkID] == "" {
			refs[sub.WorkID] = linkAction
		}
	}
	for _, inc := range snapshot.Contents {
		if refs[inc.ExpressionID] == "" {
			refs[inc.ExpressionID] = linkAction
		}
	}
	ids := make([]string, 0, len(refs)+2*len(edges))
	for ref := range refs {
		ids = append(ids, ref)
	}
	for _, r := range edges {
		ids = append(ids, r.SourceID, r.TargetID)
	}
	docs, err := entityDocuments(ctx, tx, ids)
	if err != nil {
		return fail(err)
	}
	for ref, a := range refs {
		e := docs[ref]
		if e.State != "active" {
			out.Blocked = true
			continue
		}
		out.Items = append(out.Items, LifecycleImpactItem{"entity", e.ID, e.Kind, e.Title, e.Version, a})
		out.Blocked = out.Blocked || a == "block"
	}
	for _, r := range edges {
		src, tgt := docs[r.SourceID], docs[r.TargetID]
		if r.SourceID == id {
			src = snapshot
		}
		if r.TargetID == id {
			tgt = snapshot
		}
		if src.State != "active" || tgt.State != "active" {
			out.Blocked = true
			continue
		}
		a := action
		if action == "merge" {
			a = "rewrite"
		} else if action == "delete" && r.SourceID != id && r.TargetID != id {
			a = "block"
			out.Blocked = true
		}
		out.Items = append(out.Items, LifecycleImpactItem{"relation", r.ID, r.Type, src.Title + " → " + tgt.Title, r.Version, a})
	}
	sort.Slice(out.Items, func(i, j int) bool {
		a, b := out.Items[i], out.Items[j]
		if a.Target != b.Target {
			return a.Target < b.Target
		}
		return a.ID < b.ID
	})
	out.Total = len(out.Items)
	out.Fingerprint = requestHash(out)
	return out, current, snapshot, nil
}

// 仅工作副本及其冻结提交保存此字段。正式实体及普通编辑的白名单均不接受它。
type workspaceLifecycle struct {
	Action            string                `json:"action"`
	TargetID          string                `json:"target_id,omitempty"`
	ExpectedVersion   int64                 `json:"expected_version"`
	ImpactFingerprint string                `json:"impact_fingerprint"`
	Items             []LifecycleImpactItem `json:"items"`
	Sources           []Source              `json:"sources,omitempty"`
}

func lifecycleOf(raw json.RawMessage) *workspaceLifecycle {
	if !bytes.Contains(raw, []byte(`"_lifecycle"`)) {
		return nil
	}
	var wrapper struct {
		Operation *workspaceLifecycle `json:"_lifecycle"`
	}
	_ = json.Unmarshal(raw, &wrapper)
	return wrapper.Operation
}
func lifecycleDocument(e Entity, m *workspaceLifecycle) json.RawMessage {
	if m == nil {
		return json.RawMessage(encode(e))
	}
	doc := commitMap(e)
	doc["_lifecycle"] = json.RawMessage(encode(m))
	return json.RawMessage(encode(doc))
}

func stageLifecycle(ctx context.Context, tx *sql.Tx, wid string, op WorkspaceOperation, u User) error {
	if op.Ref != "" || len(op.Document) > 0 || len(op.Patch) > 0 || op.ContentChange != nil {
		return fmt.Errorf("invalid_operation")
	}
	if err := validateSources(op.Sources); err != nil {
		return err
	}
	impact, current, snapshot, err := inspectLifecycle(ctx, tx, op.ID, op.Action, op.TargetID, u)
	if err != nil {
		return err
	}
	if op.ExpectedVersion != nil && *op.ExpectedVersion != impact.Version {
		return errVersionConflict
	}
	if op.ImpactFingerprint != "" && op.ImpactFingerprint != impact.Fingerprint {
		return fmt.Errorf("lifecycle_impact_conflict")
	}
	if impact.Blocked {
		return fmt.Errorf("lifecycle_blocked")
	}
	var base, doc json.RawMessage
	var version int64
	err = tx.QueryRowContext(ctx, `SELECT base_version,COALESCE(base_document,'null'::jsonb),COALESCE(document,'null'::jsonb) FROM catalog.workspace_objects WHERE workspace_id=$1 AND target='entity' AND target_id=$2`, wid, current.ID).Scan(&version, &base, &doc)
	if err == nil {
		if version != current.Version {
			return errVersionConflict
		}
		if !workspaceSameFact(base, doc, "entity") && lifecycleOf(doc) == nil {
			return fmt.Errorf("lifecycle_dirty")
		}
	} else if err != sql.ErrNoRows {
		return err
	}
	marker := impact.marker(op.Sources)
	next := lifecycleDocument(snapshot, marker)
	_, err = tx.ExecContext(ctx, `INSERT INTO catalog.workspace_objects(workspace_id,target,target_id,base_version,base_document,head_document,document,staged_authors)
 VALUES($1,'entity',$2,$3,$4,$4,$5,jsonb_build_object($6::text,$7::text))
 ON CONFLICT(workspace_id,target,target_id) DO UPDATE SET
 base_document=COALESCE(catalog.workspace_objects.base_document,EXCLUDED.base_document),
 head_document=COALESCE(catalog.workspace_objects.head_document,EXCLUDED.head_document),
 document=EXCLUDED.document,staged_authors=EXCLUDED.staged_authors,updated_at=now()`, wid, current.ID, current.Version, encode(current), string(next), u.ID, u.Username)
	return err
}

func (impact LifecycleImpact) marker(sources []Source) *workspaceLifecycle {
	return &workspaceLifecycle{Action: impact.Action, TargetID: impact.TargetID, ExpectedVersion: impact.Version, ImpactFingerprint: impact.Fingerprint, Items: impact.Items, Sources: sources}
}

// 回放历史提交时也生成或校验同样的冻结快照。不可用冲突解决值替换恢复前像。
func versionLifecycleDocument(ctx context.Context, tx *sql.Tx, o WorkspaceObject, u User) (json.RawMessage, error) {
	m := lifecycleOf(o.Document)
	var base Entity
	_ = json.Unmarshal(o.Base, &base)
	action, target := "", ""
	switch {
	case m != nil:
		action, target = m.Action, m.TargetID
	case rawNull(o.Document) && base.State == "active":
		action = "delete"
	case !rawNull(o.Document) && base.State == "deleted":
		action = "restore"
	default:
		return nil, nil
	}
	impact, _, snapshot, err := inspectLifecycle(ctx, tx, o.ID, action, target, u)
	if err != nil {
		return nil, err
	}
	if impact.Version != o.BaseVersion {
		return nil, errVersionConflict
	}
	if impact.Blocked {
		return nil, fmt.Errorf("lifecycle_blocked")
	}
	if m != nil {
		if err = validateSources(m.Sources); err != nil {
			return nil, err
		}
		expected := lifecycleDocument(snapshot, impact.marker(m.Sources))
		if !equalDocument(o.Document, expected) {
			return nil, fmt.Errorf("lifecycle_impact_conflict")
		}
		return expected, nil
	}
	if action == "restore" && !workspaceSameFact(o.Document, json.RawMessage(encode(snapshot)), "entity") {
		return nil, errInvalidState
	}
	return lifecycleDocument(snapshot, impact.marker(nil)), nil
}

// 同一判定用于保存、提交、推送及版本操作。没有正式基线的对象只允许按编辑权撤销。
func authorizeTransition(ctx context.Context, q queryer, wid string, o WorkspaceObject, next json.RawMessage, u User) error {
	if marker := lifecycleOf(next); marker != nil {
		if o.Target != "entity" || lifecyclePermission(marker.Action) == "" || !u.Can(lifecyclePermission(marker.Action)) {
			return errForbidden
		}
		return nil
	}
	if rawNull(next) {
		if !rawNull(o.Base) {
			if o.Target == "relation" {
				var r Relation
				if err := json.Unmarshal(o.Base, &r); err != nil {
					return err
				}
				return authorizeRelationDelete(ctx, q, r, u)
			}
			return errInvalidState
		}
		next = o.Committed
		if rawNull(next) {
			return nil
		}
	}
	return workspaceAuthorizeObject(ctx, q, wid, o.Target, next, u)
}

func authorizeRelationDelete(ctx context.Context, q queryer, r Relation, u User) error {
	if !u.Can(PermissionRelationDelete) {
		return errForbidden
	}
	for _, id := range []string{r.SourceID, r.TargetID} {
		e, err := get(ctx, q, id)
		if err != nil {
			return err
		}
		if e.State != "active" || !visible(e, &u) {
			return errForbidden
		}
	}
	return nil
}

func validateLifecyclePlan(ctx context.Context, tx *sql.Tx, plan []workspaceMergeObject, u User) error {
	for _, p := range plan {
		m := lifecycleOf(p.Merged)
		if m == nil {
			continue
		}
		if p.Object.Target != "entity" || m.ExpectedVersion != p.CurrentVersion {
			return errVersionConflict
		}
		impact, _, snapshot, err := inspectLifecycle(ctx, tx, p.Object.ID, m.Action, m.TargetID, u)
		if err != nil {
			return err
		}
		if impact.Blocked || !equalDocument(p.Merged, lifecycleDocument(snapshot, impact.marker(m.Sources))) {
			return fmt.Errorf("lifecycle_impact_conflict")
		}
	}
	return nil
}

// 副本自身的其他写入也不能新增未经预览的级联，或在删除前改写将要消失的边。
// 显式删除冗余关系、更新保留实体是允许的，关联版本的外部变化已在首轮复核中拦截。
func checkLifecycleOverlap(ctx context.Context, tx *sql.Tx, id string, m *workspaceLifecycle, u User) error {
	impact, _, _, err := inspectLifecycle(ctx, tx, id, m.Action, m.TargetID, u)
	if err != nil {
		return err
	}
	if impact.Blocked {
		return fmt.Errorf("lifecycle_impact_conflict")
	}
	previous := map[string]LifecycleImpactItem{}
	for _, item := range m.Items {
		previous[workspaceObjectKey(item.Target, item.ID)] = item
	}
	for _, item := range impact.Items {
		prior, ok := previous[workspaceObjectKey(item.Target, item.ID)]
		if !ok || prior.Action != item.Action || item.Target == "relation" && prior.Version != item.Version {
			return fmt.Errorf("lifecycle_impact_conflict")
		}
	}
	return nil
}
