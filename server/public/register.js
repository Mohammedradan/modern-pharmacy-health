import { createPlatformApi } from './platform-api.js';
import { normalizeYemeniPhone } from './customer-phone.js';

const $ = selector => document.querySelector(selector);
const api = createPlatformApi();
const form = $('#register-form');
const submit = form.querySelector('[type="submit"]');
const message = $('#message');
const nextStep = $('#next-step');

function show(text, error = false) {
  message.textContent = text;
  message.className = error ? 'auth-error' : 'form-feedback';
}
async function loadBranches() {
  const result = await api.request('/storefront/branches');
  const select = $('#branch-id');
  select.replaceChildren(new Option('اختر الفرع', ''));
  for (const branch of result.branches || []) select.add(new Option(branch.name, branch.id));
  if (!select.options.length || select.options.length === 1) {
    show('لا توجد فروع متاحة للتسجيل حالياً. يرجى التواصل مع الصيدلية.', true);
    submit.disabled = true;
  }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const data = Object.fromEntries(new FormData(form));
  const phone = normalizeYemeniPhone(data.phone);
  if (!phone) return show('أدخل رقم هاتف يمني صحيحاً، مثل 77xxxxxxx أو +96777xxxxxxx.', true);
  if (data.password.length < 8) return show('كلمة المرور يجب ألا تقل عن 8 أحرف.', true);
  if (data.password !== data.passwordConfirm) return show('كلمتا المرور غير متطابقتين.', true);
  submit.disabled = true;
  show('');
  nextStep.hidden = true;
  try {
    const result = await api.request('/auth/register', { method: 'POST', body: {
      displayName: data.displayName.trim(), phone, password: data.password, branchId: data.branchId
    }});
    if (result?.approvalRequired || result?.registrationStatus === 'pending') {
      show('تم استلام طلب التسجيل بنجاح. حسابك الآن بانتظار موافقة إدارة الصيدلية، ولن تتمكن من تسجيل الدخول قبل الموافقة.');
      nextStep.textContent = 'بعد مراجعة الطلب والموافقة عليه، يمكنك تسجيل الدخول برقم هاتفك وكلمة المرور التي أنشأتها.';
      nextStep.hidden = false;
      form.hidden = true;
      return;
    }
    if (result?.authenticated) {
      show('تم إنشاء حسابك وتفعيله بنجاح. يمكنك الآن متابعة المتجر.');
      nextStep.textContent = 'سيتم نقلك إلى المتجر.';
      nextStep.hidden = false;
      form.hidden = true;
      window.location.replace('/storefront.html');
      return;
    }
    show('تم إرسال طلبك. تحقق من حالة الحساب مع إدارة الصيدلية.');
    form.hidden = true;
  } catch (error) {
    if (error.status === 403 || error.code === 'REGISTRATION_DISABLED') {
      show('التسجيل الذاتي متوقف حالياً من إدارة الصيدلية. يرجى التواصل مع الفرع لإنشاء حساب.', true);
    } else if (error.status === 409) {
      show('يوجد حساب مسجل مسبقاً بهذا الرقم. جرّب تسجيل الدخول أو تواصل مع الصيدلية.', true);
    } else if (error.status === 429) {
      show('تم تجاوز عدد محاولات التسجيل المسموح. يرجى الانتظار ثم المحاولة مجدداً.', true);
    } else {
      show(error.message || 'تعذر إنشاء الحساب. تحقق من البيانات وحاول مجدداً.', true);
    }
    submit.disabled = false;
  }
});
loadBranches().catch(error => {
  show(error.message || 'تعذر تحميل فروع الصيدلية. حاول تحديث الصفحة.', true);
  submit.disabled = true;
});
document.querySelector('main').hidden = false;
