import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { hasPermission } from '../services/authorization.js';

/**
 * The order plan is the single approved document that decides how an order
 * moves from submission to closing. It only chooses between fixed options; the
 * safety rules below are enforced in the order, prescription, inventory and
 * partner services and can never be switched off from here.
 *
 * Every activation appends an immutable row to `order_plan_versions` and writes
 * one `orders_plan.activated` audit event with the full diff. Orders freeze the
 * version number they were created under, so an open order keeps the plan that
 * actually decided it.
 */

export const ORDER_APPROVAL_POLICIES = Object.freeze(['manual_approval', 'auto_standard']);
export const PARTNER_RESPONSE_WINDOW_HOURS = Object.freeze([2, 4, 8]);
export const EXCHANGE_WINDOW_HOURS = Object.freeze([12, 24, 48]);
export const RESERVATION_TTL_HOURS = Object.freeze([1, 4, 12, 24]);

export const DEFAULT_ORDER_PLAN = Object.freeze({
  orderApprovalPolicy: 'manual_approval',
  partnerRoutingEnabled: true,
  partnerResponseWindowHours: 4,
  exchangeWindowHours: 24,
  reservationTtlHours: 24
});

export const ORDER_PLAN_FIELDS = Object.freeze([
  { key: 'orderApprovalPolicy', label: 'موافقة الإدارة على الطلبات العادية' },
  { key: 'partnerRoutingEnabled', label: 'توجيه الطلبات إلى الصيدلي الشريك' },
  { key: 'partnerResponseWindowHours', label: 'مهلة رد الشريك' },
  { key: 'exchangeWindowHours', label: 'مهلة التبادل بين صيدليتين شريكتين' },
  { key: 'reservationTtlHours', label: 'مدة حجز المخزون' }
]);

const FIELD_KEYS = new Set(ORDER_PLAN_FIELDS.map(field => field.key));

const APPROVAL_LABELS = Object.freeze({
  manual_approval: 'موافقة الإدارة على كل الطلبات',
  auto_standard: 'تلقائي للطلبات العادية'
});

export const ORDER_PLAN_OPTIONS = Object.freeze({
  orderApprovalPolicy: [
    {
      value: 'manual_approval',
      label: APPROVAL_LABELS.manual_approval,
      description: 'يتوقف كل طلب جديد حتى تقبله الإدارة أو ترفضه.'
    },
    {
      value: 'auto_standard',
      label: APPROVAL_LABELS.auto_standard,
      description: 'تمرّ الطلبات العادية مباشرة للتجهيز، وتبقى طلبات الوصفة بانتظار اعتماد الصيدلي.'
    }
  ],
  partnerResponseWindowHours: PARTNER_RESPONSE_WINDOW_HOURS,
  exchangeWindowHours: EXCHANGE_WINDOW_HOURS,
  reservationTtlHours: RESERVATION_TTL_HOURS
});

/** Safety rules that the plan screen shows as locked and the server always enforces. */
export const ORDER_PLAN_FIXED_RULES = Object.freeze([
  {
    key: 'prescription_approval',
    label: 'اعتماد الوصفة الطبية',
    detail: 'لا يُعتمد أي صنف يتطلب وصفة إلا بصيدلي يحمل دور pharmacist وصلاحية prescriptions.review.'
  },
  {
    key: 'prescription_required',
    label: 'لا قبول بدون وصفة معتمدة',
    detail: 'طلب يحتوي سطر وصفة لا يُقبل قبل وجود وصفة معتمدة لنفس الطلب والعميل.'
  },
  {
    key: 'partner_wholesale',
    label: 'طلبات الجملة من الشركاء',
    detail: 'تتطلب موافقة الإدارة دائمًا، ويفرض ذلك trigger في قاعدة البيانات لا يمكن تجاوزه.'
  },
  {
    key: 'fefo_reservation',
    label: 'حجز FEFO قبل القبول',
    detail: 'القبول يحجز دفعات فعلية بأقرب انتهاء صلاحية، ويتوقف عند نقص المخزون.'
  },
  {
    key: 'settled_sale',
    label: 'لا تسليم قبل بيع وفاتورة',
    detail: 'الاستلام أو إطلاق التوصيل يتطلب بيعًا مرحّلًا وفاتورة صادرة مسوّاة بالدفع أو الآجل.'
  },
  {
    key: 'window_caps',
    label: 'حدود المهل',
    detail: 'حجز المخزون لا يتجاوز 24 ساعة، ومهلة رد الشريك لا تتجاوز 8 ساعات، ومهلة التبادل لا تتجاوز 48 ساعة.'
  },
  {
    key: 'minimal_disclosure',
    label: 'أدنى قدر من البيانات للشريك',
    detail: 'لا تُشارك الأعراض أو الحساسية أو الصور، ولا يُوجّه طلب علاج دون موافقة صريحة من المريض.'
  },
  {
    key: 'immutable_records',
    label: 'ثبات السجلات',
    detail: 'هوية الطلب وسطوره ونسخ الخطة وسجل التدقيق غير قابلة للتعديل أو الحذف.'
  },
  {
    key: 'pinned_orders',
    label: 'الطلبات المفتوحة تبقى على خطتها',
    detail: 'نسخة الخطة تُثبَّت على الطلب عند الإنشاء، ولا تمنح الخطة صلاحيات أو أدوارًا لأي دور.'
  }
]);

