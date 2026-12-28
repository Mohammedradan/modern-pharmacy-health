import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccountControls } from '../src/account';
import { Guide } from '../src/guide/Guide';
import { GUIDE_GROUPS } from '../src/guide/content';
import { contextualGuideHref, guideHrefForPath, sectionIdForPath } from '../src/guide/paths';
import { countSections, filterGuide, searchGuide } from '../src/guide/filter';
import { getRoutes } from '../src/dashboard';
import { pageTitleForPath } from '../src/lib/page-titles';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const guideDir = join(webRoot, 'src', 'guide');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const physicalCss =
  /(?:^|[;{])\s*(?:left|right|inset-left|inset-right|margin-left|margin-right|padding-left|padding-right|border-left(?:-[\w-]+)?|border-right(?:-[\w-]+)?|scroll-margin-left|scroll-margin-right|scroll-padding-left|scroll-padding-right|float|clear|text-align\s*:\s*(?:left|right))/i;

const cashierPerms = [
  'sales.sale.read',
  'sales.sale.create',
  'sales.sale.post',
  'catalog.product.read',
  'cash.shift.read',
];
const accountantPerms = [
  'accounting.account.read',
  'accounting.journal.read',
  'accounting.reconcile',
  'accounting.period.read',
  'reports.read',
];
const customPerms = ['inventory.read', 'support.manage', 'customers.account.link'];

function idsFor(permissions: readonly string[], activeBranchId: string | null = 'branch-1') {
  return filterGuide(GUIDE_GROUPS, { permissions, activeBranchId }).flatMap((group) =>
    group.sections.map((section) => section.id),
  );
}

function renderGuide(
  permissions: readonly string[],
  extra: { activeBranchId?: string | null; role?: string } = {},
) {
  return render(
    <Guide
      permissions={permissions}
      activeBranchId={extra.activeBranchId === undefined ? 'branch-1' : extra.activeBranchId}
      role={extra.role ?? 'دور مخصّص'}
      branchName="الفرع الرئيسي"
      viewerName="موظف الاختبار"
    />,
  );
}

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('permission-filtered guide tree', () => {
  it('gives a cashier POS and start, never accounting, audit or the permission matrix', () => {
    const ids = idsFor(cashierPerms);
    expect(ids).toContain('start');
    expect(ids).toContain('pos');
    expect(ids).not.toContain('accounting');
    expect(ids).not.toContain('audit');
    expect(ids).not.toContain('staff');
    expect(ids).not.toContain('reports');
    expect(ids).not.toContain('customers');
    renderGuide(cashierPerms, { role: 'أمين الصندوق' });
    expect(screen.getByText('دليل مخصّص لصلاحياتك الحالية')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'نقطة البيع' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'حفظ المسودة (F4)' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'المحاسبة' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'سجل الرقابة' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'الموظفون والصلاحيات' })).toBeNull();
    expect(document.body.textContent).not.toContain('ميزان المراجعة');
    expect(document.body.textContent).not.toContain('سجل التدقيق');
  });

  it('gives an accountant books and reports without POS or customer activation', () => {
    const ids = idsFor(accountantPerms);
    expect(ids).toContain('accounting');
    expect(ids).toContain('reports');
    expect(ids).not.toContain('pos');
    expect(ids).not.toContain('customers');
    renderGuide(accountantPerms, { role: 'محاسب' });
    expect(screen.getByRole('heading', { name: 'المحاسبة' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'التقارير والتحليلات' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'ميزان المراجعة والانتقال التفصيلي' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'نقطة البيع' })).toBeNull();
    expect(screen.queryByText('إصدار رابط التفعيل لمرة واحدة')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'ترحيل البيع' })).toBeNull();
  });

  it('hides posting steps from a read-only books user and shows them when posting is granted', () => {
    const readOnly = ['accounting.journal.read', 'accounting.account.read'];
    renderGuide(readOnly);
    expect(screen.getByRole('heading', { name: 'المحاسبة' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'ترحيل القيد' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'عكس قيد مرحّل' })).toBeNull();
    cleanup();
    renderGuide([...readOnly, 'accounting.journal.post']);
    expect(screen.getByRole('heading', { name: 'ترحيل القيد' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'عكس قيد مرحّل' })).toBeNull();
  });

  it('matches a custom role to exactly the granted screens', () => {
    const ids = idsFor(customPerms);
    expect(ids.sort()).toEqual(['customers', 'inventory', 'start', 'support'].sort());
    renderGuide(customPerms);
    expect(screen.getByRole('heading', { name: 'المخزون والدفعات' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'الدعم الفني' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'حسابات العملاء' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'نقطة البيع' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'المحاسبة' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'إعادة تفعيل حساب معلّق' })).toBeNull();
  });

  it('keeps a user with no operational permissions on start plus the guidance notice', () => {
    const ids = idsFor([]);
    expect(ids).toEqual(['start']);
    renderGuide([]);
    expect(screen.getByRole('heading', { name: 'الشريط العلوي والحساب' })).toBeTruthy();
    expect(screen.getByText(/لا تتوفر شاشات تشغيلية لحسابك بعد/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'نقطة البيع' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'المحاسبة' })).toBeNull();
  });

  it('hides branch-required screens until a branch is selected', () => {
    expect(idsFor(cashierPerms, null)).toEqual(['start']);
    renderGuide(cashierPerms, { activeBranchId: null });
    expect(screen.getByText(/لم يُحدَّد فرع نشط بعد/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'نقطة البيع' })).toBeNull();
  });

  it('matches pagesFor for receiving and still shows inventory to readers', () => {
    expect(idsFor(['inventory.read'])).toEqual(['start', 'inventory']);
    expect(idsFor(['catalog.product.read'])).toEqual(['start', 'catalog']);
    expect(idsFor(['inventory.receipt.post'])).toEqual(['start']);
    expect(idsFor(['inventory.receipt.post', 'catalog.product.read'])).toEqual(['start', 'catalog', 'receiving']);
  });
});

