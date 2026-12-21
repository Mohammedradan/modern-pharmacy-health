import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Orders } from '../src/orders';
import { Button, Dialog, Notice } from '../src/ui/controls';
import { confirmAction } from '../src/ui/confirm';
import { CheckoutLayout, CustomerLayout, StaffLayout } from '../src/ui/layouts';

const rows = ['سليم', 'ريم', null, 'ليلى'].map((name, index) => ({
  name,
  orderNumber: `A-${index}`,
  totalMinor: 1225,
  status: index ? 'accepted' : 'submitted',
  submittedAt: '2026-01-01T12:00:00.000Z',
}));
afterEach(cleanup);

it('filters the entire recent sample and resets pagination on either field', async () => {
  const user = userEvent.setup();
  render(<Orders rows={rows} />);
  const next = screen.getByRole('button', { name: 'التالي' });
  expect(screen.getByRole('button', { name: 'السابق' }).hasAttribute('disabled')).toBe(true);
  await user.click(next);
  expect(next.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'A-3' })).toBeTruthy();
  const query = screen.getByRole('searchbox');
  await user.type(query, 'سليم');
  expect(screen.getByRole('button', { name: 'A-0' })).toBeTruthy();
  await user.selectOptions(screen.getByRole('combobox'), 'accepted');
  expect(screen.getByRole('status').textContent).toContain('مطابقة');
  await user.click(query);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('button', { name: 'A-0' })).toBeNull();
  await user.type(query, 'a-3');
  expect(screen.getByRole('button', { name: 'A-3' })).toBeTruthy();
});
it('distinguishes an empty response from filtered results', () => {
  render(<Orders rows={[]} />);
  expect(screen.getByRole('status').textContent).toContain('حديثة');
  expect(screen.queryByRole('searchbox')).toBeNull();
});
it('renders a customer name as text, not HTML', () => {
  render(<Orders rows={[{ ...rows[0], name: '<em>اسم</em>' }]} />);
  expect(screen.getAllByText('<em>اسم</em>')).toHaveLength(2);
  expect(document.querySelector('em')).toBeNull();
});
it('does not submit surrounding forms or confirm on cancel', async () => {
  const user = userEvent.setup();
  const action = vi.fn();
  const submit = vi.fn((e) => e.preventDefault());
  render(
    <form onSubmit={submit}>
      <Button>تحديث</Button>
      <Dialog trigger="فتح" title="تأكيد" confirm={{ label: 'متابعة', action }}>
        متابعة؟
      </Dialog>
    </form>,
  );
  // jsdom lacks native dialog methods. Real focus and Escape are tested in Chromium.
  const dialog = document.querySelector('dialog')!;
  expect(document.querySelector('.ui-dialog-body')?.textContent).toBe('متابعة؟');
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  await user.click(screen.getByText('تحديث'));
  await user.click(screen.getByText('فتح'));
  await user.click(screen.getByText('إلغاء'));
  expect(action).not.toHaveBeenCalled();
  await user.click(screen.getByText('فتح'));
  await user.click(screen.getByText('متابعة'));
  expect(action).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
});
it('announces errors separately from progress and success', () => {
  render(
    <>
      <Notice kind="loading">تحميل</Notice>
      <Notice kind="success">نجاح</Notice>
      <Notice kind="error">تعذر</Notice>
    </>,
  );
  expect(screen.getAllByRole('status')).toHaveLength(2);
  expect(screen.getByRole('alert').textContent).toBe('تعذر');
});
it('keeps staff shortcuts supplied by the caller separate from checkout and customer slots', () => {
  const { rerender } = render(
    <StaffLayout
      home={{ path: '#start', label: 'الرئيسية', icon: 'dashboard' }}
      navigation="الأقسام"
      toolbar="الفرع"
      shortcuts={[]}
    >
      المؤشرات
    </StaffLayout>,
  );
  expect(screen.getAllByRole('link')).toHaveLength(1);
  rerender(<CheckoutLayout catalog="الدليل" basket="السلة" />);
  expect(screen.getByRole('region', { name: 'سلة البيع' }).textContent).toBe('السلة');
  rerender(<CustomerLayout products="منتج" navigation="حسابي" />);
  expect(screen.getByRole('navigation').textContent).toBe('حسابي');
  expect(screen.queryByText('السلة')).toBeNull();
});

