-- M9.25: branch-scoped support tickets with customer isolation and append-only messages.
CREATE TABLE support_tickets (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  order_id TEXT REFERENCES orders(id),
  category TEXT NOT NULL CHECK(category IN ('delivery','complaint','account','clinical','other')),
  subject TEXT NOT NULL CHECK(length(trim(subject)) BETWEEN 3 AND 120),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','waiting_customer','resolved','closed')),
  assigned_user_id TEXT REFERENCES users(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  CHECK((status IN ('resolved','closed') AND resolved_at IS NOT NULL) OR
        (status NOT IN ('resolved','closed') AND resolved_at IS NULL))
) STRICT;
CREATE INDEX support_tickets_branch_status ON support_tickets(branch_id,status,updated_at DESC);
CREATE INDEX support_tickets_customer ON support_tickets(customer_id,created_at DESC);
CREATE INDEX support_tickets_order ON support_tickets(order_id);

CREATE TABLE support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id),
  author_user_id TEXT NOT NULL REFERENCES users(id),
  audience TEXT NOT NULL CHECK(audience IN ('customer','staff')),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX support_messages_ticket ON support_messages(ticket_id,created_at,id);
CREATE TRIGGER support_messages_no_update BEFORE UPDATE ON support_messages BEGIN
  SELECT RAISE(ABORT,'support messages are append-only');
END;
CREATE TRIGGER support_messages_no_delete BEFORE DELETE ON support_messages BEGIN
  SELECT RAISE(ABORT,'support messages cannot be deleted');
END;

CREATE TABLE support_command_keys (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(actor_user_id,operation,idempotency_key)
) STRICT;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='support_agent' AND p.code IN ('support.manage','support.reply');
