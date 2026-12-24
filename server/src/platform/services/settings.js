import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.js';
import { readActiveOrderPlan } from '../orders/plan.js';

/**
 * Central store and platform settings stored as one validated JSON document
 * in app_settings. Every consumer (dashboard alerts, storefront quote, order
 * intake) reads through this module so the console and the behaviour stay in sync.
 */
export const STORE_SETTINGS_KEY = 'store.settings';

export const ORDER_APPROVAL_POLICIES = Object.freeze(['manual_approval', 'auto_standard']);

export const DEFAULT_STORE_SETTINGS = Object.freeze({
  pharmacyName: '',
  contactPhone: '',
  addressText: '',
  workingHours: '',
  currencyCode: 'YER',
  taxRateBp: 0,
  deliveryFeeMinor: 0,
  minimumOrderMinor: 0,
  ordersEnabled: true,
  orderApprovalPolicy: 'manual_approval',
  maintenanceMode: false,
  announcement: '',
  expiryAlertDays: 90,
  lowStockThreshold: 10
});

const TEXT_RULES = Object.freeze({
  pharmacyName: 120, contactPhone: 32, addressText: 240, workingHours: 120, announcement: 300
});

function intRule(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function textRule(value, name, max, fallback = '') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.trim().length > max) {
    throw new TypeError(`${name} must be a string of at most ${max} characters.`);
  }
  return value.trim();
}

