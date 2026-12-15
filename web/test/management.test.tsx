import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Workspace } from '../src/dashboard';
import { Categories } from '../src/management/Categories';
import { Entities } from '../src/management/Entities';
import { Publishing } from '../src/management/Publishing';
import { priceToMinorUnits } from '../src/management/model';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); request.mockReset(); });
const workspace = (permission: string) => ({ permissions: [permission] }) as Workspace;
const category = { code: 'clinic', nameAr: 'عيادة', description: 'خدمات طبية', allowSelfRegistration: true, requiresAdminApproval: true, autoPublishOffers: false, isActive: true };
const profile = { profileId: 'profile-a', businessName: 'مركز الشفاء', ownerName: 'صاحب المركز', phone: '+967770000000', categoryCode: 'clinic', categoryName: 'عيادة', status: 'pending' as const, offersCount: 2, publishedOffersCount: 1 };
const offer = { offerId: 'offer-a', title: 'فحص مجاني', description: 'عرض ترويجي', kind: 'offer' as const, status: 'pending_review' as const, isFeatured: false, displayOrder: 2, priceMinor: null, discountPercent: 15, currencyCode: 'YER', entity: { businessName: 'مركز الشفاء', categoryCode: 'clinic', categoryName: 'عيادة' } };

it('converts entered amounts to exact minor units and rejects malformed values', () => {
  expect(priceToMinorUnits('0.01')).toBe('1');
  expect(priceToMinorUnits('12')).toBe('1200');
  expect(priceToMinorUnits('12.5')).toBe('1250');
  expect(priceToMinorUnits('999999999999.99')).toBe('99999999999999');
  expect(() => priceToMinorUnits('1.999')).toThrow();
  expect(() => priceToMinorUnits('1e3')).toThrow();
});

it('loads categories and updates a selected category through the protected API', async () => {
  request.mockResolvedValueOnce({ categories: [category] }).mockResolvedValueOnce({ category }).mockResolvedValueOnce({ categories: [category] });
  render(<Categories workspace={workspace('categories.manage')} />);
  await screen.findByText('عيادة');
  await userEvent.click(screen.getByRole('button', { name: 'تعديل' }));
  await userEvent.clear(screen.getByLabelText('اسم الفئة'));
  await userEvent.type(screen.getByLabelText('اسم الفئة'), 'عيادة خاصة');
  await userEvent.click(screen.getByRole('button', { name: 'حفظ' }));
  expect(await screen.findByText('تم حفظ الفئة بنجاح.')).toBeTruthy();
  expect(request).toHaveBeenNthCalledWith(2, '/admin/categories/clinic', expect.objectContaining({ method: 'PATCH' }));
  expect(request.mock.calls[1]?.[1]?.body).toMatchObject({ nameAr: 'عيادة خاصة' });
});

it('shows entity status and submits an approval with an auditable note', async () => {
  request.mockResolvedValueOnce({ profiles: [profile], total: 1, byStatus: { pending: 1, approved: 0, suspended: 0, rejected: 0 } })
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValueOnce({ profiles: [], total: 0, byStatus: { pending: 0, approved: 1, suspended: 0, rejected: 0 } });
  render(<Entities workspace={workspace('entities.manage')} />);
  await screen.findByText('مركز الشفاء');
  await userEvent.click(screen.getByRole('button', { name: 'اعتماد' }));
  await userEvent.type(screen.getByLabelText(/ملاحظة القرار/), 'تم التحقق من بيانات الجهة');
  await userEvent.click(screen.getByRole('button', { name: 'اعتماد الجهة' }));
  expect(await screen.findByText('تم تسجيل قرار الجهة.')).toBeTruthy();
  expect(request.mock.calls[1]?.[1]?.body).toEqual({ decision: 'approve', note: 'تم التحقق من بيانات الجهة' });
});

it('reviews offers and reports failures without losing the visible data', async () => {
  request.mockResolvedValueOnce({ offers: [offer], total: 1, byStatus: { pending_review: 1 }, featured: 0 })
    .mockRejectedValueOnce(new Error('تعذّر الاعتماد'));
  render(<Publishing workspace={workspace('offers.publish')} />);
  await screen.findByText('فحص مجاني');
  await userEvent.click(screen.getByRole('button', { name: 'اعتماد ونشر' }));
  await userEvent.type(screen.getByLabelText('ملاحظة القرار'), 'تمت مراجعة تفاصيل العرض');
  await userEvent.click(screen.getAllByRole('button', { name: 'اعتماد ونشر' }).at(-1)!);
  expect(await screen.findByText('تعذّر الاعتماد')).toBeTruthy();
  expect(screen.getByText('فحص مجاني')).toBeTruthy();
  expect(request.mock.calls[1]?.[1]?.body).toMatchObject({ action: 'approve' });
});

it('keeps React source free of legacy page links and fallback labels', () => {
  const root = join(process.cwd(), 'src');
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
  const source = files(root).map((path) => readFileSync(path, 'utf8')).join('\n');
  expect(source).not.toMatch(/\.html/i);
  expect(source).not.toMatch(/اللوحة الأصلية|العودة إلى اللوحة الأصلية|شاشة الكاشير الأصلية|الشاشة الأصلية|الواجهة الأصلية/);
});
