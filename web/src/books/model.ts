import { z } from 'zod';
import { api, login } from '../dashboard';
import { csvCell } from '../directory/model';
import { isApiError } from '../lib/errors';
import { currencyDisplay, formatCurrency } from '../lib/formatters';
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
  return (value: string) => formatCurrency(value, scale, '');
}

const journalDescriptionAr: Record<string, string> = {
  'Invoice issue': 'إصدار فاتورة مبيعات',
  'Invoice payment settlement': 'تسوية سداد فاتورة',
  'Invoice balance payment': 'سداد رصيد فاتورة',
  'Cash shift over/short variance': 'فروقات الصندوق النقدي',
  'Inventory receipt valuation': 'تقييم استلام المخزون',
  'Cost of goods sold': 'تكلفة البضاعة المباعة',
  'Inventory quantity adjustment': 'تسوية كمية المخزون',
  'Supplier return credit note': 'إشعار دائن لمرتجع مورد',
  'Cash POS sale at pharmacy counter': 'بيع نقدي من نقطة البيع',
  'Supplier payment settlement': 'تسوية دفعة مورد',
};

export function localizeJournalDescription(description: string | null | undefined): string {
  if (!description) return '—';
  const trimmed = description.trim();
  if (!trimmed) return '—';
  if (journalDescriptionAr[trimmed]) return journalDescriptionAr[trimmed];
  const supplierInvoice = /^Supplier invoice\s+(.+)$/i.exec(trimmed);
  if (supplierInvoice?.[1]) return `فاتورة مورد · ${supplierInvoice[1]}`;
  const supplierPayment = /^Supplier payment\s+(.+)$/i.exec(trimmed);
  if (supplierPayment?.[1]) return `سداد دفعة مورد · ${supplierPayment[1]}`;
  const reversal = /^Reversal of\s+([^:]+):\s*(.+)$/i.exec(trimmed);
  if (reversal?.[1] && reversal?.[2]) return `عكس قيد ${reversal[1]}: ${reversal[2]}`;
  const reversalMemo = /^Reversal:\s*(.+)$/i.exec(trimmed);
  if (reversalMemo?.[1]) return `عكس قيد: ${reversalMemo[1]}`;
  return trimmed;
}

export function currencyLabel(code: string): string {
  return currencyDisplay(code);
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
  state?: string;
  period?: Period;
  account?: string;
  share?: number;
  alert?: 'abnormal-balance';
};
export const financialSummary = z.object({
  fromDate: text.nullable(),
  toDate: text,
  totalAssetsMinor: minor,
  totalLiabilitiesMinor: minor,
  cashAvailableMinor: minor,
  cashOnHandMinor: minor,
  bankClearingMinor: minor,
  netFinancialPositionMinor: minor,
  assetStructure: z.array(z.object({
    accountId: text, code: text, name: text, accountType: text, balanceMinor: minor,
  })),
  supplierObligations: z.array(z.object({
    supplierId: text, code: text, name: text, balanceMinor: minor,
  })),
  supplierObligationsTotalMinor: minor,
  cashFlow: z.object({
    inflowMinor: minor,
    outflowMinor: minor,
    netMinor: minor,
    series: z.array(z.object({ day: text, inflowMinor: minor, outflowMinor: minor })),
  }),
});
export type FinancialSummary = z.infer<typeof financialSummary>;

export type Sheet = {
  currency: string;
  scale?: number;
  stats: [string, string | number][];
  blocks: { title: string; headers: string[]; rows: Row[] }[];
  more?: boolean;
  note?: string;
  /** Cumulative financial position behind the trial-balance summary cards. */
  summary?: FinancialSummary;
};
export function csv(sheet: Sheet, caption: string) {
  const lines: (string | number)[][] = [[caption], ...sheet.stats];
  for (const b of sheet.blocks) lines.push([], [b.title], b.headers, ...b.rows.map((r) => r.cells));
  return '\uFEFF' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}
