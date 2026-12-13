-- 无法区分升级后的预设和管理员主动配置的相同规则。
DO $$ BEGIN RAISE EXCEPTION '000053_album_shelf is irreversible'; END $$;
