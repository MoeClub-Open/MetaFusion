-- 发行、运营职责统一存为 Release → Agent 关系。只改活动目录，旧提交、终态记录和副本保持原样。
DO $migration$
DECLARE
    retired constant text[] := ARRAY['publisher', 'operator'];
    original jsonb;
    defs jsonb;
    item record;
    tpl jsonb;
    key_name text;
    rule jsonb;
    problem text;
    sys_id uuid := gen_random_uuid();
    sys_seq bigint;
    note constant text := 'Represent release publishers and operators as relations';
BEGIN
    -- 与定义保存共用锁，检查和迁移期间不允许改动依赖的事实或查询。
    PERFORM pg_advisory_xact_lock(740203);
    LOCK TABLE catalog.entities, catalog.release_subjects, catalog.relations,
        catalog.shelves, catalog.user_preferences IN SHARE ROW EXCLUSIVE MODE;
    SELECT document INTO original FROM catalog.definition_config WHERE singleton FOR UPDATE;
    defs := original;

    IF defs->'fields' ?| ARRAY['published_by','operated_by'] THEN
        RAISE EXCEPTION '054: custom published_by/operated_by fields conflict with reserved relation names';
    END IF;
    SELECT id::text INTO problem FROM catalog.entities
    WHERE state = 'active' AND (
        (kind <> 'release' AND document->'attributes' ?| retired)
        OR document #> '{attributes,attribute_history}' @> '[{"field":"publisher"}]'
        OR document #> '{attributes,attribute_history}' @> '[{"field":"operator"}]'
    ) LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '054: resolve non-release publisher/operator or attribute_history on % before migration', problem;
    END IF;

    SELECT location INTO problem FROM (
        SELECT 'shelf ' || slug AS location, query FROM catalog.shelves
        UNION ALL
        SELECT 'personal shelf ' || (s->>'slug'), s->'query'
        FROM catalog.user_preferences p, jsonb_array_elements(NULLIF(p.home_shelves->'sections','null')) s
    ) queries WHERE query->'fields' ?| retired OR query->'vocab_terms' ?| retired LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '054: replace publisher/operator filters in % before migration', problem;
    END IF;

    -- 空引用不生成边。非空但缺失、已删除或类型错误的目标不能被静默丢弃。
    CREATE TEMP TABLE mf054_roles ON COMMIT DROP AS
    SELECT e.id AS source_id, m.field, m.rel_type, a.id AS target_id,
        NULLIF(btrim(e.document->'attributes'->>m.field), '') AS raw_target
    FROM catalog.entities e
    CROSS JOIN (VALUES ('publisher','published_by'), ('operator','operated_by')) m(field,rel_type)
    LEFT JOIN catalog.entities a ON a.id::text = lower(btrim(e.document->'attributes'->>m.field))
        AND a.kind = 'agent' AND a.state = 'active'
    WHERE e.kind = 'release' AND e.state = 'active' AND e.document->'attributes' ? m.field;

    SELECT source_id::text || '.' || field INTO problem FROM mf054_roles
    WHERE raw_target IS NOT NULL AND target_id IS NULL LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '054: % must reference an active agent', problem;
    END IF;
    SELECT r.id::text INTO problem FROM mf054_roles c JOIN catalog.relations r
        ON r.source_id=c.target_id AND r.target_id=c.source_id AND r.type=c.rel_type LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '054: resolve reversed release role relation % before migration', problem;
    END IF;

    FOREACH key_name IN ARRAY retired LOOP
        rule := defs #> ARRAY['fields',key_name];
        IF rule IS NOT NULL AND (NOT (rule @> '{"type":"entity","kinds":["agent"],"applicable_kinds":["release"]}')
            OR rule->'kinds' <> '["agent"]' OR rule->'applicable_kinds' <> '["release"]'
            OR rule @> '{"required":true}') THEN
            RAISE EXCEPTION '054: resolve custom field definition % before migration', key_name;
        END IF;
    END LOOP;
    SELECT key INTO problem FROM jsonb_each(defs->'relations')
    WHERE value->'fields' ?| retired OR value->'reference_scopes' ?| retired LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '054: relation % references publisher/operator as an attribute', problem;
    END IF;

    -- 有上下文的既有关系保留全部限定信息，不再补一条无条件的同职责边。
    CREATE TEMP TABLE mf054_new ON COMMIT DROP AS
    SELECT gen_random_uuid() AS id, c.source_id, c.target_id, c.rel_type
    FROM mf054_roles c
    WHERE c.target_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM catalog.relations r WHERE r.source_id = c.source_id
            AND r.target_id = c.target_id AND r.type = c.rel_type
    );
    FOR key_name IN SELECT DISTINCT rel_type FROM mf054_roles WHERE target_id IS NOT NULL LOOP
        rule := defs #> ARRAY['relations',key_name];
        IF rule IS NULL OR NOT (rule @> '{"enabled":true,"source_kinds":["release"],"target_kinds":["agent"]}') THEN
            RAISE EXCEPTION '054: missing, disabled or incompatible release-to-agent relation definition %', key_name;
        END IF;
        IF NOT EXISTS (SELECT FROM mf054_new WHERE rel_type=key_name) THEN CONTINUE; END IF;
        IF COALESCE((rule->>'max_incoming')::int,0) <> 0 OR COALESCE((rule->>'max_outgoing')::int,0) <> 0
            OR rule @> '{"acyclic":true}' OR rule @> '{"symmetric":true}' OR rule @> '{"unique_position":true}'
            OR COALESCE(rule->>'scope','') <> '' OR COALESCE(rule->>'usage','') <> ''
            OR COALESCE(rule->>'cycle_group','') <> ''
            OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(NULLIF(rule->'fields','null')) f
                WHERE defs #> ARRAY['fields',f] @> '{"required":true}') THEN
            RAISE EXCEPTION '054: constrained relation definition % cannot accept unqualified release-to-agent edges', key_name;
        END IF;
    END LOOP;

    -- 只改模板里存放字段码的数组。条件里的 operator 是运算符，不能按 JSON 键名全局替换。
    FOR item IN SELECT * FROM jsonb_each(defs->'templates') LOOP
        tpl := item.value;
        IF tpl->>'primary_date_field' = ANY(retired) OR tpl->'match' @> '[{"field":"publisher"}]'
            OR tpl->'match' @> '[{"field":"operator"}]' THEN
            RAISE EXCEPTION '054: template % depends on publisher/operator for selection or dates', item.key;
        END IF;
        FOREACH key_name IN ARRAY ARRAY['columns','badge_fields','facet_fields'] LOOP
            IF tpl->key_name ?| retired THEN
                tpl := jsonb_set(tpl, ARRAY[key_name], (tpl->key_name) - retired);
            END IF;
        END LOOP;
        IF jsonb_typeof(tpl->'sections') = 'array' THEN
            tpl := jsonb_set(tpl, '{sections}', (
                SELECT COALESCE(jsonb_agg(CASE WHEN s->'fields' ?| retired
                    THEN jsonb_set(s, '{fields}', (s->'fields') - retired) ELSE s END ORDER BY ord), '[]')
                FROM jsonb_array_elements(tpl->'sections') WITH ORDINALITY a(s,ord)
                WHERE NOT COALESCE(s->'fields' ?| retired AND (s->'fields') - retired = '[]'::jsonb, false)
            ));
        END IF;
        IF tpl IS DISTINCT FROM item.value THEN
            defs := jsonb_set(defs, ARRAY['templates',item.key], tpl);
        END IF;
    END LOOP;
    defs := defs #- '{fields,publisher}' #- '{fields,operator}';
    IF defs IS DISTINCT FROM original THEN
        UPDATE catalog.definition_config SET document = defs, etag = gen_random_uuid()::text, updated_at = now()
        WHERE singleton;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM mf054_roles) THEN RETURN; END IF;
    INSERT INTO catalog.relations(id,version,type,source_id,target_id,document)
    SELECT id,1,rel_type,source_id,target_id,jsonb_build_object(
        'id',id,'version',1,'type',rel_type,'source_id',source_id,'target_id',target_id,
        'position',0,'attributes','{}'::jsonb)
    FROM mf054_new;
    UPDATE catalog.entities e SET version = e.version + 1, updated_at = now(),
        document = (e.document #- '{attributes,publisher}' #- '{attributes,operator}')
            || jsonb_build_object('version',e.version + 1,'updated_at',now())
    WHERE e.id IN (SELECT source_id FROM mf054_roles);

    -- 沿用正式写入的稀疏快照。主体存在侧表，完整快照、修订和搜索事件都需带回 subjects。
    CREATE TEMP TABLE mf054_changes ON COMMIT DROP AS
    SELECT p.target, p.target_id, (
        SELECT v.document FROM catalog.catalog_record_versions v
        WHERE v.target=p.target AND v.target_id=p.target_id ORDER BY v.sequence DESC LIMIT 1
    ) AS before_doc, CASE WHEN p.target='entity' THEN (
        SELECT (e.document - 'medium_formats') || jsonb_build_object(
            'id',e.id,'kind',e.kind,'state',e.state,'title',e.title,'created_by',e.created_by,
            'subjects',COALESCE((
                SELECT jsonb_agg(jsonb_build_object('work_id',x.work_id,'role',x.role,'position',x.position)
                    || CASE WHEN x.attributes IN ('{}','null') THEN '{}'::jsonb
                        ELSE jsonb_build_object('attributes',x.attributes) END ORDER BY x.position,x.work_id)
                FROM catalog.release_subjects x WHERE x.release_id=e.id
            ),'[]'::jsonb))
        FROM catalog.entities e WHERE e.id=p.target_id
    ) ELSE (SELECT r.document FROM catalog.relations r WHERE r.id=p.target_id) END AS after_doc
    FROM catalog.pending_record_versions p WHERE p.transaction_id=txid_current();

    INSERT INTO catalog.commits(id,actor_id,request_hash,request,result,author_snapshot,parent_id,
        message,kind,snapshot_scope,merged_at,merged_by)
    SELECT sys_id,'system',encode(sha256(convert_to('{"operation":"integrate","migration":54}','UTF8')),'hex'),
        '{"operation":"integrate","migration":54}','{}','{"id":"system","username":"system"}',
        commit_id,note,'rebase','catalog',now(),'system'
    FROM catalog.catalog_head WHERE singleton FOR UPDATE;
    INSERT INTO catalog.commit_operations(commit_id,operation,source_ids) VALUES(sys_id,'integrate','{}');
    INSERT INTO catalog.catalog_versions(commit_id) VALUES(sys_id) RETURNING sequence INTO sys_seq;
    UPDATE catalog.catalog_head SET commit_id=sys_id WHERE singleton;
    INSERT INTO catalog.catalog_record_versions(sequence,target,target_id,document)
    SELECT sys_seq,target,target_id,after_doc FROM mf054_changes;
    INSERT INTO catalog.commit_objects(commit_id,target,target_id,base_version,base_document,before_document,after_document)
    SELECT sys_id,target,target_id,COALESCE((before_doc->>'version')::bigint,0),before_doc,before_doc,after_doc
    FROM mf054_changes;

    WITH revisions AS (
        INSERT INTO catalog.revisions(target_id,version,actor_name,edit_note,sources,snapshot)
        SELECT target_id::text,(after_doc->>'version')::bigint,'system',note,'[]',after_doc
        FROM mf054_changes RETURNING id
    )
    INSERT INTO catalog.revision_commits(revision_id,commit_id) SELECT id,sys_id FROM revisions;
    INSERT INTO catalog.outbox(id,type,entity_id,version,payload)
    SELECT gen_random_uuid(),target || '.saved',target_id::text,(after_doc->>'version')::bigint,after_doc
    FROM mf054_changes;
    DELETE FROM catalog.pending_record_versions WHERE transaction_id=txid_current();
END
$migration$;

UPDATE catalog.schema_contract SET version = 54 WHERE singleton;
