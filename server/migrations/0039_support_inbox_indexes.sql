-- Phase 1: cover the support inbox ordering used by staff and customers.
-- Additive indexes are safe for existing databases and avoid temporary sorts on every poll.
CREATE INDEX IF NOT EXISTS support_tickets_branch_updated
  ON support_tickets(branch_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS support_tickets_customer_updated
  ON support_tickets(customer_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS support_messages_ticket_row
  ON support_messages(ticket_id, created_at DESC, id DESC);
