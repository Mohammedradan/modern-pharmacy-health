-- M9.35: patient treatment intake, pharmacist quotations and private in-request chat.
CREATE TABLE treatment_requests (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  request_type TEXT NOT NULL CHECK(request_type IN ('prescription_image','medicine_name','symptom_consultation')),
  medicine_name TEXT,
  requested_quantity TEXT,
  concentration TEXT,
  symptoms TEXT,
  symptom_duration TEXT,
  age_group TEXT,
  allergies TEXT,
  chronic_conditions TEXT,
  attachment_storage_key TEXT UNIQUE,
  attachment_mime_type TEXT CHECK(attachment_mime_type IS NULL OR attachment_mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  attachment_size_bytes INTEGER CHECK(attachment_size_bytes IS NULL OR attachment_size_bytes BETWEEN 1 AND 5242880),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','under_review','needs_info','quoted','approved','converted_to_order','rejected','cancelled')),
  pharmacist_notes TEXT,
  usage_instructions TEXT,
  rejection_reason TEXT,
  prescription_verified_by TEXT REFERENCES users(id),
  prescription_verified_at TEXT,
  order_id TEXT REFERENCES orders(id),
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK((request_type='prescription_image' AND attachment_storage_key IS NOT NULL) OR request_type<>'prescription_image')
) STRICT;

CREATE TABLE treatment_request_items (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES treatment_requests(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  product_unit_id TEXT NOT NULL,

  quantity_numerator INTEGER NOT NULL CHECK(quantity_numerator > 0),
  quantity_denominator INTEGER NOT NULL DEFAULT 1 CHECK(quantity_denominator > 0),
  unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor >= 0),
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  is_alternative INTEGER NOT NULL DEFAULT 0 CHECK(is_alternative IN (0,1)),
  dosage_note TEXT,
  line_no INTEGER NOT NULL CHECK(line_no > 0),
  prescription_verified INTEGER NOT NULL DEFAULT 0 CHECK(prescription_verified IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE(request_id,line_no),
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id)
) STRICT;

CREATE TABLE treatment_request_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES treatment_requests(id) ON DELETE CASCADE,
  sender_user_id TEXT REFERENCES users(id),
  sender_role TEXT NOT NULL CHECK(sender_role IN ('patient','pharmacist','system')),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
  attachment_storage_key TEXT UNIQUE,
  attachment_mime_type TEXT CHECK(attachment_mime_type IS NULL OR attachment_mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  attachment_size_bytes INTEGER CHECK(attachment_size_bytes IS NULL OR attachment_size_bytes BETWEEN 1 AND 5242880),
  read_by_patient_at TEXT,
  read_by_staff_at TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX treatment_requests_branch_status_idx ON treatment_requests(branch_id,status,created_at);
CREATE INDEX treatment_requests_customer_idx ON treatment_requests(customer_id,created_at);
CREATE INDEX treatment_messages_request_id_idx ON treatment_request_messages(request_id,id);
CREATE INDEX treatment_messages_unread_patient_idx ON treatment_request_messages(request_id,read_by_patient_at,id);
CREATE INDEX treatment_messages_unread_staff_idx ON treatment_request_messages(request_id,read_by_staff_at,id);

INSERT INTO permissions(id,code,description)
VALUES('permission-treatment-requests-read','treatment_requests.read','Read treatment request queue and details'),
      ('permission-treatment-requests-review','treatment_requests.review','Review and quote patient treatment requests')
ON CONFLICT(code) DO NOTHING;

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN ('treatment_requests.read','treatment_requests.review')
WHERE r.code IN ('pharmacist','owner','branch_manager')
ON CONFLICT DO NOTHING;

-- Pharmacists may create the patient-approved order produced by their treatment quote.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='orders.create'
WHERE r.code='pharmacist';
