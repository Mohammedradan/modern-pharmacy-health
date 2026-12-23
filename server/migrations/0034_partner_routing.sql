-- M12 / 0034: Phase 2 — route customer orders and consented treatment requests
-- into the existing unified partner inbox, with lazy 4h expiry and automatic
-- reassignment to the internal pharmacist queue on reject or expiry.
-- No new order or treatment_request statuses, no API keys and no webhooks.

INSERT INTO permissions(id, code, description, scope) VALUES
  ('partner-requests-route', 'partner_requests.route',
   'Route customer orders and consented treatment requests to approved partner pharmacists', 'branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('owner','branch_manager') AND p.code='partner_requests.route';

-- Internal queue badges and current partner routing marker. Status columns stay untouched.
ALTER TABLE orders ADD COLUMN partner_routed_profile_id TEXT REFERENCES entity_profiles(id);
ALTER TABLE orders ADD COLUMN partner_return_badge TEXT
  CHECK (partner_return_badge IN ('partner_rejected','partner_no_response') OR partner_return_badge IS NULL);
CREATE INDEX orders_partner_return ON orders(branch_id,partner_return_badge);

-- Explicit patient consent is required before any external partner can see a
-- treatment request, and only minimal medication/pricing lines may be shared.
ALTER TABLE treatment_requests ADD COLUMN partner_share_consent INTEGER NOT NULL DEFAULT 0
  CHECK (partner_share_consent IN (0,1));
ALTER TABLE treatment_requests ADD COLUMN partner_share_consent_at TEXT;
ALTER TABLE treatment_requests ADD COLUMN partner_routed_profile_id TEXT REFERENCES entity_profiles(id);
ALTER TABLE treatment_requests ADD COLUMN partner_return_badge TEXT
  CHECK (partner_return_badge IN ('partner_rejected','partner_no_response') OR partner_return_badge IS NULL);
CREATE INDEX treatment_requests_partner_return ON treatment_requests(branch_id,partner_return_badge);

CREATE TRIGGER treatment_requests_partner_consent_insert
BEFORE INSERT ON treatment_requests
WHEN (NEW.partner_share_consent=1 AND NEW.partner_share_consent_at IS NULL)
  OR (NEW.partner_share_consent=0 AND NEW.partner_share_consent_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT,'partner consent timestamp mismatch');
END;
CREATE TRIGGER treatment_requests_partner_consent_update
BEFORE UPDATE OF partner_share_consent,partner_share_consent_at ON treatment_requests
WHEN (NEW.partner_share_consent=1 AND NEW.partner_share_consent_at IS NULL)
  OR (NEW.partner_share_consent=0 AND NEW.partner_share_consent_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT,'partner consent timestamp mismatch');
END;

-- Append-only event sequence gains two event types (never new statuses).
CREATE TABLE treatment_request_events_v2 (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES treatment_requests(id),
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  event_type TEXT NOT NULL CHECK(event_type IN ('submitted','review_started','info_requested',
    'quoted','prescription_verified','approved','converted_to_order','rejected','cancelled',
    'partner_routed','partner_returned')),
  note TEXT,
  occurred_at TEXT NOT NULL
) STRICT;
INSERT INTO treatment_request_events_v2(id,request_id,actor_user_id,event_type,note,occurred_at)
  SELECT id,request_id,actor_user_id,event_type,note,occurred_at FROM treatment_request_events;
DROP TABLE treatment_request_events;
ALTER TABLE treatment_request_events_v2 RENAME TO treatment_request_events;
CREATE INDEX treatment_request_events_history ON treatment_request_events(request_id,occurred_at);
CREATE TRIGGER treatment_request_events_no_update BEFORE UPDATE ON treatment_request_events BEGIN
  SELECT RAISE(ABORT,'treatment request events are append-only');
END;
CREATE TRIGGER treatment_request_events_no_delete BEFORE DELETE ON treatment_request_events BEGIN
  SELECT RAISE(ABORT,'treatment request events cannot be deleted');
END;

-- Rebuild the unified inbox with the two new source types and internal-queue
-- return bookkeeping. P1 rows remain untouched and are copied verbatim.
CREATE TABLE partner_inbound_requests_v2 (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  sender_partner_profile_id TEXT REFERENCES entity_profiles(id),
  source_type TEXT NOT NULL DEFAULT 'wholesale_exchange'
    CHECK (source_type IN ('wholesale_exchange','customer_order','treatment_request')),
  source_ref TEXT,
  source_branch_id TEXT REFERENCES branches(id),
  source_internal_id TEXT,
  items_json TEXT NOT NULL,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','expired')),
  decision_reason TEXT CHECK (decision_reason IS NULL OR length(trim(decision_reason)) BETWEEN 8 AND 500),
  decided_at TEXT,
  decided_by TEXT REFERENCES users(id),
  return_badge TEXT CHECK (return_badge IN ('partner_rejected','partner_no_response') OR return_badge IS NULL),
  reassigned_at TEXT,
  reassigned_to TEXT CHECK (reassigned_to IS NULL OR reassigned_to='internal_pharmacist'),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (sender_partner_profile_id IS NULL OR sender_partner_profile_id <> partner_profile_id),
  CHECK (expires_at > created_at),
  CHECK (
    (status='pending' AND decision_reason IS NULL AND decided_at IS NULL AND decided_by IS NULL) OR
    (status='accepted' AND decision_reason IS NULL AND decided_at IS NOT NULL AND decided_by IS NOT NULL) OR
    (status='rejected' AND decision_reason IS NOT NULL AND decided_at IS NOT NULL AND decided_by IS NOT NULL) OR
    (status='expired' AND decision_reason IS NULL AND decided_at IS NOT NULL AND decided_by IS NULL)
  ),
  CHECK (
    (source_type='wholesale_exchange' AND sender_partner_profile_id IS NOT NULL
      AND source_branch_id IS NULL AND source_internal_id IS NULL
      AND return_badge IS NULL AND reassigned_at IS NULL AND reassigned_to IS NULL)
    OR
    (source_type<>'wholesale_exchange' AND sender_partner_profile_id IS NULL
      AND source_branch_id IS NOT NULL AND source_internal_id IS NOT NULL AND source_ref IS NOT NULL
      AND ((status IN ('pending','accepted') AND return_badge IS NULL AND reassigned_at IS NULL
              AND reassigned_to IS NULL)
           OR (status IN ('rejected','expired') AND return_badge IS NOT NULL
              AND reassigned_at IS NOT NULL AND reassigned_to='internal_pharmacist')))
  )
) STRICT;
INSERT INTO partner_inbound_requests_v2(id,partner_profile_id,sender_partner_profile_id,source_type,
  source_ref,items_json,currency_code,status,decision_reason,decided_at,decided_by,created_at,expires_at)
  SELECT id,partner_profile_id,sender_partner_profile_id,source_type,source_ref,items_json,
    currency_code,status,decision_reason,decided_at,decided_by,created_at,expires_at
  FROM partner_inbound_requests;
DROP TABLE partner_inbound_requests;
ALTER TABLE partner_inbound_requests_v2 RENAME TO partner_inbound_requests;
CREATE INDEX partner_inbound_recipient_status
  ON partner_inbound_requests(partner_profile_id,status,expires_at,created_at DESC);
CREATE INDEX partner_inbound_sender_time
  ON partner_inbound_requests(sender_partner_profile_id,created_at DESC);
CREATE INDEX partner_inbound_routed_source
  ON partner_inbound_requests(source_type,source_internal_id,status);
CREATE TRIGGER partner_inbound_identity_immutable
BEFORE UPDATE OF id,partner_profile_id,sender_partner_profile_id,source_type,source_ref,
  source_branch_id,source_internal_id,items_json,currency_code,created_at,expires_at
ON partner_inbound_requests BEGIN
  SELECT RAISE(ABORT,'partner inbound request identity is immutable');
END;
CREATE TRIGGER partner_inbound_decision_final
BEFORE UPDATE OF status ON partner_inbound_requests
WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT,'partner inbound decision is final');
END;
CREATE TRIGGER partner_inbound_no_delete
BEFORE DELETE ON partner_inbound_requests BEGIN
  SELECT RAISE(ABORT,'partner inbound requests cannot be deleted');
END;