export class OrderPlanError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OrderPlanError';
    this.code = code;
  }
}

function planError(code, message) {
  return new OrderPlanError(code, message);
}

/**
 * Strict validation for incoming plans: unknown keys, wrong types and values
 * outside the closed option lists are all rejected rather than clamped.
 */
export function validateOrderPlan(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('يجب إرسال خطة الطلبات ككائن واحد.');
  }
  for (const key of Object.keys(input)) {
    if (!FIELD_KEYS.has(key)) throw new TypeError(`حقل غير معروف في خطة الطلبات: ${key}.`);
  }
  const merged = { ...DEFAULT_ORDER_PLAN, ...input };
  if (!ORDER_APPROVAL_POLICIES.includes(merged.orderApprovalPolicy)) {
    throw planError('PLAN_INVALID',
      'سياسة الموافقة يجب أن تكون manual_approval أو auto_standard.');
  }
  if (typeof merged.partnerRoutingEnabled !== 'boolean') {
    throw planError('PLAN_INVALID', 'مفتاح توجيه الشركاء يجب أن يكون صحيحًا أو خاطئًا.');
  }
  for (const [key, allowed] of [
    ['partnerResponseWindowHours', PARTNER_RESPONSE_WINDOW_HOURS],
    ['exchangeWindowHours', EXCHANGE_WINDOW_HOURS],
    ['reservationTtlHours', RESERVATION_TTL_HOURS]
  ]) {
    const value = merged[key];
    if (!Number.isSafeInteger(value) || !allowed.includes(value)) {
      throw planError('PLAN_INVALID', `${key} يجب أن يكون أحد الخيارات: ${allowed.join(', ')}.`);
    }
  }
  return Object.freeze({
    orderApprovalPolicy: merged.orderApprovalPolicy,
    partnerRoutingEnabled: merged.partnerRoutingEnabled,
    partnerResponseWindowHours: merged.partnerResponseWindowHours,
    exchangeWindowHours: merged.exchangeWindowHours,
    reservationTtlHours: merged.reservationTtlHours
  });
}

/** Per-field fallback so one corrupted stored value never breaks order intake. */
function coerceStoredPlan(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_ORDER_PLAN };
  try {
    return validateOrderPlan(value);
  } catch {
    const safe = { ...DEFAULT_ORDER_PLAN };
    for (const key of FIELD_KEYS) {
      try {
        const single = validateOrderPlan({ ...DEFAULT_ORDER_PLAN, [key]: value[key] });
        safe[key] = single[key];
      } catch {
        // Keep the default for this field only.
      }
    }
    return Object.freeze(safe);
  }
}

function fieldValueLabel(key, value) {
  if (key === 'orderApprovalPolicy') return APPROVAL_LABELS[value] ?? String(value);
  if (key === 'partnerRoutingEnabled') return value ? 'مفعّل' : 'متوقف';
  return `${value} ساعة`;
}

export function diffOrderPlan(before, after) {
  const from = validateOrderPlan(before);
  const to = validateOrderPlan(after);
  const changes = [];
  for (const field of ORDER_PLAN_FIELDS) {
    if (from[field.key] === to[field.key]) continue;
    changes.push({
      key: field.key,
      label: field.label,
      before: from[field.key],
      beforeLabel: fieldValueLabel(field.key, from[field.key]),
      after: to[field.key],
      afterLabel: fieldValueLabel(field.key, to[field.key])
    });
  }
  return changes;
}

