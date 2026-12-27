import test from 'node:test';
import assert from 'node:assert/strict';
import { TREATMENT_REVIEW_STAGES, treatmentReviewStages, currentTreatmentStageIndex } from '../public/treatment-stages.js';

const states = (request) => treatmentReviewStages(request).map((stage) => stage.state);
const keys = TREATMENT_REVIEW_STAGES.map((stage) => stage.key);

test('the stepper exposes exactly the five review steps in order', () => {
  assert.deepEqual(keys, ['received', 'review_pricing', 'communication', 'patient_approval', 'fulfillment']);
  assert.equal(TREATMENT_REVIEW_STAGES[2].optional, true, 'communication stays optional');
});

test('stages track the request lifecycle from submission to completion', () => {
  assert.deepEqual(states({ status: 'submitted' }), ['current', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(states({ status: 'under_review' }), ['done', 'current', 'todo', 'todo', 'todo']);
  assert.deepEqual(states({ status: 'needs_info' }), ['done', 'current', 'current', 'todo', 'todo']);
  assert.deepEqual(states({ status: 'quoted' }), ['done', 'done', 'todo', 'current', 'todo']);
  assert.deepEqual(states({ status: 'approved' }), ['done', 'done', 'todo', 'done', 'current']);
  assert.deepEqual(states({ status: 'converted_to_order' }), ['done', 'done', 'done', 'done', 'done']);
});

test('a past clarification marks the optional communication step done', () => {
  const history = [{ eventType: 'info_requested' }];
  assert.deepEqual(states({ status: 'quoted', history }), ['done', 'done', 'done', 'current', 'todo']);
  assert.deepEqual(states({ status: 'approved', history }), ['done', 'done', 'done', 'done', 'current']);
});

test('closed requests keep passed steps and skip the rest', () => {
  assert.deepEqual(
    states({ status: 'rejected', reviewedBy: 'pharmacist-1', history: [{ eventType: 'review_started' }] }),
    ['done', 'skipped', 'todo', 'skipped', 'skipped'],
  );
  assert.deepEqual(
    states({ status: 'cancelled', quotedAt: '2026-06-01T00:00:00Z', history: [{ eventType: 'info_requested' }] }),
    ['current', 'done', 'done', 'skipped', 'skipped'],
  );
});

test('current index points at the actionable step', () => {
  assert.equal(currentTreatmentStageIndex({ status: 'submitted' }), 0);
  assert.equal(currentTreatmentStageIndex({ status: 'under_review' }), 1);
  assert.equal(currentTreatmentStageIndex({ status: 'needs_info' }), 1);
  assert.equal(currentTreatmentStageIndex({ status: 'quoted' }), 3);
  assert.equal(currentTreatmentStageIndex({ status: 'approved' }), 4);
  assert.equal(currentTreatmentStageIndex({ status: 'converted_to_order' }), 4);
});