function boolRule(value, name, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean.`);
  return value;
}

export class SettingsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
  }
}

/** Validates and normalizes a partial settings patch against the stored document. */
export function normalizeStoreSettings(patch, current = DEFAULT_STORE_SETTINGS) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new TypeError('A settings object is required.');
  }
  const known = new Set([...Object.keys(DEFAULT_STORE_SETTINGS), 'currencyCode']);
  for (const key of Object.keys(patch)) {
    if (!known.has(key)) throw new TypeError(`Unknown settings field: ${key}.`);
  }
  const next = { ...current };
  for (const [key, ruleMax] of Object.entries(TEXT_RULES)) {
    if (key in patch) next[key] = textRule(patch[key], key, ruleMax, current[key]);
  }
  if ('currencyCode' in patch) {
    if (typeof patch.currencyCode !== 'string' || patch.currencyCode.length > 8) {
      throw new TypeError('currencyCode is invalid.');
    }
    next.currencyCode = patch.currencyCode;
  }
  if ('taxRateBp' in patch) next.taxRateBp = intRule(patch.taxRateBp, 'taxRateBp', 0, 10_000);
  if ('deliveryFeeMinor' in patch) next.deliveryFeeMinor = intRule(patch.deliveryFeeMinor, 'deliveryFeeMinor', 0, 10_000_000_000);
  if ('minimumOrderMinor' in patch) next.minimumOrderMinor = intRule(patch.minimumOrderMinor, 'minimumOrderMinor', 0, 10_000_000_000);
  if ('expiryAlertDays' in patch) next.expiryAlertDays = intRule(patch.expiryAlertDays, 'expiryAlertDays', 1, 365);
  if ('lowStockThreshold' in patch) next.lowStockThreshold = intRule(patch.lowStockThreshold, 'lowStockThreshold', 0, 1_000_000);
  if ('ordersEnabled' in patch) next.ordersEnabled = boolRule(patch.ordersEnabled, 'ordersEnabled', current.ordersEnabled);
  if ('orderApprovalPolicy' in patch) {
    if (!ORDER_APPROVAL_POLICIES.includes(patch.orderApprovalPolicy)) {
      throw new TypeError(`orderApprovalPolicy must be one of: ${ORDER_APPROVAL_POLICIES.join(', ')}.`);
    }
    next.orderApprovalPolicy = patch.orderApprovalPolicy;
  }
  if ('maintenanceMode' in patch) next.maintenanceMode = boolRule(patch.maintenanceMode, 'maintenanceMode', current.maintenanceMode);
  return next;
}

/**
 * The approval policy is owned by the order plan (migration 0037). The stored
 * document keeps the field only for older readers; every read is overridden by
 * the active plan so the two answers can never disagree.
 */
function planApprovalPolicy(db) {
  try {
    return readActiveOrderPlan(db).plan.orderApprovalPolicy;
  } catch {
    return DEFAULT_STORE_SETTINGS.orderApprovalPolicy;
  }
}

export function readStoreSettings(db) {
  const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(STORE_SETTINGS_KEY);
  let stored = {};
  if (row) {
    try { stored = JSON.parse(row.value_json) ?? {}; } catch { stored = {}; }
  }
  const merged = { ...DEFAULT_STORE_SETTINGS };
  for (const key of Object.keys(DEFAULT_STORE_SETTINGS)) {
    if (key in stored) merged[key] = stored[key];
  }
  // Never trust persisted values blindly: re-run them through the same validator.
  let settings;
  try {
    settings = normalizeStoreSettings(merged, DEFAULT_STORE_SETTINGS);
  } catch {
    settings = { ...DEFAULT_STORE_SETTINGS };
  }
  return { ...settings, orderApprovalPolicy: planApprovalPolicy(db) };
}

/** Public storefront subset — no staff-only fields are exposed. */
export function readPublicStoreSettings(db) {
  const settings = readStoreSettings(db);
  return {
    pharmacyName: settings.pharmacyName,
    contactPhone: settings.contactPhone,
    workingHours: settings.workingHours,
    currencyCode: settings.currencyCode,
    taxRateBp: settings.taxRateBp,
    deliveryFeeMinor: settings.deliveryFeeMinor,
    minimumOrderMinor: settings.minimumOrderMinor,
    ordersEnabled: settings.ordersEnabled,
    orderApprovalPolicy: settings.orderApprovalPolicy,
    maintenanceMode: settings.maintenanceMode,
    announcement: settings.announcement
  };
}

export function updateStoreSettings(db, {
  actorUserId, patch, expectedSettings, requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!actorUserId || typeof requestId !== 'string' || !requestId.trim()) {
    throw new TypeError('actorUserId and requestId are required.');
  }
  const before = readStoreSettings(db);
  // Validate the full incoming patch first (unknown fields still fail), then
  // drop the policy: only the approved order plan may change it.
  normalizeStoreSettings(patch, before);
  const { orderApprovalPolicy: _planOwnedPolicy, ...writablePatch } = patch;
  db.exec('BEGIN IMMEDIATE');
  try {
    const currentRow = db.prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get(STORE_SETTINGS_KEY);
    // Re-read under the write lock so two concurrent updates cannot lose fields.
    const stored = currentRow ? (() => {
      try { return normalizeStoreSettings(JSON.parse(currentRow.value_json) ?? {}, before); }
      catch { return before; }
    })() : before;
    // The policy always reflects the approved plan, here and on every read, so
    // a stale copy in the stored document can never win or cause a false
    // SETTINGS_CHANGED on an unrelated save.
    const locked = { ...stored, orderApprovalPolicy: planApprovalPolicy(db) };
    if (expectedSettings !== undefined && !isDeepStrictEqual(expectedSettings, locked)) {
      throw new SettingsError('SETTINGS_CHANGED', 'تغيّرت الإعدادات. حدّث الصفحة وراجع القيم الجديدة.');
    }
    const final = normalizeStoreSettings(writablePatch, locked);
    final.orderApprovalPolicy = locked.orderApprovalPolicy;
    if (final.currencyCode !== locked.currencyCode) {
      const currency = db.prepare('SELECT code FROM currencies WHERE code = ? AND is_active = 1')
        .get(final.currencyCode);
      if (!currency) throw new SettingsError('CURRENCY_UNAVAILABLE', 'العملة المحددة غير مفعّلة.');
    }
    db.prepare(`INSERT INTO app_settings(key, value_json, updated_at, updated_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,
        updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
      .run(STORE_SETTINGS_KEY, JSON.stringify(final), now, actorUserId);
    appendAuditEvent(db, {
      actorUserId, action: 'settings.updated', entityType: 'app_settings',
      entityId: STORE_SETTINGS_KEY, before: locked, after: final, requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return final;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