export function summarizePlanChanges(changes) {
  if (!Array.isArray(changes) || !changes.length) return 'لا تغييرات في قيم الخطة.';
  const text = changes.map(c => `${c.label}: ${c.afterLabel}`).join('؛ ');
  return text.length > 300 ? text.slice(0, 297) + '…' : text;
}

function hours(h) {
  return `${h} ساعة`;
}

function sharedFulfillmentSteps(plan, { delivery }) {
  const steps = [
    {
      title: 'تجهيز الطلب',
      status: 'accepted → preparing',
      role: 'الصيدلي أو مدير الفرع',
      permission: 'fulfillment.dispatch',
      decision: 'بدء التجهيز',
      constraint: null
    },
    {
      title: 'تأكيد الجاهزية',
      status: 'preparing → ready',
      role: 'الصيدلي أو مدير الفرع',
      permission: 'fulfillment.dispatch',
      decision: 'جاهز للتسليم',
      constraint: null
    },
    {
      title: 'البيع وإصدار الفاتورة',
      status: 'ready',
      role: 'الكاشير أو مدير الفرع',
      permission: 'sales.sale.post ثم finance.invoice.issue',
      decision: 'بيع مرحّل وفاتورة مسوّاة',
      constraint: 'إلزامي قبل التسليم، ولا يمنح حجز المخزون وحده حق التسليم.'
    }
  ];
  steps.push(
    delivery
      ? {
          title: 'إسناد مندوب وإطلاق التوصيل',
          status: 'ready → dispatched',
          role: 'الصيدلي أو مدير الفرع، ثم المندوب المسند',
          permission: 'fulfillment.dispatch ثم fulfillment.deliver.assigned',
          decision: 'تأكيد التسليم للعميل',
          constraint: 'يتطلب مندوبًا مسندًا وبيعًا مسوّاة.'
        }
      : {
          title: 'تأكيد استلام العميل من الفرع',
          status: 'ready → dispatched → delivered',
          role: 'الصيدلي أو مدير الفرع',
          permission: 'fulfillment.dispatch',
          decision: 'تأكيد الاستلام',
          constraint: 'يتطلب بيعًا مسوّاة بنفس الأمر.'
        }
  );
  return steps;
}

function customerOrderTrack(plan) {
  const approval = plan.orderApprovalPolicy === 'manual_approval';
  const steps = approval
    ? [
        {
          title: 'إرسال الطلب',
          status: 'submitted → under_review',
          role: 'العميل من المتجر أو الكاشير من الفرع',
          permission: 'customer.self.order أو orders.create',
          decision: 'إرسال',
          constraint: 'يتطلب استقبال الطلبات مفعّلًا، وعدم وجود صيانة، وسعرًا ساريًا لكل صنف.'
        },
        {
          title: 'موافقة الإدارة والقبول',
          status: 'under_review → accepted',
          role: 'مدير الفرع أو المالك',
          permission: 'orders.approve',
          decision: 'قبول أو رفض بسبب مكتوب',
          constraint: `القبول يحجز دفعات FEFO بمهلة ${hours(plan.reservationTtlHours)}، ويتوقف عند نقص المخزون.`
        }
      ]
    : [
        {
          title: 'إرسال الطلب وقبوله تلقائيًا',
          status: 'submitted → accepted',
          role: 'العميل أو الكاشير، والقبول يسجّله النظام',
          permission: 'customer.self.order أو orders.create',
          decision: 'قبول تلقائي حسب الخطة',
          constraint: `لا موافقة إدارية للطلبات العادية؛ الحجز يتم فورًا بمهلة ${hours(plan.reservationTtlHours)}.`
        }
      ];
  return {
    key: 'customer_order',
    title: 'طلب عميل بدون وصفة',
    audience: 'العميل، الكاشير، الصيدلي، المندوب',
    note: 'أي سطر يتطلب وصفة يخرج من هذا المسار إلى مسار الوصفة الطبية.',
    steps: [...steps, ...sharedFulfillmentSteps(plan, { delivery: true })]
  };
}

