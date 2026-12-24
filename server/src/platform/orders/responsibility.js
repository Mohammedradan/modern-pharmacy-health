export const ROLE_LABELS = {
  owner: 'المالك',
  branch_manager: 'مدير الفرع',
  pharmacist: 'صيدلي',
  cashier: 'كاشير',
  inventory_officer: 'مسؤول المخزون',
  accountant: 'محاسب',
  courier: 'مندوب توصيل',
  support_agent: 'موظف دعم',
  customer: 'عميل',
};

const ROLE_PRIORITY = {
  branch_manager: 10,
  pharmacist: 20,
  cashier: 30,
  inventory_officer: 40,
  accountant: 50,
  courier: 60,
  support_agent: 70,
  owner: 90,
  customer: 100,
};

export function roleLabelFor(roleCode, roleName = null) {
  if (roleCode && Object.hasOwn(ROLE_LABELS, roleCode)) return ROLE_LABELS[roleCode];
  if (typeof roleName === 'string' && roleName.trim()) return roleName.trim();
  return 'موظف';
}

function rolePriority(roleCode) {
  return Object.hasOwn(ROLE_PRIORITY, roleCode) ? ROLE_PRIORITY[roleCode] : 50;
}

function parseEventJson(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function formatPeopleInline(people, maxNames = 3) {
  if (!Array.isArray(people) || !people.length) return '';
  const shown = people.slice(0, maxNames).map(p => `${p.displayName} (${p.roleLabel})`);
  if (people.length > maxNames) return `${shown.join('، ')} وآخرون`;
  return shown.join('، ');
}

export function formatPeopleNamesOnly(people, maxNames = 2) {
  if (!Array.isArray(people) || !people.length) return '';
  const shown = people.slice(0, maxNames).map(p => p.displayName);
  if (people.length > maxNames) return `${shown.join('، ')} وآخرون`;
  return shown.join('، ');
}

export function summarizeRoles(people, fallbackLabel) {
  if (!Array.isArray(people) || !people.length) {
    return `${fallbackLabel} — لا يوجد موظف نشط بهذه الصلاحية`;
  }
  const seen = [];
  for (const p of people) {
    if (p.roleLabel && !seen.includes(p.roleLabel)) seen.push(p.roleLabel);
  }
  return seen.length ? seen.join(' / ') : fallbackLabel;
}

/**
 * Loads active branch staff, their active roles, and branch-scoped permissions
 * in a single query (strictly isolated to `branchId`). Matches `hasPermission()`.
 */
export function createBranchStaffResolver(db, branchId) {
  const rows = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName,
           r.code AS roleCode, r.name AS roleName, p.code AS permissionCode
    FROM branch_users bu
    JOIN users u ON u.id = bu.user_id AND u.is_active = 1
    JOIN branches b ON b.id = bu.branch_id AND b.is_active = 1
    JOIN user_roles ur ON ur.user_id = u.id AND (ur.branch_id = bu.branch_id OR ur.branch_id IS NULL)
    JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
    JOIN role_permissions rp ON rp.role_id = r.id
    JOIN permissions p ON p.id = rp.permission_id AND p.scope = 'branch'
    WHERE bu.branch_id = ? AND bu.is_active = 1
    ORDER BY u.display_name COLLATE NOCASE, u.id
  `).all(branchId);

  const byPermission = new Map();
  for (const row of rows) {
    let usersMap = byPermission.get(row.permissionCode);
    if (!usersMap) {
      usersMap = new Map();
      byPermission.set(row.permissionCode, usersMap);
    }
    const prio = rolePriority(row.roleCode);
    const existing = usersMap.get(row.userId);
    if (!existing) {
      usersMap.set(row.userId, {
        userId: row.userId,
        displayName: row.displayName,
        roleCode: row.roleCode,
        roleLabel: roleLabelFor(row.roleCode, row.roleName),
        priority: prio,
        roleCodes: new Set([row.roleCode]),
      });
    } else {
      existing.roleCodes.add(row.roleCode);
      if (prio < existing.priority) {
        existing.roleCode = row.roleCode;
        existing.roleLabel = roleLabelFor(row.roleCode, row.roleName);
        existing.priority = prio;
      }
    }
  }

  function staffFor(permissionCode, {
    preferredRoles = [], includeOwnerWhenSpecialized = false, limit = 6, requiredRoleCodes = []
  } = {}) {
    const usersMap = byPermission.get(permissionCode);
    if (!usersMap || !usersMap.size) return [];
    // Some steps need a role on top of the permission (prescription approval is
    // checked against the pharmacist role server-side), so the notebook must not
    // advertise a holder who would be refused.
    const list = [...usersMap.values()].filter(
      member => !requiredRoleCodes.length || requiredRoleCodes.some(code => member.roleCodes.has(code))
    );
    if (!list.length) return [];
    const preferredRank = (member) => {
      const idx = preferredRoles.findIndex(code => member.roleCodes.has(code));
      if (idx !== -1) return idx;
      if (member.roleCode === 'owner') return preferredRoles.length + 10;
      return preferredRoles.length + 1;
    };

    const specialized = list.filter(member => member.roleCode !== 'owner');
    let selected;
    if (includeOwnerWhenSpecialized) {
      selected = list;
    } else if (specialized.length > 0) {
      selected = specialized;
    } else {
      selected = list;
    }

    selected.sort((a, b) => {
      const diff = preferredRank(a) - preferredRank(b);
      if (diff !== 0) return diff;
      const pDiff = a.priority - b.priority;
      if (pDiff !== 0) return pDiff;
      return a.displayName.localeCompare(b.displayName, 'ar');
    });

    return selected.slice(0, limit).map(m => ({
      userId: m.userId,
      displayName: m.displayName,
      roleLabel: m.roleLabel,
    }));
  }

  function staffForAll(permissionCodes, { preferredRoles = [], includeOwnerWhenSpecialized = false, limit = 6 } = {}) {
    if (!Array.isArray(permissionCodes) || !permissionCodes.length) return [];
    const firstMap = byPermission.get(permissionCodes[0]);
    if (!firstMap || !firstMap.size) return [];
    const eligibleIds = new Set(
      [...firstMap.keys()].filter(uid =>
        permissionCodes.slice(1).every(code => byPermission.get(code)?.has(uid)),
      ),
    );
    if (!eligibleIds.size) return [];
    const preferredRank = (member) => {
      const idx = preferredRoles.findIndex(code => member.roleCodes.has(code));
      if (idx !== -1) return idx;
      if (member.roleCode === 'owner') return preferredRoles.length + 10;
      return preferredRoles.length + 1;
    };
    const list = [...eligibleIds].map(uid => {
      // Pick highest-priority role among the required permissions for this user
      let best = null;
      for (const code of permissionCodes) {
        const entry = byPermission.get(code)?.get(uid);
        if (entry && (!best || entry.priority < best.priority)) best = entry;
      }
      return best;
    }).filter(Boolean);
    const specialized = list.filter(m => m.roleCode !== 'owner');
    const selected = includeOwnerWhenSpecialized ? list : (specialized.length > 0 ? specialized : list);
    selected.sort((a, b) => {
      const diff = preferredRank(a) - preferredRank(b);
      if (diff !== 0) return diff;
      const pDiff = a.priority - b.priority;
      if (pDiff !== 0) return pDiff;
      return a.displayName.localeCompare(b.displayName, 'ar');
    });
    return selected.slice(0, limit).map(m => ({
      userId: m.userId,
      displayName: m.displayName,
      roleLabel: m.roleLabel,
    }));
  }

  function roleLabelForUser(userId) {
    if (!userId) return 'موظف';
    const userRoles = new Map();
    for (const usersMap of byPermission.values()) {
      const entry = usersMap.get(userId);
      if (entry) userRoles.set(entry.roleCode, entry);
    }
    let best = null;
    for (const entry of userRoles.values()) {
      if (!best || entry.priority < best.priority) best = entry;
    }
    if (best) return best.roleLabel;
    const fallback = db.prepare(`
      SELECT r.code, r.name FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
      WHERE ur.user_id = ? AND (ur.branch_id = ? OR ur.branch_id IS NULL)
    `).all(userId, branchId);
    let chosen = null;
    for (const r of fallback) {
      const p = rolePriority(r.code);
      if (!chosen || p < chosen.prio) chosen = { prio: p, label: roleLabelFor(r.code, r.name) };
    }
    return chosen ? chosen.label : 'موظف';
  }

  return { staffFor, staffForAll, roleLabelForUser };
}

function buildAfterAcceptPreview(resolver) {
  const people = resolver.staffFor('fulfillment.dispatch', { preferredRoles: ['pharmacist', 'branch_manager'] });
  return {
    actionLabel: 'بدء تجهيز الطلب',
    roleLabel: summarizeRoles(people, 'فريق التجهيز (الصيدلي / مدير الفرع)'),
    people,
  };
}

function buildDecisionActor(event, resolver, fallbackLabel = 'موظف') {
  if (!event) return null;
  const meta = parseEventJson(event.eventJson);
  if (meta.autoAccepted === true) {
    return {
      userId: null,
      displayName: 'قبول تلقائي (سياسة الصيدلية)',
      roleLabel: 'النظام',
      occurredAt: event.occurredAt,
      note: event.reason ?? null,
      autoAccepted: true,
    };
  }
  const userId = event.actorUserId ?? null;
  const displayName = event.actorName || 'موظف الفرع';
  const roleLabel = (userId ? resolver.roleLabelForUser(userId) : null) || fallbackLabel;
  return {
    userId,
    displayName,
    roleLabel,
    occurredAt: event.occurredAt,
    note: event.reason ?? meta.note ?? null,
    autoAccepted: false,
  };
}

function buildPrescriptionApprovalActor(rxApproval, resolver) {
  if (!rxApproval) return null;
  const userId = rxApproval.reviewedBy ?? null;
  return {
    userId,
    displayName: rxApproval.reviewerName || 'الصيدلي',
    roleLabel: (userId ? resolver.roleLabelForUser(userId) : null) || 'صيدلي',
    occurredAt: rxApproval.reviewedAt,
    note: rxApproval.note ?? null,
  };
}

function buildNextAndSummaries({
  order,
  fulfillment,
  sale,
  handoverReady,
  rxRequired,
  rxApproved,
  prescriptionApprovedBy,
  decisionBy,
  completedBy,
  resolver,
}) {
  const status = order.status;
  const approvalRequired = order.approval_required === 1 || order.approvalRequired === true;
  const deliveryMethod = order.delivery_method ?? order.deliveryMethod;
  const rxPending = Boolean(rxRequired && !rxApproved);
  const accepted = ['accepted', 'preparing', 'ready', 'dispatched', 'delivered'].includes(status);
  const awaitingApproval = ['submitted', 'under_review', 'delivery_failed', 'needs_revalidation'].includes(status);

  const approvers = resolver.staffFor('orders.approve', {
    preferredRoles: ['branch_manager'],
    includeOwnerWhenSpecialized: true,
  });
  const approverRoleLabel = summarizeRoles(approvers, 'مدير الفرع أو المالك');

  const reviewers = resolver.staffFor('orders.review', { preferredRoles: ['pharmacist', 'branch_manager'] });
  const reviewerRoleLabel = summarizeRoles(reviewers, 'الصيدلي أو مدير الفرع');

  // Permission alone is not enough: prescription approval also requires the
  // pharmacist role, so a branch manager is never shown as a reviewer here.
  const pharmacists = resolver.staffFor('prescriptions.review', {
    preferredRoles: ['pharmacist'], requiredRoleCodes: ['pharmacist']
  });
  const pharmacistRoleLabel = summarizeRoles(pharmacists, 'الصيدلي (دور صيدلي مطلوب)');

  const dispatchers = resolver.staffFor('fulfillment.dispatch', { preferredRoles: ['pharmacist', 'branch_manager'] });
  const dispatcherRoleLabel = summarizeRoles(dispatchers, 'فريق التجهيز (الصيدلي / مدير الفرع)');

  const posPosters = resolver.staffFor('sales.sale.post', { preferredRoles: ['cashier', 'branch_manager'] });
  const posPosterRoleLabel = summarizeRoles(posPosters, 'الكاشير أو مدير الفرع');

  const invoiceIssuers = resolver.staffFor('finance.invoice.issue', { preferredRoles: ['cashier', 'branch_manager'] });
  const invoiceIssuerRoleLabel = summarizeRoles(invoiceIssuers, 'الكاشير أو مدير الفرع');

  const dispatchersAndCashiers = resolver.staffFor('fulfillment.dispatch', {
    preferredRoles: ['pharmacist', 'branch_manager', 'cashier'],
  });

  let next;
  let afterAccept = null;
  const actorPart = decisionBy
    ? (decisionBy.autoAccepted
        ? 'تم قبول الطلب تلقائيًا حسب سياسة الصيدلية'
        : `تمت الموافقة والقبول بواسطة: ${decisionBy.displayName} (${decisionBy.roleLabel})`)
    : null;
  const rxApprovedPart = prescriptionApprovedBy
    ? `تم اعتماد الوصفة بواسطة: ${prescriptionApprovedBy.displayName} (${prescriptionApprovedBy.roleLabel})`
    : null;

  if (status === 'submitted' || status === 'under_review') {
    afterAccept = buildAfterAcceptPreview(resolver);
    if (rxPending) {
      const needsMgmtAfterRx = approvalRequired;
      const actionLabel = needsMgmtAfterRx
        ? 'اعتماد الوصفة الطبية أولًا'
        : 'اعتماد الوصفة الطبية وقبول الطلب';
      const followUp = needsMgmtAfterRx
        ? {
            actionLabel: 'الموافقة على الطلب وقبوله',
            roleLabel: approverRoleLabel,
            requiresApproval: true,
            people: approvers,
          }
        : null;
      next = {
        stepCode: 'prescription_review',
        actionLabel,
        roleLabel: pharmacistRoleLabel,
        permissionCode: 'prescriptions.review',
        requiresApproval: true,
        people: pharmacists,
        followUp,
      };
    } else if (approvalRequired) {
      next = {
        stepCode: 'order_approval',
        actionLabel: 'الموافقة على الطلب وقبوله',
        roleLabel: approverRoleLabel,
        permissionCode: 'orders.approve',
        requiresApproval: true,
        people: approvers,
        followUp: null,
      };
    } else if (rxRequired) {
      // Rx order with prescription already approved and approval_required=0 -> staff with orders.review + prescriptions.review accepts
      // The prescription is already approved here, so any reviewer holding both
      // permissions (pharmacist or manager) may complete the acceptance.
      const rxDeciders = resolver.staffForAll(['orders.review', 'prescriptions.review'], { preferredRoles: ['pharmacist', 'branch_manager'] });
      const people = rxDeciders.length ? rxDeciders : pharmacists;
      next = {
        stepCode: 'order_review',
        actionLabel: 'قبول الطلب بعد اعتماد الوصفة',
        roleLabel: summarizeRoles(people, 'الصيدلي'),
        permissionCode: 'prescriptions.review',
        requiresApproval: true,
        people,
        followUp: null,
      };
    } else {
      next = {
        stepCode: 'order_review',
        actionLabel: 'مراجعة الطلب وقبوله',
        roleLabel: reviewerRoleLabel,
        permissionCode: 'orders.review',
        requiresApproval: true,
        people: reviewers,
        followUp: null,
      };
    }
  } else if (status === 'accepted') {
    const fulfillmentStatus = fulfillment?.status ?? 'pending';
    if (fulfillmentStatus === 'preparing') {
      next = {
        stepCode: 'fulfillment_ready',
        actionLabel: 'تأكيد جاهزية الطلب',
        roleLabel: dispatcherRoleLabel,
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: dispatchers,
        followUp: null,
      };
    } else {
      next = {
        stepCode: 'fulfillment_prepare',
        actionLabel: 'بدء تجهيز الطلب',
        roleLabel: dispatcherRoleLabel,
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: dispatchers,
        followUp: null,
      };
    }
  } else if (status === 'preparing') {
    next = {
      stepCode: 'fulfillment_ready',
      actionLabel: 'تأكيد جاهزية الطلب',
      roleLabel: dispatcherRoleLabel,
      permissionCode: 'fulfillment.dispatch',
      requiresApproval: false,
      people: dispatchers,
      followUp: null,
    };
  } else if (status === 'ready') {
    if (!handoverReady) {
      if (!sale) {
        next = {
          stepCode: 'pos_convert_sale',
          actionLabel: 'تحويل الطلب إلى بيع وإصدار الفاتورة من نقطة البيع',
          roleLabel: posPosterRoleLabel,
          permissionCode: 'sales.sale.post',
          requiresApproval: true,
          people: posPosters,
          followUp: null,
        };
      } else {
        next = {
          stepCode: 'pos_issue_invoice',
          actionLabel: 'إصدار الفاتورة وتسويتها نقدًا أو آجلًا من نقطة البيع',
          roleLabel: invoiceIssuerRoleLabel,
          permissionCode: 'finance.invoice.issue',
          requiresApproval: false,
          people: invoiceIssuers,
          followUp: null,
        };
      }
    } else if (deliveryMethod === 'delivery' && !fulfillment?.courierUserId) {
      next = {
        stepCode: 'assign_courier',
        actionLabel: 'إسناد مندوب التوصيل ثم إطلاق الطلب',
        roleLabel: dispatcherRoleLabel,
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: dispatchers,
        followUp: null,
      };
    } else if (deliveryMethod === 'delivery' && fulfillment?.courierUserId) {
      const courierPerson = {
        userId: fulfillment.courierUserId,
        displayName: fulfillment.courierName || 'مندوب التوصيل',
        roleLabel: 'مندوب توصيل',
      };
      next = {
        stepCode: 'dispatch_or_handover',
        actionLabel: 'إطلاق التوصيل من الفرع',
        roleLabel: dispatcherRoleLabel,
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: dispatchers,
        followUp: {
          actionLabel: 'تأكيد التسليم للعميل',
          roleLabel: 'مندوب التوصيل المسند',
          requiresApproval: false,
          people: [courierPerson],
        },
      };
    } else {
      next = {
        stepCode: 'dispatch_or_handover',
        actionLabel: 'تأكيد استلام العميل للطلب من الفرع',
        roleLabel: summarizeRoles(dispatchersAndCashiers, 'فريق الفرع'),
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: dispatchersAndCashiers,
        followUp: null,
      };
    }
  } else if (status === 'dispatched') {
    const courierPeople = fulfillment?.courierUserId
      ? [{ userId: fulfillment.courierUserId, displayName: fulfillment.courierName || 'مندوب التوصيل', roleLabel: 'مندوب توصيل' }]
      : resolver.staffFor('fulfillment.deliver.assigned', { preferredRoles: ['courier'] });
    next = {
      stepCode: 'courier_delivery',
      actionLabel: 'تأكيد التسليم للعميل',
      roleLabel: summarizeRoles(courierPeople, 'مندوب التوصيل المسند'),
      permissionCode: 'fulfillment.deliver.assigned',
      requiresApproval: false,
      people: courierPeople,
      followUp: null,
    };
  } else if (status === 'delivery_failed') {
    next = {
      stepCode: 'revalidation',
      actionLabel: 'إعادة الطلب للمراجعة وإعادة التحقق',
      roleLabel: reviewerRoleLabel,
      permissionCode: 'orders.review',
      requiresApproval: true,
      people: reviewers,
      followUp: null,
    };
  } else if (status === 'needs_revalidation') {
    next = {
      stepCode: 'revalidation',
      actionLabel: 'إعادة الطلب للمراجعة ثم الموافقة عليه',
      roleLabel: reviewerRoleLabel,
      permissionCode: 'orders.review',
      requiresApproval: true,
      people: reviewers,
      followUp: {
        actionLabel: 'الموافقة على الطلب وقبوله',
        roleLabel: approverRoleLabel,
        requiresApproval: true,
        people: approvers,
      },
    };
  } else if (status === 'delivered') {
    next = {
      stepCode: 'completed',
      actionLabel: 'اكتمل الطلب ولا توجد موافقة معلّقة',
      roleLabel: 'مكتمل',
      permissionCode: null,
      requiresApproval: false,
      people: [],
      followUp: null,
    };
  } else if (status === 'rejected') {
    next = {
      stepCode: 'closed',
      actionLabel: 'الطلب مرفوض ومغلق',
      roleLabel: 'مغلق',
      permissionCode: null,
      requiresApproval: false,
      people: [],
      followUp: null,
    };
  } else {
    next = {
      stepCode: 'closed',
      actionLabel: 'الطلب ملغي ومغلق',
      roleLabel: 'مغلق',
      permissionCode: null,
      requiresApproval: false,
      people: [],
      followUp: null,
    };
  }

  // Compose natural Arabic noteSummary (shown in ملاحظة الطلب) and concise queueSummary.
  let noteSummary;
  let queueSummary;
  const nextPeopleText = formatPeopleInline(next.people);

  const formatNextTarget = (step, peopleText) => (peopleText ? `${step} (${peopleText})` : `${step} — ${next.roleLabel}`);

  if (status === 'submitted' || status === 'under_review') {
    const prefix = rxApprovedPart ? `${rxApprovedPart} — ` : '';
    if (next.followUp) {
      const followText = formatPeopleInline(next.followUp.people);
      const followTarget = followText ? `${next.followUp.actionLabel} (${followText})` : `${next.followUp.actionLabel} — ${next.followUp.roleLabel}`;
      noteSummary = `${prefix}المسؤول الحالي: ${formatNextTarget(next.actionLabel, nextPeopleText)}، ثم ${followTarget}.`;
      queueSummary = `بانتظار ${next.stepCode === 'prescription_review' ? 'اعتماد الوصفة' : 'المراجعة'}: ${formatPeopleNamesOnly(next.people) || next.roleLabel}`;
    } else {
      noteSummary = `${prefix}المسؤول الحالي للموافقة: ${next.actionLabel} — ${next.roleLabel}${nextPeopleText ? ` (${nextPeopleText})` : ''}.`;
      const shortLabel = next.stepCode === 'prescription_review'
        ? 'اعتماد الوصفة'
        : next.stepCode === 'order_approval'
          ? 'الموافقة'
          : 'القبول';
      queueSummary = `بانتظار ${shortLabel}: ${formatPeopleNamesOnly(next.people) || next.roleLabel}`;
    }
  } else if (status === 'accepted') {
    const base = actorPart || 'تم قبول الطلب';
    noteSummary = `${base} — المسؤول التالي عن الطلب: ${formatNextTarget(next.actionLabel, nextPeopleText)}.`;
    const actorName = decisionBy
      ? (decisionBy.autoAccepted ? 'تلقائيًا' : decisionBy.displayName)
      : 'الفرع';
    queueSummary = `تم القبول: ${actorName} ← التالي: بدء التجهيز (${formatPeopleNamesOnly(next.people) || next.roleLabel})`;
  } else if (status === 'preparing') {
    const base = actorPart ? `${actorPart} — ` : '';
    noteSummary = `${base}الطلب قيد التجهيز — المسؤول التالي: ${formatNextTarget(next.actionLabel, nextPeopleText)}.`;
    queueSummary = `التالي: تأكيد الجاهزية (${formatPeopleNamesOnly(next.people) || next.roleLabel})`;
  } else if (status === 'ready') {
    const base = actorPart ? `${actorPart} — ` : '';
    const followText = next.followUp ? formatPeopleInline(next.followUp.people) : '';
    const followPart = next.followUp
      ? `، ثم ${followText ? `${next.followUp.actionLabel} (${followText})` : `${next.followUp.actionLabel} — ${next.followUp.roleLabel}`}`
      : '';
    noteSummary = `${base}الطلب جاهز — المسؤول التالي: ${formatNextTarget(next.actionLabel, nextPeopleText)}${followPart}.`;
    const shortAction = next.stepCode === 'pos_convert_sale'
      ? 'نقطة البيع والفاتورة'
      : next.stepCode === 'pos_issue_invoice'
        ? 'إصدار الفاتورة'
        : next.stepCode === 'assign_courier'
          ? 'إسناد المندوب'
          : deliveryMethod === 'pickup'
            ? 'استلام العميل'
            : 'إطلاق التوصيل';
    queueSummary = `التالي: ${shortAction} (${formatPeopleNamesOnly(next.people) || next.roleLabel})`;
  } else if (status === 'dispatched') {
    const base = actorPart ? `${actorPart} — ` : '';
    noteSummary = `${base}الطلب خرج للتوصيل — المسؤول الحالي: ${formatNextTarget(next.actionLabel, nextPeopleText)}.`;
    queueSummary = `مع المندوب: ${formatPeopleNamesOnly(next.people) || next.roleLabel}`;
  } else if (status === 'delivery_failed' || status === 'needs_revalidation') {
    const approversText = formatPeopleInline(approvers);
    noteSummary = `الطلب بحاجة إلى إعادة تحقق — المسؤول الحالي: ${formatNextTarget(next.actionLabel, nextPeopleText)}، ثم الموافقة لدى ${approverRoleLabel}${approversText ? ` (${approversText})` : ''}.`;
    queueSummary = `إعادة تحقق: ${formatPeopleNamesOnly(next.people) || next.roleLabel}`;
  } else if (status === 'delivered') {
    const completedText = completedBy ? `بواسطة: ${completedBy.displayName} (${completedBy.roleLabel})` : '';
    noteSummary = `${actorPart ? `${actorPart} — ` : ''}تم تسليم وإكمال الطلب ${completedText ? `${completedText} ` : ''}ولا توجد موافقة أو إجراء معلّق.`;
    queueSummary = completedBy ? `مكتمل بواسطة: ${completedBy.displayName}` : 'مكتمل';
  } else if (status === 'rejected') {
    const byText = decisionBy ? `بواسطة: ${decisionBy.displayName} (${decisionBy.roleLabel})` : '';
    noteSummary = `تم رفض الطلب ${byText}${decisionBy?.note ? ` — السبب: ${decisionBy.note}` : ''}.`;
    queueSummary = decisionBy ? `مرفوض بواسطة: ${decisionBy.displayName}` : 'مرفوض';
  } else {
    const byText = decisionBy ? `بواسطة: ${decisionBy.displayName} (${decisionBy.roleLabel})` : '';
    noteSummary = `تم إلغاء الطلب ${byText}${decisionBy?.note ? ` — السبب: ${decisionBy.note}` : ''}.`;
    queueSummary = decisionBy ? `ملغي بواسطة: ${decisionBy.displayName}` : 'ملغي';
  }

  return {
    accepted,
    awaitingApproval,
    rxPending,
    prescriptionApprovedBy,
    decisionBy,
    completedBy,
    next,
    afterAccept,
    noteSummary,
    queueSummary,
  };
}

export function getOrderResponsibility(db, { branchId, orderId, order, fulfillment = null, sale = null, handoverReady }) {
  const targetOrder = order ?? db.prepare('SELECT * FROM orders WHERE id = ? AND branch_id = ?').get(orderId, branchId);
  if (!targetOrder) return null;
  const id = targetOrder.id;

  const resolver = createBranchStaffResolver(db, branchId);

  // Partner wholesale orders carry no patient prescription on file; the partner
  // catalog guarantees the Rx line, so they never show a prescription gate.
  const rxRequired = !targetOrder.partner_profile_id &&
    Boolean(db.prepare('SELECT 1 FROM order_lines WHERE order_id = ? AND requires_prescription = 1 LIMIT 1').get(id));
  let rxApproval = null;
  if (rxRequired) {
    rxApproval = db.prepare(`
      SELECT p.reviewed_by AS reviewedBy, p.reviewed_at AS reviewedAt,
             u.display_name AS reviewerName
      FROM prescriptions p
      LEFT JOIN users u ON u.id = p.reviewed_by
      WHERE p.order_id = ? AND p.branch_id = ? AND p.status = 'approved'
      ORDER BY p.reviewed_at DESC, p.rowid DESC LIMIT 1
    `).get(id, branchId) ?? null;
    if (rxApproval) {
      const rxEvent = db.prepare(`
        SELECT note FROM prescription_events
        WHERE prescription_id = (SELECT id FROM prescriptions WHERE order_id = ? AND branch_id = ? AND status = 'approved' ORDER BY reviewed_at DESC, rowid DESC LIMIT 1)
          AND event_type = 'approved'
        ORDER BY occurred_at DESC, rowid DESC LIMIT 1
      `).get(id, branchId);
      rxApproval.note = rxEvent?.note ?? null;
    }
  }

  const eventRows = db.prepare(`
    SELECT oe.event_type AS eventType, oe.reason, oe.event_json AS eventJson,
           oe.actor_user_id AS actorUserId, u.display_name AS actorName, oe.occurred_at AS occurredAt
    FROM order_events oe
    LEFT JOIN users u ON u.id = oe.actor_user_id
    WHERE oe.order_id = ? AND oe.branch_id = ?
      AND oe.event_type IN ('accepted', 'rejected', 'cancelled', 'delivered')
    ORDER BY oe.occurred_at ASC, oe.rowid ASC
  `).all(id, branchId);

  let latestByType = {};
  for (const ev of eventRows) latestByType[ev.eventType] = ev;

  let targetFulfillment = fulfillment;
  if (targetFulfillment === undefined) {
    targetFulfillment = db.prepare(`
      SELECT f.id, f.status, f.delivery_method AS deliveryMethod,
             ca.courier_user_id AS courierUserId, u.display_name AS courierName
      FROM fulfillments f
      LEFT JOIN courier_assignments ca ON ca.fulfillment_id = f.id AND ca.branch_id = f.branch_id AND ca.revoked_at IS NULL
      LEFT JOIN users u ON u.id = ca.courier_user_id
      WHERE f.order_id = ? ORDER BY f.revision_no DESC LIMIT 1
    `).get(id) ?? null;
  }

  let resolvedHandoverReady = handoverReady;
  let resolvedSale = sale;
  if (resolvedHandoverReady === undefined && targetOrder.status === 'ready') {
    const invoice = db.prepare(`
      SELECT i.id FROM invoices i
      JOIN sales s ON s.id = i.sale_id AND s.branch_id = i.branch_id
      WHERE s.branch_id = ? AND s.source_order_id = ? AND i.status = 'issued'
        AND i.settlement_status IN ('paid', 'credit')
      ORDER BY i.created_at DESC, i.id DESC LIMIT 1
    `).get(branchId, id);
    resolvedHandoverReady = Boolean(invoice);
    if (!resolvedSale) {
      resolvedSale = db.prepare(`
        SELECT s.id, s.sale_number AS saleNumber, i.id AS invoiceId
        FROM sales s LEFT JOIN invoices i ON i.sale_id = s.id AND i.branch_id = s.branch_id
        WHERE s.branch_id = ? AND s.source_order_id = ?
        ORDER BY s.created_at DESC, s.id DESC LIMIT 1
      `).get(branchId, id) ?? null;
    }
  }

  const status = targetOrder.status;
  let decisionEvent = null;
  if (status === 'rejected') decisionEvent = latestByType.rejected ?? null;
  else if (status === 'cancelled') decisionEvent = latestByType.cancelled ?? null;
  else decisionEvent = latestByType.accepted ?? null;

  const prescriptionApprovedBy = buildPrescriptionApprovalActor(rxApproval, resolver);
  const decisionBy = buildDecisionActor(decisionEvent, resolver);
  const completedBy = buildDecisionActor(latestByType.delivered ?? null, resolver);

  return buildNextAndSummaries({
    order: targetOrder,
    fulfillment: targetFulfillment,
    sale: resolvedSale,
    handoverReady: Boolean(resolvedHandoverReady),
    rxRequired,
    rxApproved: Boolean(rxApproval),
    prescriptionApprovedBy,
    decisionBy,
    completedBy,
    resolver,
  });
}

export function getQueueResponsibilityMap(db, { branchId, rows }) {
  const map = new Map();
  if (!Array.isArray(rows) || !rows.length) return map;
  const orderIds = rows.map(r => r.id);
  const placeholders = orderIds.map(() => '?').join(',');
  const resolver = createBranchStaffResolver(db, branchId);

  // 1. Rx required per order
  const rxReqRows = db.prepare(`
    SELECT DISTINCT order_id FROM order_lines
    WHERE branch_id = ? AND order_id IN (${placeholders}) AND requires_prescription = 1
  `).all(branchId, ...orderIds);
  const rxRequiredSet = new Set(rxReqRows.map(r => r.order_id));
  // Partner wholesale orders have no patient prescription on file; the partner
  // catalog guarantees the Rx line, so they never show a prescription gate.
  for (const row of rows) if (row.partner_profile_id) rxRequiredSet.delete(row.id);

  // 2. Approved prescriptions per order
  const rxApprovedRows = db.prepare(`
    SELECT p.order_id AS orderId, p.reviewed_by AS reviewedBy, p.reviewed_at AS reviewedAt,
           u.display_name AS reviewerName
    FROM prescriptions p
    LEFT JOIN users u ON u.id = p.reviewed_by
    WHERE p.branch_id = ? AND p.order_id IN (${placeholders}) AND p.status = 'approved'
    ORDER BY p.reviewed_at ASC, p.rowid ASC
  `).all(branchId, ...orderIds);
  const rxApprovalByOrder = new Map(rxApprovedRows.map(r => [r.orderId, r]));

  // 3. Decision & delivery events per order
  const eventRows = db.prepare(`
    SELECT oe.order_id AS orderId, oe.event_type AS eventType, oe.reason, oe.event_json AS eventJson,
           oe.actor_user_id AS actorUserId, u.display_name AS actorName, oe.occurred_at AS occurredAt
    FROM order_events oe
    LEFT JOIN users u ON u.id = oe.actor_user_id
    WHERE oe.branch_id = ? AND oe.order_id IN (${placeholders})
      AND oe.event_type IN ('accepted', 'rejected', 'cancelled', 'delivered')
    ORDER BY oe.occurred_at ASC, oe.rowid ASC
  `).all(branchId, ...orderIds);
  const eventsByOrder = new Map();
  for (const ev of eventRows) {
    let bucket = eventsByOrder.get(ev.orderId);
    if (!bucket) {
      bucket = {};
      eventsByOrder.set(ev.orderId, bucket);
    }
    bucket[ev.eventType] = ev;
  }

  // 4. Latest fulfillment + active courier per order
  const fulfillmentRows = db.prepare(`
    SELECT f.order_id AS orderId, f.id, f.status, f.delivery_method AS deliveryMethod, f.revision_no AS revisionNo,
           ca.courier_user_id AS courierUserId, u.display_name AS courierName
    FROM fulfillments f
    LEFT JOIN courier_assignments ca ON ca.fulfillment_id = f.id AND ca.branch_id = f.branch_id AND ca.revoked_at IS NULL
    LEFT JOIN users u ON u.id = ca.courier_user_id
    WHERE f.branch_id = ? AND f.order_id IN (${placeholders})
    ORDER BY f.revision_no ASC
  `).all(branchId, ...orderIds);
  const fulfillmentByOrder = new Map(fulfillmentRows.map(r => [r.orderId, r]));

  // 5. Sales & settled invoices for ready orders
  const readyIds = rows.filter(r => r.status === 'ready').map(r => r.id);
  const saleByOrder = new Map();
  const handoverReadySet = new Set();
  if (readyIds.length) {
    const rPh = readyIds.map(() => '?').join(',');
    const saleRows = db.prepare(`
      SELECT s.source_order_id AS orderId, s.id, s.sale_number AS saleNumber,
             i.id AS invoiceId, i.status AS invoiceStatus, i.settlement_status AS settlementStatus
      FROM sales s
      LEFT JOIN invoices i ON i.sale_id = s.id AND i.branch_id = s.branch_id
      WHERE s.branch_id = ? AND s.source_order_id IN (${rPh})
      ORDER BY s.created_at ASC, s.id ASC
    `).all(branchId, ...readyIds);
    for (const s of saleRows) {
      saleByOrder.set(s.orderId, s);
      if (s.invoiceId && s.invoiceStatus === 'issued' && ['paid', 'credit'].includes(s.settlementStatus)) {
        handoverReadySet.add(s.orderId);
      }
    }
  }

  for (const row of rows) {
    const bucket = eventsByOrder.get(row.id) ?? {};
    const status = row.status;
    let decisionEvent = null;
    if (status === 'rejected') decisionEvent = bucket.rejected ?? null;
    else if (status === 'cancelled') decisionEvent = bucket.cancelled ?? null;
    else decisionEvent = bucket.accepted ?? null;

    const rxRequired = rxRequiredSet.has(row.id);
    const rxApproval = rxApprovalByOrder.get(row.id) ?? null;
    const prescriptionApprovedBy = buildPrescriptionApprovalActor(rxApproval, resolver);
    const decisionBy = buildDecisionActor(decisionEvent, resolver);
    const completedBy = buildDecisionActor(bucket.delivered ?? null, resolver);

    const summary = buildNextAndSummaries({
      order: {
        id: row.id,
        status: row.status,
        approval_required: row.approvalRequiredRaw,
        delivery_method: row.deliveryMethod,
      },
      fulfillment: fulfillmentByOrder.get(row.id) ?? null,
      sale: saleByOrder.get(row.id) ?? null,
      handoverReady: handoverReadySet.has(row.id),
      rxRequired,
      rxApproved: Boolean(rxApproval),
      prescriptionApprovedBy,
      decisionBy,
      completedBy,
      resolver,
    });
    map.set(row.id, summary);
  }
  return map;
}