it('keeps mobile destinations permission-filtered and uses the available page labels', () => {
  const pages = [
    {path: '/app/inventory', label: 'المخزون', icon: 'inventory'},
    {path: '/app/pos', label: 'المبيعات', icon: 'cart'},
    {path: '/app/orders', label: 'العمليات', icon: 'orders'},
  ];
  const { rerender } = render(<StaffLayout home={{path:'/app/dashboard',label:'الرئيسية',icon:'dashboard'}} shortcuts={pages} navigation="القائمة" toolbar="الأدوات">صفحة</StaffLayout>);
  const dock = screen.getByRole('navigation', {name:'الوصول السريع'});
  expect(Array.from(dock.querySelectorAll('a, button')).map((node) => node.textContent)).toEqual(['الرئيسية','العمليات','المبيعات','المخزون','المزيد']);
  rerender(<StaffLayout home={{path:'/app/dashboard',label:'الرئيسية',icon:'dashboard'}} shortcuts={pages.slice(0, 1)} navigation="القائمة" toolbar="الأدوات">صفحة</StaffLayout>);
  expect(Array.from(dock.querySelectorAll('a, button')).map((node) => node.textContent)).toEqual(['الرئيسية','المخزون','المزيد']);
  expect(dock.querySelectorAll('button:disabled')).toHaveLength(0);
});

it('contains a render error inside the staff shell and allows retry', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  let broken = true;
  function Page() { if (broken) throw new Error('test'); return <p>تم التعافي</p>; }
  try {
    render(<StaffLayout home={{path:'/app/dashboard',label:'الرئيسية',icon:'dashboard'}} shortcuts={[]} navigation="القائمة" toolbar="الأدوات"><Page /></StaffLayout>);
    expect(screen.getByRole('alert').textContent).toContain('تعذّر عرض الصفحة');
    expect(screen.getByRole('navigation', {name:'الوصول السريع'})).toBeTruthy();
    broken = false;
    await userEvent.click(screen.getByRole('button', {name:'إعادة المحاولة'}));
    expect(screen.getByText('تم التعافي')).toBeTruthy();
  } finally { spy.mockRestore(); }
});

it('intercepts ordinary permitted staff links without replacing the shell', async () => {
  const navigate = vi.fn(() => true);
  const { rerender } = render(<StaffLayout home={{path:'/app/dashboard',label:'الرئيسية',icon:'dashboard'}} shortcuts={[{path:'/app/orders',label:'الطلبات',icon:'orders'}]} navigation="القائمة" toolbar="الأدوات" onNavigate={navigate} routeKey="home">الرئيسية</StaffLayout>);
  const shell = document.querySelector('.staff-layout');
  await userEvent.click(screen.getByRole('link', {name:'الطلبات'}));
  expect(navigate).toHaveBeenCalledOnce();
  expect(navigate.mock.calls[0]?.[0].pathname).toBe('/app/orders');
  rerender(<StaffLayout home={{path:'/app/dashboard',label:'الرئيسية',icon:'dashboard'}} shortcuts={[{path:'/app/orders',label:'الطلبات',icon:'orders'}]} navigation="القائمة" toolbar="الأدوات" onNavigate={navigate} routeKey="orders">الطلبات</StaffLayout>);
  expect(document.querySelector('.staff-layout')).toBe(shell);
});

it('uses the styled in-app confirmation and resolves cancel without accepting', async () => {
  const user = userEvent.setup();
  const originalShow = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  try {
    const accepted = confirmAction('تأكيد العملية؟', {
      title: 'تأكيد البيع',
      confirmLabel: 'متابعة',
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog.classList.contains('ui-confirm-dialog')).toBe(true);
    expect(dialog.textContent).toContain('تأكيد العملية؟');
    await user.click(screen.getByRole('button', { name: 'إلغاء' }));
    await expect(accepted).resolves.toBe(false);

    const deleted = confirmAction('حذف المسودة؟', { destructive: true, confirmLabel: 'حذف' });
    expect(screen.getByRole('button', { name: 'حذف' }).className).toContain('negative');
    await user.click(screen.getByRole('button', { name: 'حذف' }));
    await expect(deleted).resolves.toBe(true);
  } finally {
    if (originalShow) HTMLDialogElement.prototype.showModal = originalShow;
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    if (originalClose) HTMLDialogElement.prototype.close = originalClose;
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  }
});