function prescriptionOrderTrack(plan) {
  const approval = plan.orderApprovalPolicy === 'manual_approval';
  return {
    key: 'prescription_order',
    title: 'طلب يتضمن وصفة طبية',
    audience: 'العميل، الصيدلي، مدير الفرع',
    note: 'اعتماد الوصفة قاعدة ثابتة؛ تُختصر خطوة موافقة الإدارة فقط عند اختيار القبول التلقائي.',
    steps: [
      {
        title: 'إرسال الطلب',
        status: 'submitted → under_review',
        role: 'العميل أو الكاشير',
        permission: 'customer.self.order أو orders.create',
        decision: 'إرسال',
        constraint: 'وجود سطر يتطلب وصفة يمنع القبول التلقائي دائمًا.'
      },
      {
        title: 'رفع صورة الوصفة',
        status: 'prescriptions.pending_review',
        role: 'العميل',
        permission: 'customer.self.read',
        decision: 'إرفاق صورة',
        constraint: 'JPEG أو PNG بحد 5MB في تخزين خاص خارج المجلد العام.'
      },
      {
        title: 'اعتماد الوصفة الطبية',
        status: 'pending_review → approved',
        role: 'الصيدلي (دور pharmacist)',
        permission: 'prescriptions.review',
        decision: 'اعتماد أو رفض بسبب',
        constraint: 'قاعدة أمان ثابتة لا يمكن تعطيلها من الخطة ولا يتجاوزها مدير الفرع.'
      },
      approval
        ? {
            title: 'موافقة الإدارة بعد اعتماد الوصفة',
            status: 'under_review → accepted',
            role: 'مدير الفرع أو المالك',
            permission: 'orders.approve',
            decision: 'قبول أو رفض بسبب مكتوب',
            constraint: `يشترط وصفة معتمدة لنفس الطلب، ثم حجز FEFO بمهلة ${hours(plan.reservationTtlHours)}.`
          }
        : {
            title: 'قبول الطلب بعد اعتماد الوصفة',
            status: 'under_review → accepted',
            role: 'الصيدلي أو مدير الفرع',
            permission: 'orders.review + prescriptions.review',
            decision: 'قبول',
            constraint: 'بدون موافقة إدارة إضافية، ويبقى شرط الوصفة المعتمدة قائمًا.'
          },
      ...sharedFulfillmentSteps(plan, { delivery: true })
    ]
  };
}

function partnerWholesaleTrack(plan) {
  return {
    key: 'partner_wholesale',
    title: 'طلب شراء بالجملة من صيدلي شريك',
    audience: 'الشريك، مدير الفرع، الصيدلي، الكاشير',
    note: 'يُنشأ كطلب فرع عادي بأسعار جملة مجمّدة، والاستلام من الفرع فقط.',
    steps: [
      {
        title: 'إرسال طلب الجملة',
        status: 'submitted → under_review',
        role: 'الصيدلي الشريك المعتمد',
        permission: 'جلسة شريك معتمد أو مفتاح API',
        decision: 'إرسال',
        constraint: 'أسعار جملة سارية لكل صنف، وعملة أساسية، واستلام من الفرع.'
      },
      {
        title: 'موافقة الإدارة',
        status: 'under_review → accepted',
        role: 'مدير الفرع أو المالك',
        permission: 'orders.approve',
        decision: 'قبول أو رفض بسبب مكتوب',
        constraint: `إلزامية دائمًا (قاعدة أمان)، ثم حجز FEFO بمهلة ${hours(plan.reservationTtlHours)}.`
      },
      ...sharedFulfillmentSteps(plan, { delivery: false })
    ]
  };
}

