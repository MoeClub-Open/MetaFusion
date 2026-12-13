-- 多主体、分地区和分时段的关系不能无损压回单个属性。
DO $$ BEGIN RAISE EXCEPTION '000054_release_role_relations is irreversible'; END $$;
