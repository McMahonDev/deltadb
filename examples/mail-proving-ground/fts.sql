-- Full-text search over the messages a device holds (and, on the hub, over all of them): an external-content FTS5 index kept by
-- triggers. The index stores no copy of the text; it points at message.rowid. Not synced (its name contains _fts): each database
-- builds its own from the rows it holds, so a window holds a small index and the whole mailbox a large one.
CREATE VIRTUAL TABLE `message_fts` USING fts5(subject, sender, from_addr, to_text, snippet, content='message', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER `message_fts_i` AFTER INSERT ON `message` BEGIN
  INSERT INTO message_fts(rowid, subject, sender, from_addr, to_text, snippet) VALUES (new.rowid, new.subject, new.sender, new.from_addr, new.to_text, new.snippet);
END;
--> statement-breakpoint
CREATE TRIGGER `message_fts_d` AFTER DELETE ON `message` BEGIN
  INSERT INTO message_fts(message_fts, rowid, subject, sender, from_addr, to_text, snippet) VALUES ('delete', old.rowid, old.subject, old.sender, old.from_addr, old.to_text, old.snippet);
END;
--> statement-breakpoint
CREATE TRIGGER `message_fts_u` AFTER UPDATE OF subject, sender, from_addr, to_text, snippet ON `message` BEGIN
  INSERT INTO message_fts(message_fts, rowid, subject, sender, from_addr, to_text, snippet) VALUES ('delete', old.rowid, old.subject, old.sender, old.from_addr, old.to_text, old.snippet);
  INSERT INTO message_fts(rowid, subject, sender, from_addr, to_text, snippet) VALUES (new.rowid, new.subject, new.sender, new.from_addr, new.to_text, new.snippet);
END;
