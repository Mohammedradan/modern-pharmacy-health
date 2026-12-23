import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DialogActions, DialogCancel, DialogFrame } from '../src/ui/dialog';
import { Button } from '../src/ui/controls';
import { hasUnsavedChanges } from '../src/ui/unsaved';
import { message } from '../src/pos/model';
import { PlatformApiError } from '../src/lib/api-client';

afterEach(() => {
  cleanup();
  document.querySelectorAll('dialog').forEach((dialog) => dialog.remove());
});

function Form({ dismissible = false, saved = () => {} }: { dismissible?: boolean; saved?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>فتح</button>
      {open && (
        <DialogFrame title="مورد" dismissible={dismissible} onClose={() => setOpen(false)}>
          <input aria-label="الاسم" />
          <input type="search" aria-label="بحث" />
          <DialogActions>
            <Button onClick={() => { saved(); setOpen(false); }}>حفظ</Button>
            <DialogCancel />
          </DialogActions>
        </DialogFrame>
      )}
    </>
  );
}
const form = () => screen.queryByRole('dialog', { name: 'مورد' });

it('keeps typed data when Escape is answered with continue, and closes only after discarding', async () => {
  const user = userEvent.setup();
  render(<Form />);
  await user.click(screen.getByText('فتح'));
  await user.type(screen.getByLabelText('الاسم'), 'شركة');
  expect(hasUnsavedChanges()).toBe(true);
  await user.keyboard('{Escape}');
  const first = await screen.findByRole('alertdialog');
  expect(document.activeElement?.textContent).toBe('متابعة التعديل');
  await user.click(within(first).getByRole('button', { name: 'متابعة التعديل' }));
  expect((screen.getByLabelText('الاسم') as HTMLInputElement).value).toBe('شركة');

  await user.click(screen.getByRole('button', { name: 'إغلاق' }));
  const second = await screen.findByRole('alertdialog');
  await user.click(within(second).getByRole('button', { name: 'تجاهل التغييرات' }));
  await waitFor(() => expect(form()).toBeNull());
  expect(hasUnsavedChanges()).toBe(false);
});

it('does not challenge untouched forms, searches or successful saves', async () => {
  const user = userEvent.setup();
  const saved = vi.fn();
  render(<Form saved={saved} />);
  await user.click(screen.getByText('فتح'));
  await user.type(screen.getByLabelText('بحث'), 'x');
  await user.click(screen.getByRole('button', { name: 'إلغاء' }));
  expect(form()).toBeNull();
  await user.click(screen.getByText('فتح'));
  await user.type(screen.getByLabelText('الاسم'), 'شركة');
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  expect(saved).toHaveBeenCalledOnce();
  expect(form()).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('orders confirm before cancel and closes from the backdrop only when read-only', async () => {
  const user = userEvent.setup();
  const view = render(<Form />);
  await user.click(screen.getByText('فتح'));
  expect([...document.querySelectorAll('.ui-actions button')].map((b) => b.textContent)).toEqual(['حفظ', 'إلغاء']);
  fireEvent.mouseDown(form()!);
  fireEvent.click(form()!);
  expect(form()).not.toBeNull();
  view.unmount();
  render(<Form dismissible />);
  await user.click(screen.getByText('فتح'));
  fireEvent.mouseDown(form()!);
  fireEvent.click(form()!);
  expect(form()).toBeNull();
});

it('blocks in-app navigation until the user accepts losing the form', async () => {
  const user = userEvent.setup();
  render(<Form />);
  await user.click(screen.getByText('فتح'));
  await user.type(screen.getByLabelText('الاسم'), 'شركة');
  const resume = vi.fn();
  const leave = () => window.dispatchEvent(new CustomEvent('pharmacy:before-navigate', { cancelable: true, detail: { resume } }));
  expect(leave()).toBe(false);
  await user.click(await screen.findByRole('button', { name: 'متابعة التعديل' }));
  expect(resume).not.toHaveBeenCalled();
  expect(leave()).toBe(false);
  await user.click(await screen.findByRole('button', { name: 'تجاهل التغييرات' }));
  await waitFor(() => expect(resume).toHaveBeenCalledOnce());
});

it('shows the server stock shortage with the item name and quantity', () => {
  const text = 'المخزون غير كافٍ من «فيتامين د»: المتاح 28 زجاجة والمطلوب 500 زجاجة.';
  expect(message(new PlatformApiError(text, { status: 409, code: 'INSUFFICIENT_STOCK' }))).toBe(text);
  expect(message(new PlatformApiError('INSUFFICIENT_STOCK', { status: 409, code: 'INSUFFICIENT_STOCK' })))
    .toBe('لا يتوفر مخزون صالح يكفي لترحيل البيع.');
});
