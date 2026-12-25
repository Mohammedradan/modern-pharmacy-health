-- M8 / 0038: manual journal drafts.
-- Drafts (status='draft') may be edited, discarded and then posted through the service layer.
-- Posted and reversed journals stay immutable: no update or delete trigger relaxes their rows.
-- Original migrations are not edited; the replaced triggers are dropped and recreated here.

INSERT INTO permissions(id,code,description,scope) VALUES
 ('accounting.journal.draft','accounting.journal.draft','Create, edit and discard manual journal drafts','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='accounting.journal.draft'
WHERE r.code IN ('owner','branch_manager');
-- Reversal stays with owner and branch manager; restate it so the grant is explicit and idempotent.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='accounting.journal.reverse'
WHERE r.code IN ('owner','branch_manager');

-- Draft-only delete: a journal header may be removed only while it is still a draft.
DROP TRIGGER journal_entries_no_delete;
CREATE TRIGGER journal_entries_draft_delete_only
BEFORE DELETE ON journal_entries WHEN OLD.status<>'draft'
BEGIN SELECT RAISE(ABORT,'journals cannot be deleted'); END;

-- Draft lines may be removed (for draft edits and discards); posted lines remain immutable.
DROP TRIGGER journal_lines_no_delete;
CREATE TRIGGER journal_lines_posted_delete_block
BEFORE DELETE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=OLD.journal_entry_id AND branch_id=OLD.branch_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'journal lines are immutable'); END;

-- A draft may only become posted; it can never jump to reversed or back.
CREATE TRIGGER journal_entries_draft_transition_guard
BEFORE UPDATE OF status ON journal_entries
WHEN OLD.status='draft' AND NEW.status NOT IN ('draft','posted')
BEGIN SELECT RAISE(ABORT,'draft journals can only be posted'); END;
