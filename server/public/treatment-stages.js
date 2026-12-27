/**
 * Five-step treatment-request review workflow.
 *
 * Pure mapping from the persisted request status (plus its event history)
 * to the stepper shown in the pharmacist review workspace:
 *   1. استلام الطلب (جديد)
 *   2. المراجعة والتسعير — live stock/alternative checks live in the board
 *   3. التواصل والتوضيح (اختياري) — the side conversation with the patient
 *   4. موافقة المريض — a quote is waiting (quoted) or already approved
 *   5. التجهيز والإغلاق — converted to a real order (converted_to_order)
 *
 * States: 'done' | 'current' | 'todo' | 'skipped'. Step 3 is optional, so
 * it is only ever 'current' while the request actually needs information.
 */

export const TREATMENT_REVIEW_STAGES = Object.freeze([
  Object.freeze({ key: 'received', label: 'استلام الطلب', hint: 'جديد' }),
  Object.freeze({ key: 'review_pricing', label: 'المراجعة والتسعير', hint: 'التوفر والبدائل' }),
  Object.freeze({ key: 'communication', label: 'التواصل والتوضيح', hint: 'اختياري', optional: true }),
  Object.freeze({ key: 'patient_approval', label: 'موافقة المريض', hint: 'اعتماد التسعيرة' }),
  Object.freeze({ key: 'fulfillment', label: 'التجهيز والإغلاق', hint: 'طلب شراء وفوترة' }),
]);

function historyTypes(request) {
  const history = Array.isArray(request?.history) ? request.history : [];
  return new Set(history.map((row) => row?.eventType).filter(Boolean));
}

export function treatmentReviewStages(request) {
  const status = String(request?.status || 'submitted');
  const events = historyTypes(request);
  const clarified = events.has('info_requested');
  const base = TREATMENT_REVIEW_STAGES.map((stage) => ({ ...stage, state: 'todo' }));

  const set = (index, state) => { if (base[index]) base[index].state = state; };

  if (status === 'rejected' || status === 'cancelled') {
    // A closed request keeps the steps it truly passed and skips the rest.
    if (events.has('review_started') || request?.reviewedBy) set(0, 'done');
    else set(0, 'current');
    if (clarified) set(2, 'done');
    if (events.has('quoted') || request?.quotedAt) {
      set(1, 'done');
      set(3, 'skipped');
    } else {
      set(1, 'skipped');
      set(3, 'skipped');
    }
    set(4, 'skipped');
    return base;
  }

  switch (status) {
    case 'submitted':
      set(0, 'current');
      break;
    case 'under_review':
      set(0, 'done');
      set(1, 'current');
      break;
    case 'needs_info':
      set(0, 'done');
      set(1, 'current');
      set(2, 'current');
      break;
    case 'quoted':
      set(0, 'done');
      set(1, 'done');
      if (clarified) set(2, 'done');
      set(3, 'current');
      break;
    case 'approved':
      set(0, 'done');
      set(1, 'done');
      if (clarified) set(2, 'done');
      set(3, 'done');
      set(4, 'current');
      break;
    case 'converted_to_order':
      base.forEach((stage) => { stage.state = 'done'; });
      break;
    default:
      set(0, 'current');
      break;
  }
  return base;
}

/** The step index (0-based) the reviewer is expected to act on next. */
export function currentTreatmentStageIndex(request) {
  const stages = treatmentReviewStages(request);
  const current = stages.findIndex((stage) => stage.state === 'current');
  if (current >= 0) return current;
  const skipped = stages.findIndex((stage) => stage.state === 'skipped');
  return skipped >= 0 ? skipped : stages.length - 1;
}
