import type { Summary } from '../dashboard';

/** The six shared pastel badge tones used by the redesigned dashboard. */
export type AttentionTone = 'emerald' | 'success' | 'blue' | 'amber' | 'violet' | 'rose';

export type AttentionItem = {
  key: string;
  label: string;
  description: string;
  count: number;
  path: string;
  icon: string;
  tone: AttentionTone;
};

/**
 * Builds «ما يحتاج انتباهك الآن» strictly from fields the server released for
 * this branch and links only to destinations present in the user's navigation.
 * No placeholder cards are emitted for restricted roles, so the equal-width
 * grid always collapses to the exact number of permitted items.
 */
export function attentionItems(data: Summary, pages: readonly { path: string }[]): AttentionItem[] {
  const can = (path: string) => pages.some((page) => page.path === path);
  return [
    ...(can('/app/orders') && data.orders !== undefined
      ? [{
          key: 'orders',
          label: 'طلبات تحت المراجعة',
          description: 'بانتظار اعتمادك أو رفضك',
          count: data.orders.underReview,
          path: '/app/orders?status=under_review',
          icon: 'eye',
          tone: 'amber' as const,
        }]
      : []),
    ...(can('/app/review') && data.pendingPrescriptions !== undefined
      ? [{
          key: 'prescriptions',
          label: 'وصفات بانتظار المراجعة',
          description: 'وصفات طبية قيد التحقق',
          count: data.pendingPrescriptions,
          path: '/app/review#prescriptions',
          icon: 'prescription',
          tone: 'violet' as const,
        }]
      : []),
    ...(can('/app/review') && data.pendingTreatmentRequests !== undefined
      ? [{
          key: 'treatment',
          label: 'طلبات علاج معلقة',
          description: 'تشمل الجديدة وبانتظار رد العميل',
          count: data.pendingTreatmentRequests,
          path: '/app/review#treatment',
          icon: 'chat',
          tone: 'success' as const,
        }]
      : []),
    ...(can('/app/support') && data.openTickets !== undefined
      ? [{
          key: 'tickets',
          label: 'تذاكر الدعم المفتوحة',
          description: 'محادثات لم تُغلق بعد',
          count: data.openTickets,
          path: '/app/support',
          icon: 'support',
          tone: 'rose' as const,
        }]
      : []),
  ];
}
