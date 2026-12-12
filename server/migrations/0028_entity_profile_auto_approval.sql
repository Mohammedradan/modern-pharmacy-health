-- M10 / 0028: allow auto-approved entity profiles.
-- M0027's CHECK required review metadata for every 'approved' row, which
-- conflicted with the registration path: categories that do NOT require
-- admin approval (requires_admin_approval=0) insert an already-approved
-- profile whose reviewer is never known at creation time.
-- The fix keeps the strict rule for rejected/suspended (where a reviewer is
-- always present) and permits 'approved' rows to be created without review
-- metadata when the entity was auto-approved.

CREATE TABLE entity_profiles_v2 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  category_code TEXT NOT NULL REFERENCES entity_categories(code),
  business_name TEXT NOT NULL,
  license_number TEXT,
  address_text TEXT,
  contact_phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','suspended','rejected')),
  form_data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  review_note TEXT,
  CHECK (
    (status='pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND review_note IS NULL) OR
    (status='approved') OR
    (status IN ('rejected','suspended') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
) STRICT;

INSERT INTO entity_profiles_v2 (
  id, user_id, category_code, business_name, license_number, address_text,
  contact_phone, status, form_data, created_at, updated_at, reviewed_by,
  reviewed_at, review_note
)
SELECT id, user_id, category_code, business_name, license_number, address_text,
  contact_phone, status, form_data, created_at, updated_at, reviewed_by,
  reviewed_at, review_note
FROM entity_profiles;

DROP TABLE entity_profiles;

ALTER TABLE entity_profiles_v2 RENAME TO entity_profiles;

CREATE INDEX entity_profiles_status ON entity_profiles(status, category_code);
