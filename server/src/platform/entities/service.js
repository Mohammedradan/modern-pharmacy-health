import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { hashCustomerPassword } from '../auth/authentication.js';
import { normalizeYemeniPhone, CustomerRegistrationError } from '../customers/registration.js';

export class EntityPlatformError extends Error {
  constructor(code, message = 'The entity operation could not be completed.') {
    super(message);
    this.name = 'EntityPlatformError';
    this.code = code;
  }
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function nowIso(now) {
  if (typeof now === 'string' && now.trim()) return now;
  return new Date(now ?? Date.now()).toISOString();
}

// ---------- custom fields schema ----------

const FIELD_TYPES = new Set(['text', 'number', 'date', 'select', 'boolean']);
const MAX_OPTIONS = 40;

/**
 * One normalized shape for a registration field. `defaultValue` is always a
 * string so it can be compared with submitted form data, and it is validated
 * against the field type before anything is stored or applied.
 */
function normalizeDefault(field, options) {
  const raw = field.defaultValue;
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string' && typeof raw !== 'boolean' && typeof raw !== 'number') {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" has an invalid defaultValue.`);
  }
  const value = String(raw).trim();
  if (!value) return '';
  if (value.length > (field.maxLength ?? 240)) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" has an invalid defaultValue.`);
  }
  if (field.type === 'number' && !/^-?\d+$/.test(value)) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" defaultValue must be a whole number.`);
  }
  if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" defaultValue must be a YYYY-MM-DD date.`);
  }
  if (field.type === 'boolean' && !['true', 'false'].includes(value)) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" defaultValue must be true or false.`);
  }
  if (field.type === 'select' && !options.includes(value)) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" defaultValue must be one of its options.`);
  }
  return value;
}

function normalizeOptions(field) {
  if (field.type !== 'select') return [];
  const raw = field.options;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_OPTIONS) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" needs between 1 and ${MAX_OPTIONS} options.`);
  }
  const options = raw.map(option => (typeof option === 'string' ? option.trim() : ''));
  if (options.some(option => !option || option.length > 64)) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" has an invalid option label.`);
  }
  const unique = [...new Set(options)];
  if (unique.length !== options.length) {
    throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${field.key}" has duplicate options.`);
  }
  return unique;
}

export function parseFieldsSchema(text, { fieldName = 'customFields' } = {}) {
  let parsed;
  try { parsed = JSON.parse(text ?? '[]'); }
  catch { throw new EntityPlatformError('INVALID_SCHEMA', 'custom fields schema is not valid JSON.'); }
  if (!Array.isArray(parsed)) throw new EntityPlatformError('INVALID_SCHEMA', 'custom fields schema must be an array.');
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new EntityPlatformError('INVALID_SCHEMA', `custom field #${index + 1} is not an object.`);
    }
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key)) {
      throw new EntityPlatformError('INVALID_SCHEMA', `custom field #${index + 1} has an invalid key.`);
    }
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!label || label.length > 64) throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${key}" needs a label of at most 64 characters.`);
    const type = typeof entry.type === 'string' && FIELD_TYPES.has(entry.type) ? entry.type : 'text';
    const maxLength = entry.maxLength === undefined ? 240 : Number(entry.maxLength);
    if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 500) {
      throw new EntityPlatformError('INVALID_SCHEMA', `custom field "${key}" has an invalid maxLength.`);
    }
    const field = { key, label, type, required: entry.required === true, maxLength };
    const options = normalizeOptions({ ...field, options: entry.options });
    const defaultValue = normalizeDefault({ ...field, defaultValue: entry.defaultValue }, options);
    // Keep the stored JSON minimal: options exist only for select fields and an
    // empty default is simply absent, so old schemas stay byte-compatible.
    return {
      ...field,
      ...(options.length ? { options } : {}),
      ...(defaultValue ? { defaultValue } : {})
    };
  });
}


function parseJsonArray(text, code = 'INVALID_SCHEMA') {
  let parsed;
  try { parsed = JSON.parse(text ?? '[]'); }
  catch { throw new EntityPlatformError(code, 'stored JSON is invalid.'); }
  if (!Array.isArray(parsed)) throw new EntityPlatformError(code, 'stored JSON must be an array.');
  return parsed;
}

