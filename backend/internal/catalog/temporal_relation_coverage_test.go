package catalog

import (
	"context"
	"testing"
)

func TestPostgresTemporalRelationBeyondFirstThousand(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	person := f.save(Entity{Kind: "agent", Title: "Member"})
	group := f.save(Entity{Kind: "agent", Title: "Group"})

	// 批量构造不同署名。只有第 1001 条在查询期间生效，前五个窗口都不应占用历史结果名额。
	_, err := f.s.DB.Exec(`WITH edges AS (
 SELECT gen_random_uuid() id, n FROM generate_series(1,1001) n
)
INSERT INTO catalog.relations(id,source_id,target_id,type,version,document)
SELECT id,$1::uuid,$2::uuid,'member_of',1,
 jsonb_build_object('id',id,'type','member_of','source_id',$1::uuid,'target_id',$2::uuid,'version',1,'position',n,
 'attributes',jsonb_build_object('credit_role','credit '||n,'begin_date',CASE WHEN n=1001 THEN '2020-01-01' ELSE '2030-01-01' END))
FROM edges`, person.ID, group.ID)
	if err != nil {
		t.Fatal(err)
	}
	// 普通关系查询仍按调用方的分页参数返回。
	page, err := f.s.EntityLinks(ctx, person.ID, 25, 0, nil)
	if err != nil || len(page.Items) != 25 || !page.HasMore {
		t.Fatalf("first page: count=%d more=%v err=%v", len(page.Items), page.HasMore, err)
	}
	diff, err := f.s.EntityTemporalCompare(ctx, person.ID, TemporalCompareQuery{From: "2019-01-01", To: "2021-01-01"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	before, after := diff.FromSnapshot.ActiveRelations, diff.ToSnapshot.ActiveRelations
	if len(before) != 0 || len(after) != 1 || after[0].Position != 1001 || after[0].TargetID != group.ID {
		t.Fatalf("unexpected membership history: before=%v after=%v", before, after)
	}
	if len(diff.RelationChanges) != 1 || diff.RelationChanges[0].Change != "added" || diff.RelationChanges[0].TargetID != group.ID {
		t.Fatalf("expected a single addition: %+v", diff.RelationChanges)
	}
}
