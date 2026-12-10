-- B1 搜索 FTS5：external-content 虚拟表 + 触发器 + 一次性回填（LIKE 回退仍保留在代码层）
CREATE VIRTUAL TABLE IF NOT EXISTS ft_thread USING fts5(subject, tags, summary, content='bbs_thread', content_rowid='tid', tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS ft_post USING fts5(message, content='bbs_post', content_rowid='pid', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS ft_thread_ai AFTER INSERT ON bbs_thread BEGIN
  INSERT INTO ft_thread(rowid, subject, tags, summary) VALUES (new.tid, new.subject, new.tags, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS ft_thread_ad AFTER DELETE ON bbs_thread BEGIN
  INSERT INTO ft_thread(ft_thread, rowid, subject, tags, summary) VALUES('delete', old.tid, old.subject, old.tags, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS ft_thread_au AFTER UPDATE ON bbs_thread BEGIN
  INSERT INTO ft_thread(ft_thread, rowid, subject, tags, summary) VALUES('delete', old.tid, old.subject, old.tags, old.summary);
  INSERT INTO ft_thread(rowid, subject, tags, summary) VALUES (new.tid, new.subject, new.tags, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS ft_post_ai AFTER INSERT ON bbs_post BEGIN
  INSERT INTO ft_post(rowid, message) VALUES (new.pid, new.message);
END;
CREATE TRIGGER IF NOT EXISTS ft_post_ad AFTER DELETE ON bbs_post BEGIN
  INSERT INTO ft_post(ft_post, rowid, message) VALUES('delete', old.pid, old.message);
END;
CREATE TRIGGER IF NOT EXISTS ft_post_au AFTER UPDATE ON bbs_post BEGIN
  INSERT INTO ft_post(ft_post, rowid, message) VALUES('delete', old.pid, old.message);
  INSERT INTO ft_post(rowid, message) VALUES (new.pid, new.message);
END;
INSERT INTO ft_thread(rowid, subject, tags, summary) SELECT tid, subject, tags, summary FROM bbs_thread WHERE tid NOT IN (SELECT rowid FROM ft_thread);
INSERT INTO ft_post(rowid, message) SELECT pid, message FROM bbs_post WHERE pid NOT IN (SELECT rowid FROM ft_post);
