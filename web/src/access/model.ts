import { z } from 'zod';
import { api } from '../lib/platform-api';
import { isApiError, isRecord } from '../lib/errors';
import type { PlatformRequestOptions } from '../lib/api-client';
import { normalizeYemeniPhone } from '../lib/phone';
import { destinationFor, safeReturnTo } from '../lib/session';
import { currentSession, invalidateSession } from '../lib/session-store';
import { registrationOutcomeViewSchema, sessionIdentitySchema } from '../contracts/auth';

export type Mode = 'login' | 'register' | 'enroll';
const id = z.string().min(1);
const field = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  label: id,
  type: z.enum(['text', 'number', 'date']),
  maxLength: z.int().min(1).max(500),
  required: z.boolean(),
});
const category = z
  .object({
    code: id,
    nameAr: id,
    kind: z.enum(['customer', 'entity']),
    description: z.string().nullish(),
    allowSelfRegistration: z.boolean(),
    requiresAdminApproval: z.boolean(),
    customFields: z.array(field),
  })
  .refine((c) => (c.kind === 'customer') === (c.code === 'customer'));
export type Category = z.infer<typeof category>;
export const branches = z.object({ branches: z.array(z.object({ id, name: id })) });
export function choices(raw: unknown) {
  return z
    .object({ categories: z.array(category) })
    .parse(raw)
    .categories.filter((c) => c.allowSelfRegistration)
    .sort((a, b) => Number(b.kind === 'customer') - Number(a.kind === 'customer'));
}
// Only the session endpoint determines access; neither category metadata nor a POST selects a route.
export function destination(raw: unknown, target: string) {
  const result = sessionIdentitySchema.parse(raw);
  if (!result.authenticated) return null;
  const path = destinationFor(result.user, safeReturnTo(target));
  if (path.startsWith('/app/')) return path;
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  const name = pathname.split('/').pop()?.split('.')[0] ?? '';
  const routes: Record<string, string> = {
    admin: '/app/dashboard', 'audit-logs': '/app/audit', 'branches-admin': '/app/branches',
    'catalog-browser': '/app/catalog', 'categories-admin': '/app/categories', courier: '/app/courier',
    'customer-account-admin': '/app/customers', 'customer-prescriptions': '/app/care',
    'customer-support': '/app/help', enroll: '/app/enroll', 'entities-admin': '/app/entities',
    'entity-portal': '/app/entity', index: '/app/store', inventory: '/app/inventory',
    login: '/app/login', operations: '/app/orders', pos: '/app/pos', prescriptions: '/app/review',
    'publishing-admin': '/app/publishing', purchasing: '/app/purchasing', receiving: '/app/receiving',
    register: '/app/register', reports: '/app/reports', 'settings-admin': '/app/settings',
    'staff-admin': '/app/staff', 'staff-support': '/app/support', storefront: '/app/store',
    'treatment-request': '/app/care',
  };
  return (routes[name] ?? pathname) + path.slice(pathname.length);
}
export async function resume(target: string) {
  // Reuses the boot answer when the guard just read the session, so arriving at
  // `/app/login` never issues a second `/api/v1/auth/session` call. `destination`
  // still receives the same `{ authenticated, user }` shape as the API payload.
  const user = await currentSession();
  return destination(user ? { authenticated: true, user } : { authenticated: false }, target);
}
export class Invalid extends Error {}
function ascii(value: string) {
  return value.replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) % 16));
}
const get = (data: FormData, key: string) => String(data.get(key) ?? '').trim();
function identifier(value: string) {
  return /^[+() .\d٠-٩۰-۹-]+$/.test(value) ? ascii(value) : value;
}
export function command(mode: Mode, data: FormData, selected?: Category) {
  const password = String(data.get('password') ?? '');
  if (mode === 'login') {
    const account = identifier(get(data, 'identifier'));
    if (!account || !password) throw new Invalid('أدخل رقم الهاتف أو البريد الإلكتروني وكلمة المرور.');
    return { path: '/auth/login', body: { identifier: account, password } };
  }
  const min = mode === 'enroll' ? 12 : 8;
  if (password.length < min || password.length > 1024)
    throw new Invalid(`اختر كلمة مرور من ${min} إلى 1024 حرفًا.`);
  if (password !== data.get('passwordConfirm')) throw new Invalid('كلمتا المرور غير متطابقتين.');
  if (mode === 'enroll') {
    const account = identifier(get(data, 'account')),
      enrollmentToken = get(data, 'enrollmentToken');
    if (!account || enrollmentToken.length < 32 || enrollmentToken.length > 128)
      throw new Invalid('تحقق من معرّف الحساب ورمز التفعيل.');
    const lookup =
      account.includes('@') || /^\+?[\d(). -]{9,}$/.test(account)
        ? { identifier: account }
        : { userId: account };
    return { path: '/auth/enroll', body: { ...lookup, enrollmentToken, password } };
  }
  if (!selected?.allowSelfRegistration) throw new Invalid('اختر نوع الحساب أولًا.');
  const ownerName = get(data, 'ownerName'),
    raw = get(data, 'phone'),
    email = get(data, 'email') || null;
  const phone = normalizeYemeniPhone(raw);
  if (ownerName.length < 2) throw new Invalid('أدخل الاسم الكامل.');
  if (!phone || !/^\+?[\d٠-٩۰-۹() .-]+$/.test(raw))
    throw new Invalid('أدخل رقم هاتف يمني صحيحًا مثل 77xxxxxxx.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Invalid('تحقق من البريد الإلكتروني.');
  if (selected.kind === 'customer') {
    const branchId = get(data, 'branchId');
    if (!branchId) throw new Invalid('اختر فرع الصيدلية.');
    return { path: '/auth/register', body: { displayName: ownerName, phone, email, password, branchId } };
  }
  const fields = Object.fromEntries(
    selected.customFields.map((f) => {
      let v = get(data, 'extra-' + f.key);
      if (f.type === 'number') v = ascii(v);
      if ((f.required && !v) || v.length > f.maxLength || (v && f.type === 'number' && !/^-?\d+$/.test(v)))
        throw new Invalid('تحقق من حقل «' + f.label + '».');
      return [f.key, v];
    }),
  );
  return {
    path: '/auth/register-entity',
    body: { ownerName, phone, email, password, fields, categoryCode: selected.code },
  };
}
export function issue(error: unknown, mode: Mode) {
  if (error instanceof Invalid) return error.message;
  if (isApiError(error)) {
    if (error.status === 429) return 'محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا.';
    if (error.code === 'REGISTRATION_DISABLED' || error.code === 'CATEGORY_DISABLED')
      return 'التسجيل متوقف حاليًا لهذه الفئة.';
    if (error.code === 'BRANCH_UNAVAILABLE') return 'الفرع غير متاح حاليًا. اختر فرعًا آخر.';
    if (error.status === 409)
      return 'تعذر إنشاء الحساب بهذه البيانات. جرّب تسجيل الدخول أو تواصل مع الصيدلية.';
    if (error.status === 401 && mode === 'login')
      return 'تعذّر تسجيل الدخول. تحقق من بيانات الحساب وحالة التفعيل.';
    if (error.status === 400 && mode === 'enroll')
      return 'تعذّر التفعيل. تحقق من بيانات الحساب وصلاحية الرمز.';
    if (error.status === 400) return 'تحقق من البيانات المطلوبة وحاول مجددًا.';
  }
  return 'تعذر إتمام الطلب. تحقق من الاتصال وحاول مجددًا.';
}
export async function submit(mode: Mode, data: FormData, selected?: Category) {
  const { path, body } = command(mode, data, selected);
  try {
    const opts: PlatformRequestOptions = { method: 'POST', body };
    const result = await api.request(path, opts);
    // The credentials just changed: the next session read must hit the network.
    invalidateSession();
    const outcome = registrationOutcomeViewSchema.safeParse(result);
    if (mode === 'register' && outcome.success && !outcome.data.authenticated) return 'pending';
    return outcome.success && outcome.data.authenticated ? 'verify' : 'uncertain';
  } catch (e) {
    if (isApiError(e) && e.status >= 400 && e.status < 500) throw e;
    // A lost response is not proof of failure. Do not retry a creation or one-time enrollment.
    return 'uncertain';
  }
}
