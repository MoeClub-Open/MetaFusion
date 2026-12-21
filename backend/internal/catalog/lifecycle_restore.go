package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// 只给当前这一次服务端快照写入授权。普通 Edit 和 RelationEdit 无法声明此标记。
type lifecycleRestoreKey struct{}

func isLifecycleRestore(ctx context.Context, id string, u User) bool {
	return id != "" && ctx.Value(lifecycleRestoreKey{}) == id && u.Can(PermissionEntityRestore)
}

// 同一次合入可以含独立的关系删除及多个实体删除。用实际触发级联的实体 ID 区分，
// 不依据提交说明、操作人或相近的时间戳推断归属。关系原始文档保留在修订中。
func deleteLifecycleRelations(ctx context.Context, tx *sql.Tx, id string, input LifecycleEdit, u User) error {
	relations, err := relationsWithEndpoint(ctx, tx, id)
	if err != nil || len(relations) == 0 {
		return err
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM catalog.relations WHERE source_id=$1 OR target_id=$1", id)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil {
		return err
	} else if n != int64(len(relations)) {
		return errVersionConflict
	}
	for _, r := range relations {
		snapshot := struct {
			Relation
			CascadeEntityID string `json:"cascade_entity_id"`
		}{r, id}
		if err := audit(ctx, tx, r.ID, r.Version+1, u, input.EditNote, input.Sources, snapshot, "relation.deleted"); err != nil {
			return err
		}
	}
	return nil
}

// lifecycleRestoreSnapshot 只认当前删除版本对应的正式合入前像。037 基线前已删除、
// 缺失前像或已经合并的记录都无法据此恢复，禁止用删后空的侧表补造历史。
func lifecycleRestoreSnapshot(ctx context.Context, tx *sql.Tx, id string) (Entity, []Relation, error) {
	current, err := get(ctx, tx, id)
	if err != nil {
		return Entity{}, nil, err
	}
	if current.State != "deleted" {
		return Entity{}, nil, errInvalidState
	}
	var commitID string
	var sequence int64
	var raw []byte
	err = tx.QueryRowContext(ctx, `SELECT v.commit_id::text,v.sequence,o.before_document
		FROM (SELECT sequence,document FROM catalog.catalog_record_versions
			WHERE target='entity' AND target_id=$1 ORDER BY sequence DESC LIMIT 1) latest
		JOIN catalog.catalog_versions v USING(sequence)
		JOIN catalog.commit_objects o ON o.commit_id=v.commit_id AND o.target='entity' AND o.target_id=$1
		WHERE latest.document->>'state'='deleted' AND (latest.document->>'version')::bigint=$2
			AND o.before_document IS NOT NULL`, current.ID, current.Version).Scan(&commitID, &sequence, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return Entity{}, nil, errInvalidState
	}
	if err != nil {
		return Entity{}, nil, err
	}
	var before Entity
	if err := json.Unmarshal(raw, &before); err != nil {
		return Entity{}, nil, err
	}
	if before.ID != current.ID || before.State != "active" || before.Kind != current.Kind || before.Version+1 != current.Version {
		return Entity{}, nil, errInvalidState
	}

	// 旧版级联没有关系删除修订，独立删除则一直有。只取同次正式合入、端点
	// 对应、确实消失的关系；有删除修订时还必须明确标记由此实体触发。
	rows, err := tx.QueryContext(ctx, `SELECT o.target_id::text,o.before_document,
			EXISTS(SELECT 1 FROM catalog.catalog_record_versions newer WHERE newer.target='relation'
				AND newer.target_id=o.target_id AND newer.sequence>$3)
			OR EXISTS(SELECT 1 FROM catalog.relations r WHERE r.id=o.target_id)
		FROM catalog.commit_objects o
		WHERE o.commit_id=$1 AND o.target='relation' AND o.after_document IS NULL
			AND (o.before_document->>'source_id'=$2 OR o.before_document->>'target_id'=$2)
			AND NOT EXISTS(SELECT 1 FROM catalog.revisions r WHERE r.target_id=o.target_id::text
				AND r.version=o.base_version+1 AND r.snapshot->>'cascade_entity_id' IS DISTINCT FROM $2)
		ORDER BY o.target_id`, commitID, current.ID, sequence)
	if err != nil {
		return Entity{}, nil, err
	}
	defer rows.Close()
	relations := []Relation{}
	for rows.Next() {
		var relationID string
		var changed bool
		if err := rows.Scan(&relationID, &raw, &changed); err != nil {
			return Entity{}, nil, err
		}
		if changed {
			return Entity{}, nil, errVersionConflict
		}
		var relation Relation
		if err := json.Unmarshal(raw, &relation); err != nil {
			return Entity{}, nil, err
		}
		if relation.ID != relationID || relation.Version <= 0 {
			return Entity{}, nil, errInvalidState
		}
		relations = append(relations, relation)
	}
	if err := rows.Err(); err != nil {
		return Entity{}, nil, err
	}
	return before, relations, nil
}

// 调用方已按合并计划取得身份锁。实体和全部级联边沿用保存路径的动态定义、
// 引用、唯一性与基数校验。失败交给外层事务回滚，不允许部分恢复。
func (s *Store) restoreLifecycleTx(ctx context.Context, tx *sql.Tx, id string, expected int64, u User, note string, sources []Source) error {
	if !u.Can(PermissionEntityRestore) {
		return errForbidden
	}
	before, relations, err := lifecycleRestoreSnapshot(ctx, tx, id)
	if err != nil {
		return err
	}
	if before.Version+1 != expected {
		return errVersionConflict
	}
	if err := lockDefinitionsShared(ctx, tx); err != nil {
		return err
	}
	defs, err := definitions(ctx, tx)
	if err != nil {
		return err
	}
	// 仅在本函数内为不可变前像复用编辑校验，不扩大调用者权限或授予生命周期管理权。
	actor := u
	actor.Permissions = append(append([]string{}, u.Permissions...), PermissionEntityEdit, PermissionRelationEdit)
	entityCtx := context.WithValue(ctx, lifecycleRestoreKey{}, before.ID)
	if _, err = s.saveEntityTx(entityCtx, tx, Edit{Entity: before, ExpectedVersion: expected,
		EditNote: note, Sources: sources, definitions: &defs, identityLocksHeld: true}, actor); err != nil {
		return err
	}
	for _, r := range relations {
		originalID := r.ID
		r.ID = ""
		relationCtx := context.WithValue(ctx, lifecycleRestoreKey{}, originalID)
		if _, err := s.saveRelationTx(relationCtx, tx, RelationEdit{Relation: r, createID: originalID,
			EditNote: note, Sources: sources, definitions: &defs}, actor); err != nil {
			return err
		}
	}
	return nil
}