export function problem(e: unknown) {
  if (isApiError(e)) {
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
  is_system: count,
  version_no: count,
});
export type Account = z.infer<typeof account>;
const entry = z.object({
  id: text,
  journal_number: text,
  posting_date: z.iso.date(),
  description: text.nullable(),
});
const line = z.object({ debit_base_minor: minor, credit_base_minor: minor });
export const journalStatus = z.enum(['draft', 'posted', 'reversed']);
export type JournalStatus = z.infer<typeof journalStatus>;
const journal = entry.extend({
  status: journalStatus,
  reversedBy: z.object({ id: text, journalNumber: text }).nullable(),
  reversalOf: z.object({ id: text, journalNumber: text }).nullable(),
  posting_kind: text,
  source_type: text,
  source_id: text,
  posted_at: text.nullable(),
  created_at: text,
  created_by_name: text.nullable(),
  posted_by_name: text.nullable(),
  lines: z.array(
    line.extend({
      account_id: text,
      account_code: text,
      account_name: text,
      memo: text.nullable(),
    }),
  ),
});
export type JournalDetail = z.infer<typeof journal>;
const trial = z.object({
  id: text,
  accountCode: text,
  accountName: text,
  accountType: text.optional(),
  normalBalance: z.enum(['debit', 'credit']).default('debit'),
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
export const types: Record<string, string> = {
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
  journalState: JournalStatus = 'posted',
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
    const { journals, base } = await read(
      branch,
      tab,
      { journals: z.array(entry.merge(line).extend({ status: journalStatus, reversal_state: text })) },
      { ...paging, status: journalState },
    );
    const fmt = formatter(base);
    const drafts = journalState === 'draft';
    return {
      currency: base.code,
      scale: base.scale,
      stats: [],
      more: journals.length > 30,
      note: drafts
        ? 'المسودات لم تُرحَّل بعد، ولا تدخل في ميزان المراجعة أو الأستاذ العام.'
        : 'القيود المرحلة فقط. المسودات تظهر عند اختيار حالة المسودة.',
      blocks: [
        {
          title: drafts ? 'مسودات القيود' : 'القيود المرحلة',
          headers: ['رقم القيد', 'التاريخ', 'البيان', 'مدين', 'دائن'],
          rows: journals
            .slice(0, 30)
            .map((j) => ({
              journal: j.id,
              cells: [
                j.journal_number,
                j.posting_date,
                localizeJournalDescription(j.description),
                fmt(j.debit_base_minor),
                fmt(j.credit_base_minor),
              ],
              state: j.reversal_state === 'yes' && j.status === 'posted' ? 'reversed' : j.status,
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
          openingBalanceMinor: minor,
          totalDebitMinor: minor,
          totalCreditMinor: minor,
          closingBalanceMinor: minor,
          rows: z.array(entry.extend({ debit: minor, credit: minor, balance: minor })),
        }),
      },
      { ...paging, accountId },
    );
    const fmt = formatter(base);
    return {
      currency: base.code,
      scale: base.scale,
      stats: [
        ['الرصيد الافتتاحي', fmt(ledger.openingBalanceMinor)],
        ['إجمالي المدين', fmt(ledger.totalDebitMinor)],
        ['إجمالي الدائن', fmt(ledger.totalCreditMinor)],
        ['الرصيد الختامي', fmt(ledger.closingBalanceMinor)],
      ],
      more: ledger.rows.length > 30,
      note: 'الرصيد المتحرك يشمل ما سبق الفترة. الموجب مدين والسالب دائن. الإجماليات تغطي المدى كاملًا.',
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
  const { trialBalance: rows, base, financialSummary: summary } = await read(
    branch,
    'trial-balance',
    { trialBalance: z.array(trial), financialSummary: financialSummary.optional() },
    dates,
  );
  const fmt = formatter(base);
  const sum = (key: 'debitBaseMinor' | 'creditBaseMinor') =>
    rows.reduce((v, r) => v + BigInt(r[key]), 0n);
  const debit = sum('debitBaseMinor'),
    credit = sum('creditBaseMinor');
  const abnormal = rows.filter((row) => {
    const balance = BigInt(row.balanceBaseMinor);
    return balance !== 0n && ((row.normalBalance === 'debit' && balance < 0n) || (row.normalBalance === 'credit' && balance > 0n));
  });
  return {
    currency: base.code,
    ...(summary ? { summary } : {}),
    stats: [
      ['إجمالي المدين', fmt(String(debit))],
      ['إجمالي الدائن', fmt(String(credit))],
      ['الفرق', fmt(String(debit - credit))],
      ['حسابات بحركة', rows.filter((r) => r.debitBaseMinor !== '0' || r.creditBaseMinor !== '0').length],
    ],
    note: abnormal.length
      ? `تنبيه محاسبي: يوجد ${abnormal.length} حساب برصيد عكس طبيعته. الرصيد الدائن في حساب مدين بطبيعته، كالبنك أو الصندوق، قد يشير إلى دفعة غير ممولة أو قيد افتتاحي ناقص. راجع القيود قبل الإقفال.`
      : 'صافي الحركة خلال الفترة فقط. الموجب مدين والسالب دائن. لم تُكتشف أرصدة عكس الطبيعة المحاسبية.',
    blocks: [
      ...(abnormal.length ? [{
        title: 'تنبيهات الأرصدة الشاذة',
        headers: ['الحساب', 'الطبيعة', 'الرصيد', 'التفسير'],
        rows: abnormal.map((a) => ({
          alert: 'abnormal-balance' as const,
          cells: [
            a.accountCode + ' · ' + a.accountName,
            a.normalBalance === 'debit' ? 'مدين' : 'دائن',
            fmt(a.balanceBaseMinor),
            a.normalBalance === 'debit' ? 'رصيد دائن عكس طبيعة الحساب' : 'رصيد مدين عكس طبيعة الحساب',
          ],
        })),
      }] : []),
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