function partnerExchangeTrack(plan) {
  return {
    key: 'partner_exchange',
    title: 'شراء أو تبادل بين صيدليتين شريكتين',
    audience: 'الصيدلي الشريك المرسل والمستقبل',
    note: 'سجل اتفاق بين شريكين فقط: لا يمس مخزوننا ولا يُنشئ طلبًا أو فاتورة.',
    steps: [
      {
        title: 'إرسال طلب التبادل',
        status: 'pending',
        role: 'الصيدلي الشريك المرسل',
        permission: 'جلسة شريك معتمد',
        decision: 'إرسال',
        constraint: `يُقبل طلب واحد نشط، والمهلة ${hours(plan.exchangeWindowHours)} من لحظة الاستلام.`
      },
      {
        title: 'قرار الشريك المستقبل',
        status: 'pending → accepted أو rejected',
        role: 'الصيدلي الشريك المستقبل',
        permission: 'جلسة شريك معتمد أو مفتاح API بصلاحية inbound:decide',
        decision: 'قبول أو رفض بسبب',
        constraint: 'القرار نهائي، والرفض يتطلب سببًا من 8 إلى 500 حرفًا.'
      },
      {
        title: 'انتهاء المهلة',
        status: 'pending → expired',
        role: 'النظام',
        permission: '—',
        decision: 'إغلاق كسول عند فتح الصندوق',
        constraint: 'لا تنفيذ مخزني أو محاسبي بعد القبول في هذه الدفعة.'
      }
    ]
  };
}

function partnerRoutedTrack(plan) {
  return {
    key: 'partner_routed',
    title: 'طلب عميل أو طلب علاج موجّه إلى شريك',
    audience: 'مدير الفرع، الشريك، الطابور الداخلي',
    note: 'لا تُشارك الأعراض أو الصور أو الحساسية، وطلب العلاج يتطلب موافقة صريحة من المريض.',
    steps: [
      {
        title: 'تحويل الطلب إلى شريك',
        status: 'pending',
        role: 'مدير الفرع أو المالك',
        permission: 'partner_requests.route',
        decision: plan.partnerRoutingEnabled ? 'تحويل ببيانات أدنى' : 'غير متاح: التوجيه متوقف في الخطة',
        constraint: plan.partnerRoutingEnabled
          ? 'يتطلب شريكًا معتمدًا وبيانات دواء أو تسعير كافية فقط.'
          : 'الخطة الحالية توقف التوجيه، ويرفض الخادم أي محاولة تحويل.'
      },
      {
        title: 'رد الشريك',
        status: 'pending → accepted أو rejected',
        role: 'الصيدلي الشريك المعتمد',
        permission: 'جلسة شريك معتمد أو مفتاح API',
        decision: 'قبول أو رفض بسبب',
        constraint: `المهلة ${hours(plan.partnerResponseWindowHours)}، وبعدها يُغلق الطلب تلقائيًا.`
      },
      {
        title: 'العودة إلى الطابور الداخلي',
        status: 'under_review',
        role: 'الصيدلي أو مدير الفرع',
        permission: 'orders.review أو orders.approve',
        decision: 'استئناف المسار الداخلي',
        constraint: 'الرفض أو انتهاء المهلة يضيف شارة على الطلب، وتبقى موافقة الإدارة مطلوبة إن كانت الخطة تفرضها.'
      }
    ]
  };
}

/**
 * The one function the admin screen and the responsibility notebook share.
 * `baseline` is the currently active plan so the same call returns the diff the
 * activation will later audit.
 */
export function previewOrderPlan({ plan, baseline = DEFAULT_ORDER_PLAN } = {}) {
  const normalized = validateOrderPlan(plan);
  const changes = diffOrderPlan(validateOrderPlan(baseline), normalized);
  return {
    plan: normalized,
    tracks: [
      customerOrderTrack(normalized),
      prescriptionOrderTrack(normalized),
      partnerWholesaleTrack(normalized),
      partnerExchangeTrack(normalized),
      partnerRoutedTrack(normalized)
    ],
    fixedRules: ORDER_PLAN_FIXED_RULES.map(rule => ({ ...rule })),
    options: ORDER_PLAN_OPTIONS,
    changes
  };
}

export function reservationTtlMsFor(plan) {
  return validateOrderPlan(plan).reservationTtlHours * 60 * 60 * 1000;
}

export function partnerResponseWindowMsFor(plan) {
  return validateOrderPlan(plan).partnerResponseWindowHours * 60 * 60 * 1000;
}

export function exchangeWindowMsFor(plan) {
  return validateOrderPlan(plan).exchangeWindowHours * 60 * 60 * 1000;
}

function activePlanRow(db) {
  return db.prepare(`SELECT id,branch_id AS branchId,version_no AS versionNo,plan_json AS planJson,
      summary,approved_by AS approvedBy,approved_at AS approvedAt,created_at AS createdAt
    FROM order_plan_versions
    WHERE branch_id IS NULL
    ORDER BY version_no DESC LIMIT 1`).get() ?? null;
}

