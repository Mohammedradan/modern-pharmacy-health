import { z } from 'zod';
import { api, login } from '../dashboard';
import { csvCell } from '../directory/model';
import { PlatformApiError } from '../../../server/public/platform-api.js';
export const labels = {
  sales: 'المبيعات',
  purchasing: 'المشتريات',
  inventory: 'المخزون',
  activity: 'النشاط',
  'trial-balance': 'ميزان المراجعة',
  accounts: 'دليل الحسابات',
  journals: 'القيود اليومية',
  ledger: 'الأستاذ العام',
  reconciliation: 'المطابقة والذمم',
  periods: 'الفترات المحاسبية',
};
export type Tab = keyof typeof labels;
export type Context = {
  branch: string;
  name: string;
  mode: 'reports' | 'accounting';
  permissions: string[];
};
export function tabs({ permissions: p, mode }: Context): Tab[] {
  if (mode === 'reports')
    return p.includes('reports.read') ? ['sales', 'purchasing', 'inventory', 'activity'] : [];
  const result: Tab[] = [];
  if (p.includes('accounting.reconcile')) result.push('trial-balance');
  if (p.includes('accounting.account.read')) result.push('accounts');
  if (p.includes('accounting.journal.read')) {
    result.push('journals');
    if (result.includes('accounts')) result.push('ledger');
  }
  if (result.includes('trial-balance')) result.push('reconciliation');
  if (p.includes('accounting.period.read')) result.push('periods');
  return result;
}
export type Range = { from: string; to: string };
export const dated = (tab: Tab) => !['accounts', 'periods', 'inventory', 'reconciliation'].includes(tab);
export const text = z.string(),
  minor = text.regex(/^-?\d+$/),
  count = z.int().nonnegative();
export const base = z.object({ code: text.min(1), scale: count.max(6) });
export function formatter({ scale }: z.infer<typeof base>) {
  return (value: string) => {
    const whole = value.replace(/^-/, '').padStart(scale + 1, '0');
    return (
      (value.startsWith('-') ? '-' : '') +
      BigInt(scale ? whole.slice(0, -scale) : whole).toLocaleString('en-US') +
      (scale ? '.' + whole.slice(-scale) : '')
    );
  };
}
export const period = z.object({
  id: text,
  period_code: text,
  starts_on: z.iso.date(),
  ends_on: z.iso.date(),
  status: z.enum(['open', 'closed']),
  updated_at: text,
  close_reason: text.nullable(),
  reopen_reason: text.nullable(),
});
export type Period = z.infer<typeof period>;
export type Row = {
  cells: (string | number)[];
  journal?: string;
  period?: Period;
  account?: string;
  share?: number;
};
export type Sheet = {
  currency: string;
  stats: [string, string | number][];
  blocks: { title: string; headers: string[]; rows: Row[] }[];
  more?: boolean;
  note?: string;
};
export function csv(sheet: Sheet, caption: string) {
  const lines: (string | number)[][] = [[caption], ...sheet.stats];
  for (const b of sheet.blocks) lines.push([], [b.title], b.headers, ...b.rows.map((r) => r.cells));
  return '\uFEFF' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}