describe('scoped search and direct hash navigation', () => {
  it('returns zero cashier hits for books and audit terms and does not leak hidden copy', async () => {
    const user = userEvent.setup();
    const permitted = filterGuide(GUIDE_GROUPS, { permissions: cashierPerms, activeBranchId: 'branch-1' });
    expect(searchGuide(permitted, 'ميزان المراجعة').hits).toBe(0);
    expect(searchGuide(permitted, 'سجل التدقيق').hits).toBe(0);
    expect(searchGuide(permitted, 'نقطة البيع').hits).toBeGreaterThan(0);
    renderGuide(cashierPerms, { role: 'أمين الصندوق' });
    const box = screen.getByRole('searchbox', { name: 'بحث في دليلي' });
    await user.type(box, 'ميزان المراجعة');
    expect(screen.getByText('لا توجد نتائج مطابقة')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'مسح البحث' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('تنبيهات الأرصدة الشاذة');
    await user.click(screen.getByRole('button', { name: 'مسح البحث' }));
    await user.type(box, 'سجل التدقيق');
    expect(screen.getByText('لا توجد نتائج مطابقة')).toBeTruthy();
    expect(document.body.textContent).not.toContain('سجل الرقابة هو سجل التدقيق');
  });

  it('does not render audit copy when a cashier opens /app/guide#audit', async () => {
    history.replaceState(null, '', '/app/guide#audit');
    renderGuide(cashierPerms, { role: 'أمين الصندوق' });
    await waitFor(() => expect(screen.getByText(/هذا القسم غير متاح لصلاحياتك الحالية/)).toBeTruthy());
    expect(screen.queryByRole('heading', { name: 'سجل الرقابة' })).toBeNull();
    expect(document.body.textContent).not.toContain('سجل التدقيق');
    expect(location.hash).toBe('#start');
  });
});

describe('entry points, print CSS and design guardrails', () => {
  it('exposes the guide from the account menu and maps the active screen', async () => {
    expect(sectionIdForPath('/app/pos')).toBe('pos');
    expect(guideHrefForPath('/app/pos')).toBe('/app/guide#pos');
    expect(guideHrefForPath('/app/dashboard')).toBe('/app/guide');
    expect(contextualGuideHref('/app/guide')).toBeNull();
    expect(getRoutes('/app/guide').guideRoute).toBe(true);
    expect(pageTitleForPath('/app/guide')).toBe('دليل الاستخدام | الصيدلية الحديثة');
    expect(read('src/account.tsx')).not.toContain("from './guide/content'");
    expect(read('src/app/App.tsx')).toContain("lazy(() => import('../guide/Guide')");
    const user = userEvent.setup();
    history.replaceState(null, '', '/app/pos');
    render(
      <AccountControls
        profile={{
          name: 'مدير',
          role: 'مالك الصيدلية',
          activeBranchId: 'a',
          branches: [{ id: 'a', code: 'A', name: 'الأول' }],
        }}
        refresh={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'قائمة الحساب' }));
    const menu = screen.getByRole('menu', { name: 'عناصر الحساب' });
    expect(within(menu).getByRole('menuitem', { name: 'دليل الاستخدام' }).getAttribute('href')).toBe('/app/guide');
    expect(within(menu).getByRole('menuitem', { name: 'دليل هذه الشاشة' }).getAttribute('href')).toBe('/app/guide#pos');
    cleanup();
    history.replaceState(null, '', '/app/guide');
    render(
      <AccountControls
        profile={{
          name: 'مدير',
          role: 'مالك الصيدلية',
          activeBranchId: 'a',
          branches: [{ id: 'a', code: 'A', name: 'الأول' }],
        }}
        refresh={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'قائمة الحساب' }));
    const onGuide = screen.getByRole('menu', { name: 'عناصر الحساب' });
    expect(within(onGuide).getByRole('menuitem', { name: 'دليل الاستخدام' })).toBeTruthy();
    expect(within(onGuide).queryByRole('menuitem', { name: 'دليل هذه الشاشة' })).toBeNull();
  });

  it('prints a clean A4 RTL sheet of permitted sections only', () => {
    const css = read('src/guide/guide.css');
    expect(css).toContain('@media print');
    expect(css).toContain('@page');
    expect(css).toContain('size: A4');
    expect(css).toContain('.guide-print-head');
    expect(css).toContain('.staff-layout > aside');
    expect(css).toContain('.staff-layout > header');
    expect(css).toContain('.staff-layout .dock');
    expect(css).toContain('.guide-toolbar');
    expect(css).toContain('.guide-toc');
    expect(css).toContain('.guide-go');
    expect(css).toMatch(/display:\s*none\s*!important/);
    renderGuide(cashierPerms);
    expect(screen.getByRole('button', { name: 'طباعة دليلي (PDF)' })).toBeTruthy();
    expect(document.querySelector('.guide-print-head')).toBeTruthy();
  });

  it('uses logical CSS only, design tokens, and no emojis in the guide module', () => {
    const files = readdirSync(guideDir).map((name) => join(guideDir, name));
    files.push(join(webRoot, 'src', 'account.tsx'), join(webRoot, 'src', 'app', 'App.tsx'));
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(emoji);
      if (file.endsWith('.css')) {
        expect(source, file).not.toMatch(physicalCss);
        expect(source, file).not.toMatch(/#[0-9a-f]{3,8}\b/i);
        expect(source, file).not.toMatch(/(?<![-\\w])gap\s*:\s*(?!var\()([^;}]*\d+px)/);
        const rawRadius = [...source.matchAll(/border-radius\s*:\s*([^;}]+)/g)].find(([, value]) => {
          const v = value.trim();
          if (v === '0' || v.startsWith('50%') || v.includes('var(--radius-')) return false;
          return /\d+px/.test(v);
        });
        expect(rawRadius?.[0], file).toBeUndefined();
      }
    }
    expect(countSections(GUIDE_GROUPS)).toBeGreaterThan(10);
  });
});
