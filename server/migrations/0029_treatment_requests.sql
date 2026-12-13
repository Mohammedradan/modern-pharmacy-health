-- M11 / 0029: patient treatment requests with private medical media, pharmacist
-- quoting and an embedded patient/pharmacist conversation.
--
-- This migration is additive only: it never alters prescriptions, orders,
-- support tickets or any earlier table. Private media stays out of the database
-- (only its opaque storage key, MIME type and byte size are recorded) and the
-- referenced files live under the private-files root, never under public/.

INSERT INTO permissions(id, code, description, scope) VALUES
  ('treatment-requests-read','treatment_requests.read',
   'Read branch treatment requests and their embedded conversations','branch'),
  ('treatment-requests-review','treatment_requests.review',
   'Review, quote, request clarification and close treatment requests','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('owner','branch_manager')
  AND p.code IN ('treatment_requests.read','treatment_requests.review');

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='pharmacist'
  AND p.code IN ('treatment_requests.read','treatment_requests.review');

-- A pharmacist completes the patient-approved quote as a real order, so the
-- reviewed conversion path needs order-create rights inside the branch.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='pharmacist' AND p.code='orders.create';

CREATE TABLE treatment_requests (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  request_type TEXT NOT NULL
    CHECK(request_type IN ('prescription_image','medicine_name','symptom_consultation')),
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK(status IN ('submitted','under_review','needs_info','quoted','approved',
      'converted_to_order','rejected','cancelled')),
  medicine_name TEXT
    CHECK(medicine_name IS NULL OR length(trim(medicine_name)) BETWEEN 1 AND 160),
  dosage_quantity TEXT
    CHECK(dosage_quantity IS NULL OR length(trim(dosage_quantity)) BETWEEN 1 AND 80),
  symptoms_description TEXT
    CHECK(symptoms_description IS NULL OR length(trim(symptoms_description)) BETWEEN 5 AND 1200),
  symptom_duration TEXT
    CHECK(symptom_duration IS NULL OR length(trim(symptom_duration)) BETWEEN 1 AND 80),
  age_group TEXT
    CHECK(age_group IS NULL OR age_group IN ('child','teen','adult','elderly')),
  allergies TEXT
    CHECK(allergies IS NULL OR length(trim(allergies)) BETWEEN 1 AND 300),
  chronic_conditions TEXT
    CHECK(chronic_conditions IS NULL OR length(trim(chronic_conditions)) BETWEEN 1 AND 300),
  patient_note TEXT
    CHECK(patient_note IS NULL OR length(trim(patient_note)) BETWEEN 1 AND 600),
  attachment_storage_key TEXT UNIQUE,
  attachment_mime_type TEXT
    CHECK(attachment_mime_type IS NULL OR
      attachment_mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  attachment_size_bytes INTEGER
    CHECK(attachment_size_bytes IS NULL OR attachment_size_bytes BETWEEN 1 AND 5242880),
  pharmacist_notes TEXT
    CHECK(pharmacist_notes IS NULL OR length(trim(pharmacist_notes)) BETWEEN 1 AND 1500),
  usage_instructions TEXT
    CHECK(usage_instructions IS NULL OR length(trim(usage_instructions)) BETWEEN 1 AND 1500),
  rejection_reason TEXT
    CHECK(rejection_reason IS NULL OR length(trim(rejection_reason)) BETWEEN 8 AND 1000),
  quote_version INTEGER NOT NULL DEFAULT 0 CHECK(quote_version>=0),
  quoted_total_minor INTEGER CHECK(quoted_total_minor IS NULL OR quoted_total_minor>=0),
  currency_code TEXT REFERENCES currencies(code),
  order_id TEXT REFERENCES orders(id),
  prescription_verified_by TEXT REFERENCES users(id),
  prescription_verified_at TEXT,
  reviewed_by TEXT REFERENCES users(id),
  quoted_by TEXT REFERENCES users(id),
  quoted_at TEXT,
  approved_at TEXT,
  converted_at TEXT,
  cancelled_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  CHECK(request_type<>'prescription_image' OR attachment_storage_key IS NOT NULL),
  CHECK(request_type<>'medicine_name' OR medicine_name IS NOT NULL),
  CHECK(request_type<>'symptom_consultation' OR symptoms_description IS NOT NULL),
  CHECK((attachment_storage_key IS NULL AND attachment_mime_type IS NULL AND attachment_size_bytes IS NULL) OR
        (attachment_storage_key IS NOT NULL AND attachment_mime_type IS NOT NULL AND attachment_size_bytes IS NOT NULL)),
  CHECK((prescription_verified_by IS NULL)=(prescription_verified_at IS NULL)),
  CHECK((quoted_total_minor IS NULL)=(currency_code IS NULL)),
  CHECK((status IN ('quoted','approved','converted_to_order') AND quoted_total_minor IS NOT NULL) OR
        (status NOT IN ('quoted','approved','converted_to_order'))),
  CHECK(status<>'rejected' OR rejection_reason IS NOT NULL),
  CHECK(status<>'cancelled' OR cancelled_at IS NOT NULL),
  CHECK(status<>'converted_to_order' OR (order_id IS NOT NULL AND converted_at IS NOT NULL))
) STRICT;
CREATE INDEX treatment_requests_branch_status ON treatment_requests(branch_id,status,updated_at DESC);
CREATE INDEX treatment_requests_customer ON treatment_requests(customer_id,updated_at DESC);
CREATE INDEX treatment_requests_order ON treatment_requests(order_id);

CREATE TRIGGER treatment_requests_identity_immutable
BEFORE UPDATE OF branch_id,customer_id,request_type,created_by,created_at,
  attachment_storage_key,attachment_mime_type,attachment_size_bytes
ON treatment_requests BEGIN
  SELECT RAISE(ABORT,'treatment request identity and attachment metadata are immutable');
END;
CREATE TRIGGER treatment_requests_no_delete BEFORE DELETE ON treatment_requests BEGIN
  SELECT RAISE(ABORT,'treatment requests cannot be deleted');
END;

-- Quoted lines are versioned: a re-quote appends a new version so the medical
-- record keeps every price the pharmacist proposed.
CREATE TABLE treatment_request_items (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES treatment_requests(id),
  quote_version INTEGER NOT NULL CHECK(quote_version>0),
  line_no INTEGER NOT NULL CHECK(line_no>0),
  product_id TEXT NOT NULL REFERENCES products(id),
  product_unit_id TEXT NOT NULL,
  quantity_numerator INTEGER NOT NULL CHECK(quantity_numerator>0),
  quantity_denominator INTEGER NOT NULL CHECK(quantity_denominator>0),
  unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor>=0),
  line_total_minor INTEGER NOT NULL CHECK(line_total_minor>=0),
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  product_name_snapshot TEXT NOT NULL,
  sku_snapshot TEXT NOT NULL,
  requires_prescription INTEGER NOT NULL DEFAULT 0 CHECK(requires_prescription IN (0,1)),
  is_alternative INTEGER NOT NULL DEFAULT 0 CHECK(is_alternative IN (0,1)),
  dosage_note TEXT
    CHECK(dosage_note IS NULL OR length(trim(dosage_note)) BETWEEN 1 AND 300),
  created_at TEXT NOT NULL,
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  UNIQUE(request_id,quote_version,line_no)
) STRICT;
CREATE INDEX treatment_request_items_quote ON treatment_request_items(request_id,quote_version,line_no);
CREATE TRIGGER treatment_request_items_no_update BEFORE UPDATE ON treatment_request_items BEGIN
  SELECT RAISE(ABORT,'quoted treatment request items are append-only');
END;
CREATE TRIGGER treatment_request_items_no_delete BEFORE DELETE ON treatment_request_items BEGIN
  SELECT RAISE(ABORT,'quoted treatment request items cannot be deleted');
END;

CREATE TABLE treatment_request_messages (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES treatment_requests(id),
  sender_user_id TEXT NOT NULL REFERENCES users(id),
  sender_role TEXT NOT NULL CHECK(sender_role IN ('patient','pharmacist','system')),
  body TEXT NOT NULL CHECK(length(body)<=2000),
  attachment_storage_key TEXT UNIQUE,
  attachment_mime_type TEXT
    CHECK(attachment_mime_type IS NULL OR
      attachment_mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  attachment_size_bytes INTEGER
    CHECK(attachment_size_bytes IS NULL OR attachment_size_bytes BETWEEN 1 AND 5242880),
  patient_read_at TEXT,
  staff_read_at TEXT,
  created_at TEXT NOT NULL,
  CHECK((attachment_storage_key IS NULL AND attachment_mime_type IS NULL AND attachment_size_bytes IS NULL) OR
        (attachment_storage_key IS NOT NULL AND attachment_mime_type IS NOT NULL AND attachment_size_bytes IS NOT NULL)),
  CHECK(length(trim(body))>=1 OR attachment_storage_key IS NOT NULL)
) STRICT;
CREATE INDEX treatment_request_messages_stream ON treatment_request_messages(request_id,created_at);
CREATE INDEX treatment_request_messages_patient_unread
  ON treatment_request_messages(request_id,patient_read_at);
CREATE INDEX treatment_request_messages_staff_unread
  ON treatment_request_messages(request_id,staff_read_at);
CREATE TRIGGER treatment_request_messages_content_immutable
BEFORE UPDATE OF request_id,sender_user_id,sender_role,body,attachment_storage_key,
  attachment_mime_type,attachment_size_bytes,created_at
ON treatment_request_messages BEGIN
  SELECT RAISE(ABORT,'treatment request message content is immutable');
END;
CREATE TRIGGER treatment_request_messages_no_delete BEFORE DELETE ON treatment_request_messages BEGIN
  SELECT RAISE(ABORT,'treatment request messages cannot be deleted');
END;

CREATE TABLE treatment_request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES treatment_requests(id),
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  event_type TEXT NOT NULL CHECK(event_type IN ('submitted','review_started','info_requested',
    'quoted','prescription_verified','approved','converted_to_order','rejected','cancelled')),
  note TEXT,
  occurred_at TEXT NOT NULL
) STRICT;
CREATE INDEX treatment_request_events_history ON treatment_request_events(request_id,occurred_at);
CREATE TRIGGER treatment_request_events_no_update BEFORE UPDATE ON treatment_request_events BEGIN
  SELECT RAISE(ABORT,'treatment request events are append-only');
END;
CREATE TRIGGER treatment_request_events_no_delete BEFORE DELETE ON treatment_request_events BEGIN
  SELECT RAISE(ABORT,'treatment request events cannot be deleted');
END;

CREATE TABLE treatment_request_command_keys (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(actor_user_id,operation,idempotency_key)
) STRICT;