export function problem(e: unknown) {
  if (e instanceof PlatformApiError) {
    if (e.status === 401) login();
    if (e.status === 403) return 'لا تملك صلاحية هذا الإجراء.';
    if (e.code === 'MIXED_CURRENCY') return 'يتضمن التقرير عملات مختلفة. لا يمكن جمعها في رصيد واحد.';
    if (e.code === 'BRANCH_CHANGED') return 'تغيّر الفرع النشط. أعد تحميل الصفحة.';
    if (e.status === 409)
      return 'تعذّرت العملية. حدّث الفترات وتحقق من عدم التداخل ومن المطابقة والقيود غير المرحلة.';
  }
  return 'تعذّر التحقق من النتيجة. حدّث البيانات قبل تكرار العملية.';
}
const account = z.object({
  id: text,
  account_code: text,
  account_name: text,
  account_type: text,
  normal_balance: text,
  is_active: count,
});
export type Account = z.infer<typeof account>;
const entry = z.object({
  id: text,
  journal_number: text,
  posting_date: z.iso.date(),
  description: text.nullable(),
});
const line = z.object({ debit_base_minor: minor, credit_base_minor: minor });
const journal = entry.extend({
  lines: z.array(line.extend({ account_code: text, account_name: text, memo: text.nullable() })),
});
const trial = z.object({
  id: text,
  accountCode: text,
  accountName: text,
  debitBaseMinor: minor,
  creditBaseMinor: minor,
  balanceBaseMinor: minor,
});
const check = z.object({
  key: text,
  reconciles: z.boolean(),
  details: z.object({
    subledgerBaseMinor: minor.optional(),
    glBaseMinor: minor.optional(),
    allocationBaseMinor: minor.optional(),
    glNetBaseMinor: minor.optional(),
  }),
});
const types: Record<string, string> = {
  asset: 'أصول',
  liability: 'التزامات',
  equity: 'حقوق الملكية',
  income: 'إيرادات',
  expense: 'مصروفات',
  contra_asset: 'أصول مقابلة',
  contra_income: 'إيرادات مقابلة',
  clearing: 'تسوية',
};
const checks: Record<string, string> = {
  journal_balance: 'توازن القيود',
  inventory_cost_events: 'تكلفة المخزون',
  inventory_gl: 'رصيد المخزون',
  cogs_gl: 'تكلفة المبيعات',
  accounts_receivable: 'ذمم العملاء',
  realized_fx: 'فروق الصرف',
  customer_ledger: 'دفتر العملاء',
  source_completeness: 'اكتمال المصادر',
};
async function read<T extends z.ZodRawShape>(
  branch: string,
  path: string,
  schema: T,
  params: Record<string, string> = {},
) {
  const data = await api.request(
    '/accounting/' + path + '?' + new URLSearchParams({ workspace: '1', ...params }),
  );
  return z.object({ ...schema, branchId: z.literal(branch), base }).parse(data);
}
export async function chart(branch: string) {
  return (await read(branch, 'accounts', { accounts: z.array(account) })).accounts;
}
export async function details(branch: string, id: string) {
  const data = await read(branch, 'journals/' + encodeURIComponent(id), { journal });
  if (data.journal.id !== id) throw Error();
  return data;
}
export async function accounting(
  branch: string,
  tab: Tab,
  range: Range,
  page: number,
  accountId: string,
): Promise<Sheet> {
  const dates = { fromDate: range.from, toDate: range.to },
    paging = { ...dates, offset: String((page - 1) * 30) };
  if (tab === 'accounts') {
    const accounts = await chart(branch);
    return {
      currency: '',
      stats: [
        ['إجمالي الحسابات', accounts.length],
        ['حسابات نشطة', accounts.filter((a) => a.is_active).length],
      ],
      blocks: [
        {
          title: labels.accounts,
          headers: ['الحساب', 'النوع', 'الطبيعة', 'الحالة'],
          rows: accounts.map((a) => ({
            account: a.id,
            cells: [
              a.account_code + ' · ' + a.account_name,
              types[a.account_type] ?? a.account_type,
              a.normal_balance === 'credit' ? 'دائن' : 'مدين',
              a.is_active ? 'نشط' : 'غير نشط',
            ],
          })),
        },
      ],
    };
  }
  if (tab === 'periods') {
    const { periods } = await read(branch, tab, { periods: z.array(period) });
    return {
      currency: '',
      stats: [],
      blocks: [
        {
          title: 'فترات الفرع',
          headers: ['الفترة', 'البداية', 'النهاية', 'الحالة', 'آخر سبب'],
          rows: periods.map((p) => ({
            period: p,
            cells: [
              p.period_code,
              p.starts_on,
              p.ends_on,
              p.status === 'open' ? 'مفتوحة' : 'مقفلة',
              (p.status === 'open' ? p.reopen_reason : p.close_reason) ?? '—',
            ],
          })),
        },
      ],
    };
  }
  if (tab === 'journals') {
    const { journals, base } = await read(branch, tab, { journals: z.array(entry.merge(line)) }, paging);
    const fmt = formatter(base);
    return {
      currency: base.code,
      stats: [],
      more: journals.length > 30,
      blocks: [
        {
          title: 'القيود المرحلة',
          headers: ['رقم القيد', 'التاريخ', 'البيان', 'مدين', 'دائن'],
          rows: journals
            .slice(0, 30)
            .map((j) => ({
              journal: j.id,
              cells: [
                j.journal_number,
                j.posting_date,
                j.description ?? '—',
                fmt(j.debit_base_minor),
                fmt(j.credit_base_minor),
              ],
            })),
        },
      ],
    };
  }
  if (tab === 'ledger') {
    const { ledger, base } = await read(
      branch,
      tab,
      {
        ledger: z.object({
          accountId: z.literal(accountId),
          rows: z.array(entry.extend({ debit: minor, credit: minor, balance: minor })),
        }),
      },
      { ...paging, accountId },
    );
    const fmt = formatter(base);
    return {
      currency: base.code,
      stats: [],
      more: ledger.rows.length > 30,
      note: 'الرصيد المتحرك يشمل ما سبق الفترة. الموجب مدين والسالب دائن.',
      blocks: [
        {
          title: 'حركات الحساب المرحلة',
          headers: ['رقم القيد', 'التاريخ', 'مدين', 'دائن', 'الرصيد'],
          rows: ledger.rows
            .slice(0, 30)
            .map((j) => ({
              journal: j.id,
              cells: [j.journal_number, j.posting_date, fmt(j.debit), fmt(j.credit), fmt(j.balance)],
            })),
        },
      ],
    };
  }
  if (tab === 'reconciliation') {
    const { reconciliation: r, base } = await read(branch, tab, {
      reconciliation: z.object({
        branchId: z.literal(branch),
        reconciles: z.boolean(),
        checks: z.array(check),
      }),
    });
    const fmt = formatter(base);
    return {
      currency: base.code,
      stats: [
        ['حالة المطابقة', r.reconciles ? 'متطابقة' : 'توجد فروق'],
        ['فحوص ناجحة', r.checks.filter((c) => c.reconciles).length],
      ],
      blocks: [
        {
          title: 'مطابقة دفاتر الفرع',
          headers: ['الفحص', 'الدفتر المساعد', 'الأستاذ العام', 'النتيجة'],
          rows: r.checks.map(({ key, details: d, reconciles }) => {
            const a = d.subledgerBaseMinor ?? d.allocationBaseMinor,
              b = d.glBaseMinor ?? d.glNetBaseMinor;
            return {
              cells: [
                checks[key] ?? key,
                a ? fmt(a) : '—',
                b ? fmt(b) : '—',
                reconciles ? 'متطابق' : 'فرق',
              ],
            };
          }),
        },
      ],
    };
  }
  const { trialBalance: rows, base } = await read(
    branch,
    'trial-balance',
    { trialBalance: z.array(trial) },
    dates,
  );
  const fmt = formatter(base);
  const sum = (key: 'debitBaseMinor' | 'creditBaseMinor') =>
    rows.reduce((v, r) => v + BigInt(r[key]), 0n);
  const debit = sum('debitBaseMinor'),
    credit = sum('creditBaseMinor');
  return {
    currency: base.code,
    stats: [
      ['إجمالي المدين', fmt(String(debit))],
      ['إجمالي الدائن', fmt(String(credit))],
      ['الفرق', fmt(String(debit - credit))],
      ['حسابات بحركة', rows.filter((r) => r.debitBaseMinor !== '0' || r.creditBaseMinor !== '0').length],
    ],
    note: 'صافي الحركة خلال الفترة فقط. الموجب مدين والسالب دائن.',
    blocks: [
      {
        title: 'حركة الحسابات',
        headers: ['الحساب', 'مدين', 'دائن', 'الصافي'],
        rows: rows.map((a) => ({
          account: a.id,
          cells: [
            a.accountCode + ' · ' + a.accountName,
            fmt(a.debitBaseMinor),
            fmt(a.creditBaseMinor),
            fmt(a.balanceBaseMinor),
          ],
        })),
      },
    ],
  };
}
