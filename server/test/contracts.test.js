/**
 * Runtime tests for the pure contract layer (no dependencies): branded
 * identifier guards and the treatment-request vocabularies. The type-level
 * guarantees — brand distinctions and the discriminated stage union — are
 * pinned by `server/contracts/examples.typecheck.ts`, which `npm run
 * typecheck` compiles on every run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  asBatchId,
  asBranchId,
  asCustomerId,
  asNormalizedYemenPhone,
  asOrderId,
  asProductId,
  isBatchId,
  isBranchId,
  isCustomerId,
  isNormalizedYemenPhone,
  isOrderId,
  isProductId,
} from '../contracts/identifiers.ts';
import { normalizeYemeniPhone } from '../public/customer-phone.js';
import {
  assertNever,
  CLOSED_TREATMENT_REQUEST_STATUSES,
  TREATMENT_AGE_GROUPS,
  TREATMENT_REQUEST_STATUSES,
  TREATMENT_REQUEST_TYPES,
} from '../contracts/treatment-requests.ts';
import { ORDER_STATUSES, ORDER_DELIVERY_METHODS, ORDER_HOLD_STATUSES } from '../contracts/orders.ts';
import {
  BATCH_STATUSES,
  STORAGE_LOCATION_TYPES,
  STOCK_MOVEMENT_TYPES,
} from '../contracts/inventory.ts';
import { ACTIVE_ROLES, SELF_REGISTRATION_MODES } from '../contracts/auth.ts';

const UUID = '550e8400-e29b-41d4-a716-446655440000';
const UUID2 = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

test('branded identifier guards accept short tokens and reject garbage', () => {
  for (const is of [isBranchId, isBatchId, isProductId, isOrderId, isCustomerId]) {
    assert.equal(is(UUID), true);
    assert.equal(is('b1'), true);
    assert.equal(is('order-2026.1'), true);
    assert.equal(is(''), false);
    assert.equal(is('bad id!'), false);
    assert.equal(is('x'.repeat(65)), false);
  }
  assert.equal(asBranchId('branch-01'), 'branch-01');
  assert.equal(asBatchId(UUID2), UUID2);
  assert.equal(asProductId('with space'), null);
  assert.equal(asOrderId(''), null);
  assert.equal(asCustomerId(null), null);
});

test('brand constructors return distinct brand types at compile time', () => {
  // Compiled only: identifiers.ts + examples.typecheck.ts pin that BranchId is
  // not assignable to OrderId, and that raw strings need asBrand/isBrand.
  const branch = asBranchId('b1');
  assert.equal(typeof branch, 'string');
  assert.equal(asBatchId('batch-1'), 'batch-1');
});

test('normalized Yemen phone guard matches the runtime normalizer', () => {
  assert.equal(isNormalizedYemenPhone('+967771234567'), true);
  assert.equal(isNormalizedYemenPhone('+967731234567'), true);
  assert.equal(isNormalizedYemenPhone('771234567'), false);
  assert.equal(isNormalizedYemenPhone('+96777123456'), false);
  assert.equal(asNormalizedYemenPhone('+967771234567'), '+967771234567');
  assert.equal(asNormalizedYemenPhone('771234567'), null);
  // Every accepted input normalizes into the branded form.
  for (const input of ['771234567', '00967771234567', '0771234567', '٧٧١٢٣٤٥٦٧']) {
    const normalized = normalizeYemeniPhone(input);
    assert.equal(isNormalizedYemenPhone(normalized), true);
    assert.equal(normalized, '+967771234567');
  }
  assert.equal(normalizeYemeniPhone('123'), null);
  assert.equal(normalizeYemeniPhone(''), null);
});

test('treatment vocabularies cover exactly the shipped states', () => {
  assert.deepEqual([...TREATMENT_REQUEST_STATUSES], [
    'submitted',
    'under_review',
    'needs_info',
    'quoted',
    'approved',
    'converted_to_order',
    'rejected',
    'cancelled',
  ]);
  assert.deepEqual([...CLOSED_TREATMENT_REQUEST_STATUSES], ['rejected', 'cancelled']);
  for (const closed of CLOSED_TREATMENT_REQUEST_STATUSES) {
    assert.ok(TREATMENT_REQUEST_STATUSES.includes(closed));
  }
  assert.deepEqual([...TREATMENT_AGE_GROUPS], ['child', 'teen', 'adult', 'elderly']);
  assert.deepEqual([...TREATMENT_REQUEST_TYPES], [
    'medicine_name',
    'symptom_consultation',
    'prescription_image',
  ]);
});

test('order, inventory and auth vocabularies stay complete', () => {
  assert.equal(ORDER_STATUSES.length, 11);
  assert.deepEqual([...ORDER_DELIVERY_METHODS], ['delivery', 'pickup']);
  assert.deepEqual([...ORDER_HOLD_STATUSES], ['active', 'consumed', 'expired', 'released']);
  assert.deepEqual([...BATCH_STATUSES], ['active', 'blocked', 'quarantine', 'expired']);
  assert.deepEqual([...STORAGE_LOCATION_TYPES], ['saleable', 'quarantine']);
  assert.equal(STOCK_MOVEMENT_TYPES.length, 8);
  assert.equal(ACTIVE_ROLES.length, 9);
  assert.deepEqual([...SELF_REGISTRATION_MODES], ['auto_approve', 'manual_approval', 'disabled']);
});

test('assertNever throws when a discriminant escapes the union', () => {
  assert.throws(() => assertNever('archived'), /Unexpected treatment request stage/);
  assert.throws(() => assertNever(42), /Unexpected treatment request stage/);
});