function parseJsonObject(text, code = 'INVALID_SCHEMA') {
  let parsed;
  try { parsed = JSON.parse(text ?? '{}'); }
  catch { throw new EntityPlatformError(code, 'stored JSON is invalid.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new EntityPlatformError(code, 'stored JSON must be an object.');
  }
  return parsed;
}

function categoryJson(row) {
  return {
    code: row.code,
    nameAr: row.name_ar,
    description: row.description,
    icon: row.icon,
    isActive: row.is_active === 1,
    allowSelfRegistration: row.allow_self_registration === 1,
    requiresAdminApproval: row.requires_admin_approval === 1,
    autoPublishOffers: row.auto_publish_offers === 1,
    defaultLandingRoute: row.default_landing_route,
    enabledModules: parseJsonArray(row.enabled_modules, 'INVALID_MODULES'),
    customFields: parseFieldsSchema(row.custom_fields_schema, { fieldName: 'customFields' }),
    themeAccent: row.theme_accent,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function listCategories(db, { includeInactive = false } = {}) {
  const rows = db.prepare(`SELECT * FROM entity_categories WHERE (? = 1 OR is_active = 1) ORDER BY code`)
    .all(includeInactive ? 1 : 0);
  return rows.map(categoryJson);
}

export function getCategory(db, code) {
  const row = db.prepare('SELECT * FROM entity_categories WHERE code = ?').get(code);
  return row ? categoryJson(row) : null;
}

// ---------- category management (administrator) ----------

const LANDING_ROUTE_PATTERN = /^\/[a-z0-9._/-]*\.html(#[a-z0-9._/-]*)?$/i;
const ACCENT_PATTERN = /^#[0-9a-f]{6}$/i;

function cleanString(value, name, min, max) {
  if (typeof value !== 'string') throw new EntityPlatformError('INVALID_CATEGORY', `${name} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new EntityPlatformError('INVALID_CATEGORY', `${name} must be between ${min} and ${max} characters.`);
  }
  return trimmed;
}

function cleanIcon(value) {
  const icon = cleanString(value ?? 'building', 'icon', 1, 32);
  if (!/^[a-z0-9-]+$/.test(icon)) throw new EntityPlatformError('INVALID_CATEGORY', 'icon may not contain invalid characters.');
  return icon;
}

function cleanModules(value) {
  if (!Array.isArray(value)) throw new EntityPlatformError('INVALID_CATEGORY', 'enabledModules must be an array.');
  const allowed = new Set(['storefront', 'profile', 'stats', 'offers', 'partner_inbound', 'partner_purchasing']);
  const modules = [];
  for (const entry of value) {
    const moduleName = typeof entry === 'string' ? entry.trim() : '';
    if (!allowed.has(moduleName)) throw new EntityPlatformError('INVALID_CATEGORY', `unsupported module "${moduleName}".`);
    if (!modules.includes(moduleName)) modules.push(moduleName);
  }
  return modules;
}

function cleanLandingRoute(value) {
  const route = cleanString(value, 'defaultLandingRoute', 1, 120);
  if (!LANDING_ROUTE_PATTERN.test(route)) {
    throw new EntityPlatformError('INVALID_CATEGORY', 'defaultLandingRoute must be a local .html route.');
  }
  return route;
}

function cleanAccent(value) {
  const accent = cleanString(value ?? '#00594c', 'themeAccent', 1, 7);
  if (!ACCENT_PATTERN.test(accent)) throw new EntityPlatformError('INVALID_CATEGORY', 'themeAccent must be a hex color like #00594c.');
  return accent;
}

export function createCategory(db, {
  actorUserId, code, nameAr, description = '', icon = 'building',
  allowSelfRegistration = false, requiresAdminApproval = false, autoPublishOffers = false,
  defaultLandingRoute = '/entity-portal.html', enabledModules = [], customFieldsSchema = [],
  themeAccent = '#00594c', requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!actorUserId) throw new EntityPlatformError('INVALID_CATEGORY', 'actorUserId is required.');
  const cleanCode = cleanString(code, 'code', 2, 32);
  if (!/^[a-z0-9_-]+$/.test(cleanCode)) throw new EntityPlatformError('INVALID_CATEGORY', 'code must use lowercase letters, digits and _ or -.');
  if (cleanCode === 'customer') throw new EntityPlatformError('INVALID_CATEGORY', 'the customer category is managed by the platform; choose another code.');
  const name = cleanString(nameAr, 'nameAr', 2, 80);
  if (typeof description !== 'string') throw new EntityPlatformError('INVALID_CATEGORY', 'description must be a string.');
  const descriptionText = description.trim().slice(0, 500);
  const landingRoute = cleanLandingRoute(defaultLandingRoute);
  const modules = cleanModules(enabledModules);
  const fields = parseFieldsSchema(JSON.stringify(customFieldsSchema ?? []), { fieldName: 'customFieldsSchema' });
  const accent = cleanAccent(themeAccent);
  const cleanIconValue = cleanIcon(icon);
  const nowIso_ = nowIso(now);

  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'categories.manage' });
    if (db.prepare('SELECT 1 FROM entity_categories WHERE code = ?').get(cleanCode)) {
      throw new EntityPlatformError('CATEGORY_EXISTS', 'this category code already exists.');
    }
    db.prepare(`INSERT INTO entity_categories(code, name_ar, description, icon, is_active, allow_self_registration, requires_admin_approval, auto_publish_offers, default_landing_route, enabled_modules, custom_fields_schema, theme_accent, created_at, updated_at)
      VALUES(?,?,?,?,1,?,?,?,?,?,?,?,?,?)`)
      .run(cleanCode, name, descriptionText, cleanIconValue,
        allowSelfRegistration ? 1 : 0, requiresAdminApproval ? 1 : 0, autoPublishOffers ? 1 : 0,
        landingRoute, JSON.stringify(modules), JSON.stringify(fields), accent, nowIso_, nowIso_);
    appendAuditEvent(db, {
      actorUserId, action: 'entity.category.created', entityType: 'entity_category', entityId: cleanCode,
      after: { code: cleanCode, nameAr: name, allowSelfRegistration: Boolean(allowSelfRegistration), requiresAdminApproval: Boolean(requiresAdminApproval), autoPublishOffers: Boolean(autoPublishOffers) },
      requestId, occurredAt: nowIso_
    });
    return getCategory(db, cleanCode);
  });
}

export function updateCategory(db, {
  actorUserId, code, patch, requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!actorUserId || !code || !patch || typeof patch !== 'object') throw new EntityPlatformError('INVALID_CATEGORY', 'actorUserId, code and patch are required.');
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'categories.manage' });
    const existing = getCategory(db, code);
    if (!existing) throw new EntityPlatformError('CATEGORY_NOT_FOUND', 'the category does not exist.');
    const nowIso_ = nowIso(now);

    const name = patch.nameAr === undefined ? existing.nameAr : cleanString(patch.nameAr, 'nameAr', 2, 80);
    const description = patch.description === undefined ? existing.description
      : (typeof patch.description !== 'string' ? (() => { throw new EntityPlatformError('INVALID_CATEGORY', 'description must be a string.'); })() : patch.description.trim().slice(0, 500));
    const icon = patch.icon === undefined ? existing.icon : cleanIcon(patch.icon);
    const landingRoute = patch.defaultLandingRoute === undefined ? existing.defaultLandingRoute : cleanLandingRoute(patch.defaultLandingRoute);
    const modules = patch.enabledModules === undefined ? existing.enabledModules : cleanModules(patch.enabledModules);
    const fields = patch.customFieldsSchema === undefined ? existing.customFields
      : parseFieldsSchema(JSON.stringify(patch.customFieldsSchema), { fieldName: 'customFieldsSchema' });
    const accent = patch.themeAccent === undefined ? existing.themeAccent : cleanAccent(patch.themeAccent);
    const isActive = patch.isActive === undefined ? existing.isActive : Boolean(patch.isActive);
    const allowSelfRegistration = patch.allowSelfRegistration === undefined ? existing.allowSelfRegistration : Boolean(patch.allowSelfRegistration);
    const requiresAdminApproval = patch.requiresAdminApproval === undefined ? existing.requiresAdminApproval : Boolean(patch.requiresAdminApproval);
    const autoPublishOffers = patch.autoPublishOffers === undefined ? existing.autoPublishOffers : Boolean(patch.autoPublishOffers);

    if (code === 'customer') {
      // The customer category is a fixed platform mode: admins may toggle its
      // self-registration and approval behaviour, never its shape.
      if (patch.enabledModules !== undefined || patch.defaultLandingRoute !== undefined || patch.customFieldsSchema !== undefined) {
        throw new EntityPlatformError('INVALID_CATEGORY', 'the customer category structure cannot be changed.');
      }
    }

    db.prepare(`UPDATE entity_categories SET name_ar=?, description=?, icon=?, is_active=?, allow_self_registration=?, requires_admin_approval=?, auto_publish_offers=?, default_landing_route=?, enabled_modules=?, custom_fields_schema=?, theme_accent=?, updated_at=? WHERE code=?`)
      .run(name, description, icon, isActive ? 1 : 0, allowSelfRegistration ? 1 : 0,
        requiresAdminApproval ? 1 : 0, autoPublishOffers ? 1 : 0,
        landingRoute, JSON.stringify(modules), JSON.stringify(fields), accent, nowIso_, code);
    appendAuditEvent(db, {
      actorUserId, action: 'entity.category.updated', entityType: 'entity_category', entityId: code,
      before: { isActive: existing.isActive, allowSelfRegistration: existing.allowSelfRegistration, requiresAdminApproval: existing.requiresAdminApproval, autoPublishOffers: existing.autoPublishOffers },
      after: { nameAr: name, isActive, allowSelfRegistration, requiresAdminApproval, autoPublishOffers },
      requestId, occurredAt: nowIso_
    });
    return getCategory(db, code);
  });
}

// ---------- entity registration ----------

function validatedContact(value, name, allowedLength) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > allowedLength) {
    throw new EntityPlatformError('INVALID_REGISTRATION', `${name} is invalid.`);
  }
  return value.trim();
}

function cleanFields(schema, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new EntityPlatformError('INVALID_REGISTRATION', 'fields is required and must be an object.');
  }
  const out = {};
  for (const field of schema) {
    const value = raw[field.key];
    const missing = value === undefined || value === null || String(value).trim() === '';
    if (missing) {
      // A declared default fills the gap, including required fields the
      // administrator pre-filled, so the profile keeps one predictable shape.
      if (field.defaultValue) out[field.key] = field.defaultValue;
      else if (field.required) throw new EntityPlatformError('INVALID_REGISTRATION', `${field.label} مطلوب.`);
      continue;
    }
    const trimmed = String(value).trim();
    if (trimmed.length > field.maxLength) throw new EntityPlatformError('INVALID_REGISTRATION', `${field.label} قصير جداً.`);
    if (field.type === 'number' && !/^-?\d+$/.test(trimmed)) throw new EntityPlatformError('INVALID_REGISTRATION', `${field.label} يجب أن يكون رقماً.`);
    if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) throw new EntityPlatformError('INVALID_REGISTRATION', `${field.label} يجب أن تكون بصيغة YYYY-MM-DD.`);
    if (field.type === 'boolean' && !['true', 'false'].includes(trimmed)) throw new EntityPlatformError('INVALID_REGISTRATION', `${field.label} يجب أن يكون نعم أو لا.`);
    if (field.type === 'select' && !(field.options ?? []).includes(trimmed)) throw new EntityPlatformError('INVALID_REGISTRATION', `${field.label} خارج القائمة المعتمدة.`);
    out[field.key] = trimmed;
  }
  return out;
}

export async function registerEntity(db, {
  categoryCode, ownerName, phone, email = null, password, fields = {},
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!categoryCode || typeof categoryCode !== 'string') {
    throw new EntityPlatformError('INVALID_REGISTRATION', 'categoryCode is required.');
  }
  if (categoryCode === 'customer') {
    throw new EntityPlatformError('USE_CUSTOMER_FLOW', 'the customer registration flow is managed separately.');
  }
  const category = getCategory(db, categoryCode);
  if (!category) throw new EntityPlatformError('CATEGORY_NOT_FOUND', 'the category does not exist.');
  if (!category.isActive) throw new EntityPlatformError('CATEGORY_DISABLED', 'the category is currently disabled.');
  if (!category.allowSelfRegistration) throw new EntityPlatformError('REGISTRATION_DISABLED', 'self-registration is not allowed for this category.');

  const name = String(ownerName ?? '').trim();
  if (name.length < 2 || name.length > 120) throw new EntityPlatformError('INVALID_REGISTRATION', 'the owner name is invalid.');
  const normalizedPhone = normalizeYemeniPhone(phone);
  if (!normalizedPhone) throw new EntityPlatformError('INVALID_PHONE', 'a valid Yemeni phone number is required.');
  const normalizedEmail = email === null || email === '' ? null : validatedContact(String(email), 'email', 254).toLowerCase();
  if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new EntityPlatformError('INVALID_EMAIL', 'the email is invalid.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    throw new EntityPlatformError('INVALID_PASSWORD', 'the password is invalid.');
  }
  const schema = category.customFields;
  const cleanFields_ = cleanFields(schema, fields);

  const passwordHash = await hashCustomerPassword(password);
  const nowIso_ = nowIso(now);

  return transaction(db, () => {
    if (db.prepare('SELECT 1 FROM users WHERE phone=? OR (? IS NOT NULL AND email=?) LIMIT 1')
      .get(normalizedPhone, normalizedEmail, normalizedEmail)) {
      throw new EntityPlatformError('ACCOUNT_ALREADY_EXISTS', 'an account with this phone or email already exists.');
    }
    const approved = !category.requiresAdminApproval;
    const userId = randomUUID();
    const profileId = randomUUID();
    db.prepare('INSERT INTO users(id, display_name, phone, email, is_active, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(userId, name, normalizedPhone, normalizedEmail, approved ? 1 : 0, nowIso_, nowIso_);
    db.prepare("INSERT INTO credentials(user_id, password_hash, hash_algorithm, changed_at, must_change_password) VALUES(?,?,'scrypt',?,0)")
      .run(userId, passwordHash, nowIso_);
    const businessName = cleanFields_.businessName || name;
    db.prepare(`INSERT INTO entity_profiles(id, user_id, category_code, business_name, license_number, address_text, contact_phone, status, form_data, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(profileId, userId, category.code, businessName,
        cleanFields_.licenseNumber ?? null, cleanFields_.addressText ?? null,
        cleanFields_.contactPhone ?? null, approved ? 'approved' : 'pending',
        JSON.stringify(cleanFields_), nowIso_, nowIso_);
    appendAuditEvent(db, {
      actorUserId: userId, action: approved ? 'entity.registration.auto_approved' : 'entity.registration.requested',
      entityType: 'entity_profile', entityId: profileId,
      after: { userId, profileId, categoryCode: category.code, status: approved ? 'approved' : 'pending' },
      requestId, occurredAt: nowIso_
    });
    return {
      userId, profileId, categoryCode: category.code, status: approved ? 'approved' : 'pending',
      authenticated: approved, approvalRequired: !approved
    };
  });
}

// ---------- entity profile access (self-service) ----------

export function getEntityProfileForUser(db, userId) {
  const row = db.prepare(`SELECT p.*, c.name_ar, c.icon, c.theme_accent, c.enabled_modules, c.default_landing_route, c.auto_publish_offers, c.requires_admin_approval
    FROM entity_profiles p JOIN entity_categories c ON c.code = p.category_code WHERE p.user_id = ?`).get(userId);
  return row ? entityProfileJson(row) : null;
}

function entityProfileJson(row) {
  return {
    profileId: row.id,
    userId: row.user_id,
    categoryCode: row.category_code,
    categoryName: row.name_ar,
    icon: row.icon,
    status: row.status,
    businessName: row.business_name,
    licenseNumber: row.license_number,
    addressText: row.address_text,
    contactPhone: row.contact_phone,
    formData: parseJsonObject(row.form_data, 'INVALID_SCHEMA'),
    enabledModules: parseJsonArray(row.enabled_modules, 'INVALID_MODULES'),
    landingRoute: row.default_landing_route,
    themeAccent: row.theme_accent,
    autoPublishOffers: row.auto_publish_offers === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function updateEntityProfile(db, { userId, patch, requestId = randomUUID(), now = new Date().toISOString() }) {
  if (!userId || !patch || typeof patch !== 'object') throw new EntityPlatformError('INVALID_PROFILE_UPDATE', 'patch is required.');
  const existing = getEntityProfileForUser(db, userId);
  if (!existing) throw new EntityPlatformError('PROFILE_NOT_FOUND', 'the entity profile does not exist.');
  if (existing.status !== 'approved') throw new EntityPlatformError('PROFILE_NOT_APPROVED', 'the entity profile must be approved first.');
  const nowIso_ = nowIso(now);
  const category = getCategory(db, existing.categoryCode);
  const schema = category?.customFields ?? [];

  const raw = patch.fields !== undefined ? patch.fields : {};
  const merged = { ...existing.formData, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) };
  const validated = cleanFields(schema, merged);
  return transaction(db, () => {
    const updated = { ...existing.formData, ...validated };
    const businessName = validated.businessName ?? existing.businessName;
    if (!businessName) throw new EntityPlatformError('INVALID_PROFILE_UPDATE', 'businessName is required.');
    db.prepare(`UPDATE entity_profiles SET business_name=?, license_number=?, address_text=?, contact_phone=?, form_data=?, updated_at=? WHERE id=?`)
      .run(businessName,
        validated.licenseNumber ?? existing.licenseNumber,
        validated.addressText ?? existing.addressText,
        validated.contactPhone ?? existing.contactPhone,
        JSON.stringify(updated), nowIso_, existing.profileId);
    appendAuditEvent(db, {
      actorUserId: userId, action: 'entity.profile.updated', entityType: 'entity_profile',
      entityId: existing.profileId, before: { businessName: existing.businessName },
      after: { businessName, updatedKeys: Object.keys(validated) },
      requestId, occurredAt: nowIso_
    });
    return getEntityProfileForUser(db, userId);
  });
}

// ---------- entity profile governance (administrator) ----------

export function listEntityProfiles(db, { status = 'all', categoryCode = null, query = '', limit = 100, offset = 0 } = {}) {
  if (!['pending', 'approved', 'suspended', 'rejected', 'all'].includes(status)) {
    throw new EntityPlatformError('INVALID_QUERY', 'invalid status filter.');
  }
  const limitValue = Number(limit);
  const offsetValue = Number(offset);
  const search = typeof query === 'string' ? query.trim() : '';
  if (search.length > 120) throw new EntityPlatformError('INVALID_QUERY', 'invalid search query.');
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 200) throw new EntityPlatformError('INVALID_QUERY', 'invalid limit.');
  if (!Number.isInteger(offsetValue) || offsetValue < 0 || offsetValue > 10000) throw new EntityPlatformError('INVALID_QUERY', 'invalid offset.');
  const match = `%${search.toLocaleLowerCase()}%`;
  const rows = db.prepare(`SELECT p.*, u.display_name, u.phone, u.email, u.is_active AS user_active, c.name_ar AS category_name
    FROM entity_profiles p JOIN users u ON u.id = p.user_id
    JOIN entity_categories c ON c.code = p.category_code
    WHERE (? = 'all' OR p.status = ?) AND (? IS NULL OR p.category_code = ?)
      AND (? = '' OR lower(p.business_name || ' ' || coalesce(u.display_name,'') || ' ' || coalesce(u.phone,'')) LIKE ?)
    ORDER BY p.created_at DESC LIMIT ? OFFSET ?`)
    .all(status, status, categoryCode, categoryCode, search, match, limitValue, offsetValue);
  const filteredTotal = db.prepare(`SELECT count(*) AS n FROM entity_profiles p
    JOIN users u ON u.id = p.user_id
    WHERE (? = 'all' OR p.status = ?) AND (? IS NULL OR p.category_code = ?)
      AND (? = '' OR lower(p.business_name || ' ' || coalesce(u.display_name,'') || ' ' || coalesce(u.phone,'')) LIKE ?)`)
    .get(status, status, categoryCode, categoryCode, search, match).n;
  const counts = db.prepare(`SELECT status, count(*) AS n FROM entity_profiles GROUP BY status`).all();
  const byStatus = { pending: 0, approved: 0, suspended: 0, rejected: 0 };
  for (const row of counts) byStatus[row.status] = row.n;
  const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
  return {
    total, filteredTotal, byStatus,
    profiles: rows.map(row => ({
      profileId: row.id,
      userId: row.user_id,
      categoryCode: row.category_code,
      categoryName: row.category_name,
      businessName: row.business_name,
      licenseNumber: row.license_number,
      status: row.status,
      ownerName: row.display_name,
      phone: row.phone,
      email: row.email,
      isActive: row.user_active === 1,
      createdAt: row.created_at,
      reviewedAt: row.reviewed_at,
      offersCount: db.prepare('SELECT count(*) AS n FROM entity_offers WHERE entity_id = ?').get(row.id).n,
      publishedOffersCount: db.prepare(`SELECT count(*) AS n FROM entity_offers WHERE entity_id = ? AND status = 'published'`).get(row.id).n
    }))
  };
}

export function decideEntityProfile(db, {
  actorUserId, profileId, decision, note = '', requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!['approve', 'reject', 'suspend', 'reactivate'].includes(decision)) {
    throw new EntityPlatformError('INVALID_DECISION', 'decision must be approve, reject, suspend or reactivate.');
  }
  const reviewNote = typeof note === 'string' ? note.trim() : '';
  if (['approve', 'reject', 'suspend'].includes(decision) && reviewNote.length < 8) {
    throw new EntityPlatformError('REVIEW_NOTE_REQUIRED', 'a review note of at least 8 characters is required.');
  }
  const nowIso_ = nowIso(now);
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'entities.manage' });
    const row = db.prepare(`SELECT p.*, u.is_active AS user_active FROM entity_profiles p
      JOIN users u ON u.id = p.user_id WHERE p.id = ?`).get(profileId);
    if (!row) throw new EntityPlatformError('PROFILE_NOT_FOUND', 'the entity profile does not exist.');
    if (decision === 'approve' && row.status !== 'pending') {
      throw new EntityPlatformError('DECISION_CONFLICT', 'only pending profiles can be approved.');
    }
    if (decision === 'reject' && row.status !== 'pending') {
      throw new EntityPlatformError('DECISION_CONFLICT', 'only pending profiles can be rejected.');
    }
    if (decision === 'suspend' && row.status !== 'approved') {
      throw new EntityPlatformError('DECISION_CONFLICT', 'only approved profiles can be suspended.');
    }
    if (decision === 'reactivate' && row.status !== 'suspended') {
      throw new EntityPlatformError('DECISION_CONFLICT', 'only suspended profiles can be reactivated.');
    }

    const next = decision === 'approve' || decision === 'reactivate' ? 'approved'
      : decision === 'reject' ? 'rejected' : 'suspended';
    const turningOff = next === 'rejected' || next === 'suspended';
    const turningOn = next === 'approved';

    let revokedSessions = 0;
    if (turningOff) {
      revokedSessions = db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ? AND revoked_at IS NULL')
        .get(row.user_id).n;
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .run(nowIso_, row.user_id);
      db.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?').run(nowIso_, row.user_id);
    } else if (turningOn) {
      db.prepare('UPDATE users SET is_active = 1, updated_at = ? WHERE id = ?').run(nowIso_, row.user_id);
    }
    db.prepare(`UPDATE entity_profiles SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ? WHERE id = ?`)
      .run(next, actorUserId, nowIso_, reviewNote || null, nowIso_, profileId);
    // Any offers owned by the entity that are no longer visible must not leak.
    if (turningOff) {
      db.prepare(`UPDATE entity_offers SET status = 'paused', paused_from = 'published', updated_at = ?
        WHERE entity_id = ? AND status = 'published'`).run(nowIso_, profileId);
    }
    appendAuditEvent(db, {
      actorUserId, action: `entity.profile.${next}`, entityType: 'entity_profile', entityId: profileId,
      before: { status: row.status }, after: { status: next, userId: row.user_id, revokedSessions },
      reason: reviewNote || null, requestId, occurredAt: nowIso_
    });
    return { profileId, userId: row.user_id, status: next, revokedSessions, decidedBy: actorUserId };
  });
}

// ---------- audited counts for the admin dashboard ----------

export function entityGovernanceCounts(db) {
  const accounts = db.prepare(`SELECT p.category_code AS code, c.name_ar AS name_ar,
      count(*) AS total, sum(CASE WHEN p.status = 'approved' THEN 1 ELSE 0 END) AS approved
    FROM entity_profiles p JOIN entity_categories c ON c.code = p.category_code
    GROUP BY p.category_code ORDER BY code`).all();
  const pending = db.prepare(`SELECT count(*) AS n FROM entity_profiles WHERE status = 'pending'`).get().n;
  const offersPending = db.prepare(`SELECT count(*) AS n FROM entity_offers WHERE status = 'pending_review'`).get().n;
  const offersPublished = db.prepare(`SELECT count(*) AS n FROM entity_offers WHERE status = 'published'`).get().n;
  return { accounts, pending, offersPending, offersPublished };
}

export { CustomerRegistrationError };
