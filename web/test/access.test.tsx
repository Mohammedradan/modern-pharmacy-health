import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PlatformApiError } from '../../server/public/platform-api.js';
import { api } from '../src/lib/platform-api';
import Access from '../src/access/Access';
import { choices, command, destination, issue, submit, type Category } from '../src/access/model';
import { currentSession, invalidateSession } from '../src/lib/session-store';
vi.mock('../src/lib/platform-api', () => ({ api: { session: vi.fn(), request: vi.fn() } }));
// The access screen reads the session through the shared store so the boot
// answer is reused instead of re-fetched (see lib/session-store.ts).
vi.mock('../src/lib/session-store', () => ({
  currentSession: vi.fn(),
  invalidateSession: vi.fn(),
}));
const session = vi.mocked(currentSession),
  request = vi.mocked(api.request);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  history.replaceState(null, '', '/');
});
const customer: Category = {
  code: 'customer',
  kind: 'customer',
  nameAr: 'عميل',
  allowSelfRegistration: true,
  requiresAdminApproval: true,
  customFields: [],
};
const entity: Category = {
  ...customer,
  code: 'clinic',
  kind: 'entity',
  customFields: [{ key: 'count', label: 'عدد', required: true, type: 'number', maxLength: 3 }],
};
const guest = { authenticated: false },
  user = { id: 'demo', roles: ['customer'], permissions: ['customer.self.read'] };
// The session store hands the screen a user or `null`, not the raw payload.
const noSession = null;
function data(extra: Record<string, string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    ownerName: ' عميل تجريبي ',
    phone: '٠٧٧١٢٣٤٥٦٧',
    branchId: 'b',
    password: '12345678',
    passwordConfirm: '12345678',
    role: 'owner',
    ...extra,
  }))
    form.set(key, value);
  return form;
}
it('accepts only destinations of the session user, including the cart fragment', () => {
  const account = { authenticated: true, user };
  expect(destination(account, '/app/store#cart')).toBe('/app/store#cart');
  for (const path of ['https://example.test', '/app/settings', '/app/login', '//example.test'])
    expect(destination(account, path)).toBe('/app/store');
  expect(
    destination({ ...account, user: { ...user, entity: { categoryName: 'صيدلية' } } }, '/app/store'),
  ).toBe('/app/entity');
  expect(
    destination({ ...account, user: { ...user, roles: ['owner'], permissions: [] } }, '/app/store'),
  ).toBe('/app/dashboard');
  expect(() => destination({ authenticated: true }, '/app/store')).toThrow();
});
it('keeps password whitespace and normalizes Arabic phone digits without altering emails', () => {
  for (const [identifier, expected] of [
    [' ۷۷۱۲۳۴۵۶۷ ', '771234567'],
    ['demo١@example.org', 'demo١@example.org'],
  ])
    expect(command('login', data({ identifier, password: ' p ' })).body).toEqual({
      identifier: expected,
      password: ' p ',
    });
});
it('filters hidden categories and only submits allowed customer data', () => {
  expect(choices({ categories: [entity, customer, { ...entity, allowSelfRegistration: false }] })).toEqual([
    customer,
    entity,
  ]);
  expect(command('register', data(), customer)).toEqual({
    path: '/auth/register',
    body: {
      displayName: 'عميل تجريبي',
      phone: '+967771234567',
      email: null,
      branchId: 'b',
      password: '12345678',
    },
  });
  for (const bad of [
    { phone: 'abc771234567' },
    { branchId: '' },
    { passwordConfirm: 'different' },
    { email: 'bad' },
  ])
    expect(() => command('register', data(bad), customer)).toThrow();
});
it('checks entity fields, drops unrelated fields and keeps them separate from branch and credentials', () => {
  expect(command('register', data({ 'extra-count': '٣', 'extra-unknown': 'other' }), entity)).toEqual({
    path: '/auth/register-entity',
    body: {
      categoryCode: 'clinic',
      ownerName: 'عميل تجريبي',
      phone: '+967771234567',
      email: null,
      fields: { count: '3' },
      password: '12345678',
    },
  });
  for (const value of ['', '1234', '1.5'])
    expect(() => command('register', data({ 'extra-count': value }), entity)).toThrow();
});
it('enforces enrollment policy and distinguishes phone from internal ID', () => {
  const password = 'a'.repeat(12),
    enrollmentToken = 't'.repeat(32);
  expect(() => command('enroll', data({ account: 'demo', enrollmentToken }))).toThrow();
  for (const [account, key] of [
    ['771234567', 'identifier'],
    ['demo-id', 'userId'],
  ])
    expect(
      command('enroll', data({ account, password, passwordConfirm: password, enrollmentToken })).body,
    ).toEqual({ [key]: account, password, enrollmentToken });
});
it('uses fixed messages for throttling and conflicts, never raw server content', () => {
  for (const [status, text] of [
    [429, 'انتظر'],
    [409, 'الصيدلية'],
  ] as const) {
    const message = issue(new PlatformApiError('private', { status }), 'register');
    expect(message).toContain(text);
    expect(message).not.toContain('private');
  }
});
it('does not treat pending or malformed responses as an active session', async () => {
  request
    .mockResolvedValueOnce({ authenticated: false, approvalRequired: true, registrationStatus: 'pending' })
    .mockResolvedValueOnce({ user });
  expect(await submit('register', data(), customer)).toBe('pending');
  expect(await submit('register', data(), customer)).toBe('uncertain');
  expect(session).not.toHaveBeenCalled();
});
it('blocks the form on a failed session check and retries only the read', async () => {
  session.mockRejectedValueOnce(Error()).mockResolvedValueOnce(noSession);
  render(<Access mode="login" />);
  await screen.findByRole('alert');
  expect(document.querySelector('form')).toBeNull();
  fireEvent.click(screen.getByText('إعادة المحاولة'));
  await screen.findByLabelText('كلمة المرور');
  expect(request).not.toHaveBeenCalled();
});
it('does not trust POST identity when no session was set', async () => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  session.mockResolvedValue(noSession);
  request.mockResolvedValueOnce({ authenticated: true, user });
  render(<Access mode="login" />);
  fireEvent.change(await screen.findByLabelText('رقم الهاتف أو البريد الإلكتروني'), {
    target: { value: 'demo' },
  });
  fireEvent.change(screen.getByLabelText('كلمة المرور'), { target: { value: 'test' } });
  fireEvent.submit(document.querySelector('form')!);
  await screen.findByText('تعذّر تأكيد الجلسة');
  expect(session).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(1);
  expect(document.querySelector('form')).toBeNull();
});
it('scrubs enrollment link, prevents double submit and never replays after transport failure', async () => {
  const token = 'x'.repeat(32);
  history.replaceState(null, '', '/app/enroll?returnTo=%2Fapp%2Fstore#userId=demo&enrollmentToken=' + token);
  session.mockResolvedValue(noSession);
  request.mockRejectedValueOnce(Error());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(<Access mode="enroll" />);
  await screen.findByLabelText('رمز التفعيل');
  expect(location.hash).toBe('');
  for (const label of ['كلمة المرور الجديدة', 'تأكيد كلمة المرور'])
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'a'.repeat(12) } });
  const form = document.querySelector('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await screen.findByText('تعذّر تأكيد الجلسة');
  expect(request).toHaveBeenCalledTimes(1);
  expect(document.querySelector('form')).toBeNull();
  expect(screen.getByText('العودة إلى تسجيل الدخول').getAttribute('href')).toBe(
    '/app/login?returnTo=%2Fapp%2Fstore',
  );
});