/** The plan every new order is created under, with a safe built-in fallback. */
export function readActiveOrderPlan(db) {
  let row = null;
  try {
    row = activePlanRow(db);
  } catch {
    row = null;
  }
  if (!row) return { version: 0, plan: { ...DEFAULT_ORDER_PLAN }, summary: null, approvedAt: null, approvedBy: null };
  let parsed = null;
  try {
    parsed = JSON.parse(row.planJson);
  } catch {
    parsed = null;
  }
  return {
    version: row.versionNo,
    plan: coerceStoredPlan(parsed),
    summary: row.summary,
    approvedAt: row.approvedAt,
    approvedBy: row.approvedBy
  };
}

export function readOrderPlanState(db, { actorUserId, historyLimit = 5 } = {}) {
  const active = readActiveOrderPlan(db);
  const rows = db.prepare(`SELECT v.version_no AS version,v.summary,v.approved_at AS approvedAt,
      v.approved_by AS approvedBy,u.display_name AS approvedByName
    FROM order_plan_versions v LEFT JOIN users u ON u.id=v.approved_by
    WHERE v.branch_id IS NULL
    ORDER BY v.version_no DESC LIMIT ?`).all(historyLimit);
  const preview = previewOrderPlan({ plan: active.plan, baseline: active.plan });
  return {
    plan: active.plan,
    version: active.version,
    approvedAt: active.approvedAt,
    approvedBy: active.approvedBy,
    canApprove: Boolean(actorUserId) && hasPermission(db, {
      userId: actorUserId, permissionCode: 'orders_plan.manage'
    }),
    history: rows.map(row => ({
      version: row.version,
      summary: row.summary,
      approvedAt: row.approvedAt,
      approvedBy: row.approvedBy,
      approvedByName: row.approvedByName ?? 'الخطة الأساسية'
    })),
    tracks: preview.tracks,
    fixedRules: preview.fixedRules,
    options: preview.options,
    changes: []
  };
}

/**
 * Appends the next plan version. Requires the explicit owner confirmation and
 * the version the client last saw, so two concurrent approvals cannot race.
 */
export function activateOrderPlan(db, {
  actorUserId, plan, expectedVersion, confirm, requestId = randomUUID(),
  now = new Date().toISOString()
}) {
  if (!actorUserId) throw new TypeError('actorUserId is required.');
  if (confirm !== true) {
    throw planError('PLAN_CONFIRM_REQUIRED', 'اعتماد الخطة يتطلب تأكيدًا صريحًا من المالك.');
  }
  const expected = Number(expectedVersion);
  if (!Number.isSafeInteger(expected) || expected < 0) {
    throw planError('PLAN_INVALID', 'رقم النسخة المتوقعة غير صالح.');
  }
  const normalized = validateOrderPlan(plan);
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = readActiveOrderPlan(db);
    if (current.version !== expected) {
      throw planError('PLAN_CHANGED', 'تم اعتماد نسخة أحدث من الخطة. أعد تحميل الشاشة وراجع الفروق.');
    }
    const changes = diffOrderPlan(current.plan, normalized);
    if (!changes.length) {
      throw planError('PLAN_UNCHANGED', 'لا توجد تغييرات لاعتمادها.');
    }
    const version = current.version + 1;
    const summary = summarizePlanChanges(changes);
    const id = randomUUID();
    db.prepare(`INSERT INTO order_plan_versions
      (id,branch_id,version_no,plan_json,summary,approved_by,approved_at,diff_json,created_at)
      VALUES(?,NULL,?,?,?,?,?,?,?)`)
      .run(id, version, JSON.stringify(normalized), summary, actorUserId, now,
        JSON.stringify(changes), now);
    appendAuditEvent(db, {
      actorUserId, action: 'orders_plan.activated', entityType: 'order_plan',
      entityId: 'platform',
      before: { version: current.version, plan: current.plan },
      after: {
        version, plan: normalized, changes, summary,
        fingerprint: createHash('sha256').update(JSON.stringify(normalized)).digest('hex')
      },
      reason: summary, requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { id, version, plan: normalized, changes, summary, approvedAt: now, approvedBy: actorUserId };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
