import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Workspace } from '../src/dashboard';
import { Categories } from '../src/management/Categories';
import {
  blankField,
  editableFields,
  moveField,
  parseSchemaJson,
  schemaJson,
  toSchema,
  validateFields,
  type CustomField,
} from '../src/management/field-schema';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  request.mockReset();
});

const workspace = { permissions: ['categories.manage'] } as unknown as Workspace;
const category = {
  code: 'pharmacy',
  nameAr: 'صيدلية',
  description: 'صيدليات مجتمعية',
  allowSelfRegistration: true,
  requiresAdminApproval: true,
  autoPublishOffers: false,
  isActive: true,
  customFields: [
    { key: 'licenseNumber', label: 'رقم الترخيص', type: 'text', required: true, maxLength: 64 },
    {
      key: 'ownership', label: 'نوع الملكية', type: 'select', required: false, maxLength: 64,
      options: ['خاص', 'حكومي'], defaultValue: 'خاص',
    },
  ],
};

async function openEditor(user: ReturnType<typeof userEvent.setup>) {
  request.mockResolvedValueOnce({ categories: [category] });
  render(<Categories workspace={workspace} />);
  await screen.findByText('صيدلية');
  await user.click(screen.getByRole('button', { name: 'تعديل' }));
}

const value = (label: string) =>
  (screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;

it('mirrors stored fields into a visual builder without showing raw JSON', async () => {
  const user = userEvent.setup();
  await openEditor(user);
  expect(screen.getByRole('region', { name: 'منشئ حقول التسجيل' })).toBeTruthy();
  expect(value('اسم الحقل 1')).toBe('رقم الترخيص');
  expect(value('مفتاح الحقل 1')).toBe('licenseNumber');
  expect(value('نوع الحقل 2')).toBe('select');
  expect(value('الخيار 1 للحقل 2')).toBe('خاص');
  expect(value('الخيار 2 للحقل 2')).toBe('حكومي');
  expect(value('القيمة الافتراضية 2')).toBe('خاص');
  // The raw editor stays collapsed until the administrator asks for it.
  expect(screen.queryByLabelText('محرر JSON لحقول التسجيل')).toBeNull();
  await user.click(screen.getByRole('button', { name: /وضع متقدم/ }));
  expect(screen.getByLabelText('محرر JSON لحقول التسجيل')).toBeTruthy();
  expect(screen.getByText('الصياغة صحيحة ومتزامنة مع المنشئ المرئي.')).toBeTruthy();
});

it('edits one schema from both directions and blocks saving invalid JSON', async () => {
  const user = userEvent.setup();
  await openEditor(user);
  await user.click(screen.getByRole('button', { name: /وضع متقدم/ }));
  const editor = screen.getByLabelText('محرر JSON لحقول التسجيل');
  fireEvent.change(editor, { target: { value: '[{{' } });
  expect(screen.getByText('الصياغة ليست JSON صحيحًا.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  expect(request).toHaveBeenCalledTimes(1);

  // Visual edits keep the JSON text in sync while the advanced view is open.
  await user.clear(screen.getByLabelText('اسم الحقل 1'));
  await user.type(screen.getByLabelText('اسم الحقل 1'), 'رقم ترخيص المنشأة');
  expect(value('محرر JSON لحقول التسجيل')).toContain('رقم ترخيص المنشأة');
  expect(screen.getByText('الصياغة صحيحة ومتزامنة مع المنشئ المرئي.')).toBeTruthy();
});

it('adds, reorders and saves a list field with a default value', async () => {
  const user = userEvent.setup();
  await openEditor(user);
  await user.click(screen.getByRole('button', { name: 'إضافة حقل' }));
  await user.type(screen.getByLabelText('اسم الحقل 3'), 'المنطقة');
  await user.clear(screen.getByLabelText('مفتاح الحقل 3'));
  await user.type(screen.getByLabelText('مفتاح الحقل 3'), 'region');
  await user.selectOptions(screen.getByLabelText('نوع الحقل 3'), 'select');
  // Field 2 already owns an "add option" button; the new field's is the last one.
  await user.click(screen.getAllByRole('button', { name: 'إضافة خيار' }).at(-1)!);
  await user.click(screen.getAllByRole('button', { name: 'إضافة خيار' }).at(-1)!);
  await user.type(screen.getByLabelText('الخيار 1 للحقل 3'), 'شمال');
  await user.type(screen.getByLabelText('الخيار 2 للحقل 3'), 'جنوب');
  await user.selectOptions(screen.getByLabelText('القيمة الافتراضية 3'), 'شمال');

  await user.click(screen.getByRole('button', { name: 'تحريك المنطقة لأعلى' }));
  expect(value('اسم الحقل 2')).toBe('المنطقة');
  await user.click(screen.getByRole('button', { name: 'تحريك المنطقة لأسفل' }));
  expect(value('اسم الحقل 3')).toBe('المنطقة');

  request.mockResolvedValueOnce({ category }).mockResolvedValueOnce({ categories: [category] });
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  expect(await screen.findByText('تم حفظ الفئة بنجاح.')).toBeTruthy();
  const body = request.mock.calls.at(-2)?.[1]?.body;
  expect(body.customFieldsSchema).toEqual([
    { key: 'licenseNumber', label: 'رقم الترخيص', type: 'text', required: true, maxLength: 64 },
    {
      key: 'ownership', label: 'نوع الملكية', type: 'select', required: false, maxLength: 64,
      options: ['خاص', 'حكومي'], defaultValue: 'خاص',
    },
    {
      key: 'region', label: 'المنطقة', type: 'select', required: false, maxLength: 240,
      options: ['شمال', 'جنوب'], defaultValue: 'شمال',
    },
  ]);
});

it('reports every schema problem before the request leaves the screen', async () => {
  const user = userEvent.setup();
  await openEditor(user);
  await user.click(screen.getByRole('button', { name: 'إضافة حقل' }));
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  expect(await screen.findByText(/الحقل 3: الاسم مطلوب/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
});

it('validates keys, options, defaults and reordering without mutating input', () => {
  const fields: CustomField[] = [
    { ...blankField([]), key: 'first', label: 'الأول' },
    { ...blankField([]), key: 'first', label: 'الثاني' },
  ];
  expect(validateFields(fields).some((error) => error.includes('مستخدم في الحقل 1'))).toBe(true);

  const select: CustomField = { ...blankField([]), key: 'tier', label: 'الفئة', type: 'select', options: ['أ'] };
  expect(validateFields([select])).toEqual([]);
  expect(validateFields([{ ...select, defaultValue: 'ب' }])[0]).toContain('أحد الخيارات');
  expect(validateFields([{ ...select, options: [] }])[0]).toContain('خيار');
  expect(validateFields([{ ...select, options: ['أ', 'أ'] }])[0]).toContain('مكررة');
  expect(validateFields([{ ...blankField([]), key: '9bad', label: 'خاطئ' }])[0]).toContain('المفتاح');
  expect(validateFields([{ ...blankField([]), key: 'n', label: 'رقم', type: 'number', defaultValue: '1.5' }])[0])
    .toContain('عددًا صحيحًا');
  expect(validateFields([{ ...blankField([]), key: 'd', label: 'تاريخ', type: 'date', defaultValue: '01-01-2026' }])[0])
    .toContain('YYYY-MM-DD');

  const ordered = moveField(fields, 0, 1);
  expect(ordered.map((field) => field.label)).toEqual(['الثاني', 'الأول']);
  expect(fields.map((field) => field.label)).toEqual(['الأول', 'الثاني']);
});

it('round-trips the advanced JSON including select options and defaults', () => {
  const fields = editableFields([
    { key: 'tier', label: 'الفئة', type: 'select', required: true, options: ['أ', 'ب'], defaultValue: 'أ' },
    { key: 'visit', label: 'زيارة', type: 'boolean', defaultValue: true },
  ]);
  expect(fields[1]?.defaultValue).toBe('true');
  expect(toSchema(fields)).toEqual([
    { key: 'tier', label: 'الفئة', type: 'select', required: true, maxLength: 240, options: ['أ', 'ب'], defaultValue: 'أ' },
    { key: 'visit', label: 'زيارة', type: 'boolean', required: false, maxLength: 240, defaultValue: 'true' },
  ]);
  const text = schemaJson(fields);
  expect(parseSchemaJson(text)).toEqual({ ok: true, fields });
  expect(parseSchemaJson('{}')).toEqual({ ok: false, error: 'يجب أن يكون الجذر مصفوفة حقول.' });
  expect(parseSchemaJson('[{"key":"a","label":"ب","type":"toggle"}]').ok).toBe(false);
  expect(parseSchemaJson('[{"label":"بلا مفتاح"}]').ok).toBe(false);
});
