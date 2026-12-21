import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccountControls } from '../src/account';
import { loadWorkspace } from '../src/dashboard';

const api = vi.hoisted(() => ({ session: vi.fn(), request: vi.fn(), logout: vi.fn() }));
vi.mock('../../server/public/platform-api.js', async (original) => ({
  ...(await original()),
  createPlatformApi: () => api,
}));
const profile = {
  name: 'مدير',
  role: 'مالك',
  activeBranchId: 'a',
  branches: [
    { id: 'a', code: 'A', name: 'الأول' },
    { id: 'b', code: 'B', name: 'الثاني' },
  ],
};
const refresh = vi.fn();
beforeEach(() => {
  api.session.mockResolvedValue({
    authenticated: true,
    user: { display_name: 'مدير', roles: ['owner'], permissions: [] },
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function setup() {
  render(<AccountControls profile={profile} refresh={refresh} />);
  const dialog = document.querySelector('dialog')!;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  return userEvent.setup();
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
it('does not expose a summary from another branch and keeps the dashboard recoverable', async () => {
  const previousPath = location.pathname;
  history.replaceState(null, '', '/app/dashboard');
  try {
    api.request
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({ branchId: 'b', branchName: 'الثاني', asOf: '2026-01-01T00:00:00.000Z' })
      .mockResolvedValueOnce(profile);
    await expect(loadWorkspace()).resolves.toMatchObject({
      activeBranchId: 'a',
      data: null,
      summaryError: true,
    });
  } finally {
    history.replaceState(null, '', previousPath);
  }
});
it('permits branch selection before any summary when there is no default', async () => {
  api.request.mockResolvedValueOnce({ ...profile, activeBranchId: null });
  expect(await loadWorkspace()).toMatchObject({
    activeBranchId: null,
    data: null,
    branches: profile.branches,
  });
  expect(api.request).toHaveBeenCalledTimes(1);
});
it('only changes a new selection after confirmation and reloads the workspace', async () => {
  const user = setup();
  await user.click(button(/الفرع النشط/));
  expect(button('تفعيل الفرع').hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByText('الثاني'));
  expect(api.request).not.toHaveBeenCalled();
  api.request.mockResolvedValueOnce({ activeBranchId: 'b' });
  await user.click(button('تفعيل الفرع'));
  expect(api.request).toHaveBeenCalledWith('/admin/branch-context', {
    method: 'PATCH',
    body: { branchId: 'b' },
  });
  expect(refresh).toHaveBeenCalledOnce();
});
it('never repeats an unconfirmed switch and offers a fresh read', async () => {
  const user = setup();
  await user.click(button(/الفرع النشط/));
  await user.click(screen.getByText('الثاني'));
  api.request.mockResolvedValueOnce({ activeBranchId: 'a' });
  await user.click(button('تفعيل الفرع'));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(refresh).not.toHaveBeenCalled();
  await user.click(button('إعادة تحميل الفرع النشط'));
  expect(refresh).toHaveBeenCalledOnce();
  expect(api.request).toHaveBeenCalledOnce();
});
it('checks confirmation locally and clears form fields when a password change fails', async () => {
  const user = setup();
  await user.click(button('حسابي'));
  await user.click(button('تغيير كلمة المرور'));
  const fields = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=password]'));
  for (const [index, field] of fields.entries()) await user.type(field, `sample-value-${index}`);
  await user.click(button('حفظ التغيير'));
  expect(api.request).not.toHaveBeenCalled();
  await user.clear(fields[2]);
  await user.type(fields[2], fields[1].value);
  api.request.mockRejectedValueOnce(new Error('offline'));
  await user.click(button('حفظ التغيير'));
  expect(api.request).toHaveBeenCalledWith('/auth/password', {
    method: 'POST',
    body: { currentPassword: 'sample-value-0', password: 'sample-value-1' },
  });
  expect(fields.every((field) => field.value === '')).toBe(true);
});
it('keeps a direct sign-out action visible in the staff toolbar', async () => {
  const user = setup();
  await user.click(button('تسجيل الخروج مباشرة'));
  expect(screen.getByText('هل تريد تسجيل الخروج من هذا الجهاز؟')).toBeTruthy();
  await user.click(button('إلغاء'));
  expect(api.logout).not.toHaveBeenCalled();
});

it('cancels sign out and does not claim success on a failed logout', async () => {
  const user = setup();
  await user.click(button('حسابي'));
  await user.click(button('تسجيل الخروج'));
  await user.click(button('إلغاء'));
  expect(api.logout).not.toHaveBeenCalled();
  api.logout.mockRejectedValueOnce(new Error('offline'));
  await user.click(button('تسجيل الخروج'));
  await user.click(button('تسجيل الخروج'));
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(api.logout).toHaveBeenCalledOnce();
});
