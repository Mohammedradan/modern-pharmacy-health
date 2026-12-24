import { orderApprovalPolicies, orderPlanFields, type Field, type Tab } from './model';

export type Tone = 'emerald' | 'success' | 'blue' | 'amber' | 'violet' | 'rose';

export type NavItem = {
  key: string;
  name: string;
  icon: string;
  tone: Tone;
  /** Searchable text: section hint, field labels and plan labels. */
  keywords: string;
  href?: string;
  /** External links open an independent page and carry a visible hint. */
  external?: boolean;
  active?: boolean;
};

export type NavGroup = { id: string; title: string; items: NavItem[] };

const GROUPS = [
  { id: 'foundation', title: 'التأسيس والفرع', tabs: ['هوية الصيدلية', 'متجر الفرع', 'وضع التشغيل'] },
  { id: 'orders', title: 'الطلبات والمخزون', tabs: ['خطة الطلبات', 'الطلبات والرسوم', 'تنبيهات المخزون'] },
  { id: 'customers', title: 'العملاء والتسجيل', tabs: ['تسجيل العملاء'] },
  { id: 'admin', title: 'الإدارة والرقابة', tabs: [] },
] as const;

const TONES: Record<string, Tone> = {
  'هوية الصيدلية': 'emerald',
  'متجر الفرع': 'success',
  'وضع التشغيل': 'rose',
  'خطة الطلبات': 'violet',
  'الطلبات والرسوم': 'blue',
  'تنبيهات المخزون': 'amber',
  'تسجيل العملاء': 'blue',
  'الفروع': 'emerald',
  'الأدوار والصلاحيات': 'violet',
  'سجل الرقابة': 'blue',
  'الإعدادات': 'emerald',
};

const planKeywords = [
  ...orderPlanFields.map((f) => `${f.label} ${f.hint}`),
  ...orderApprovalPolicies.map((p) => `${p.label} ${p.description}`),
  '1 4 12 24 2 8 48 ساعة المهلة',
].join(' ');

export function normalizeSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .trim();
}

export function matchesQuery(text: string, query: string): boolean {
  const normalizedQuery = normalizeSearch(query);
  if (!normalizedQuery) return true;
  const haystack = normalizeSearch(text);
  return normalizedQuery.split(/\s+/).every((part) => haystack.includes(part));
}

/** Returns the field keys to emphasize while searching, without unmounting any input. */
export function matchingFieldKeys(fields: Field[], query: string): Set<string> {
  const matched = new Set<string>();
  if (!query.trim()) return matched;
  for (const field of fields) {
    if (matchesQuery(`${field.label} ${field.hint ?? ''}`, query)) matched.add(field.key);
  }
  return matched;
}

/**
 * Presentation-only grouping over `available(permissions)`: the relative order
 * of tabs inside each group is exactly the order returned by the model.
 * External admin links keep their existing page/permission gates.
 */
export function buildGroups({
  tabs,
  pages,
  permissions,
  audit,
}: {
  tabs: Tab[];
  pages: string[];
  permissions: string[];
  audit: boolean;
}): NavGroup[] {
  const tabItem = (tab: Tab): NavItem => ({
    key: tab.name,
    name: tab.name,
    icon: tab.icon,
    tone: TONES[tab.name] ?? 'emerald',
    keywords: [tab.name, tab.hint, tab.fields.map((f) => `${f.label} ${f.hint ?? ''}`).join(' '),
      tab.scope === 'plan' ? planKeywords : '',
    ].join(' '),
    ...(audit ? { href: '/app/settings', external: true } : {}),
  });

  const admin: NavItem[] = [];
  const adminItem = (name: string, icon: string, href: string, keywords: string, extra: Partial<NavItem> = {}) => {
    admin.push({ key: name, name, icon, tone: TONES[name] ?? 'blue', keywords: `${name} ${keywords}`, href, external: true, ...extra });
  };
  if (pages.includes('/app/branches')) adminItem('الفروع', 'branches', '/app/branches', 'فروع المتجر والصيدليات');
  if (pages.includes('/app/staff') && permissions.includes('roles.read'))
    adminItem('الأدوار والصلاحيات', 'lock', '/app/staff#permissions', 'صلاحيات المستخدمين والأدوار');
  if (audit) {
    admin.push({
      key: 'سجل الرقابة',
      name: 'سجل الرقابة',
      icon: 'audit',
      tone: 'blue',
      keywords: 'سجل الرقابة أحداث التدقيق',
      active: true,
    });
    if (pages.includes('/app/settings')) adminItem('الإعدادات', 'settings', '/app/settings', 'إعدادات النظام');
  } else if (pages.includes('/app/audit')) {
    adminItem('سجل الرقابة', 'audit', '/app/audit', 'أحداث التدقيق وسجل التغييرات');
  }

  return GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    items: [
      ...(group.tabs as readonly string[]).flatMap((name) => {
        const tab = tabs.find((candidate) => candidate.name === name);
        return tab ? [tabItem(tab)] : [];
      }),
      ...(group.id === 'admin' ? admin : []),
    ],
  })).filter((group) => group.items.length > 0);
}

export function filterGroups(groups: NavGroup[], query: string): NavGroup[] {
  if (!query.trim()) return groups;
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        matchesQuery(`${group.title} ${item.name} ${item.keywords}`, query),
      ),
    }))
    .filter((group) => group.items.length > 0);
}
