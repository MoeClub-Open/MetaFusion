-- 仅替换与 045 预设完全一致的音乐规则，保留管理员改动、分区元信息与个人覆盖。
UPDATE catalog.shelves
SET query = '{"vocab_terms":{"creation_form":["original_album","doujin_album","compilation_album","soundtrack","ep"]}}'::jsonb
WHERE slug = 'music'
  AND query = '{"vocab_terms":{"creation_form":["song","single","ep","original_album","doujin_album","soundtrack","compilation_album","music_video","music"]}}'::jsonb;

UPDATE catalog.schema_contract SET version = 53 WHERE singleton;
