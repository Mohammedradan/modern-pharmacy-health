import { createPlatformApi } from './platform-api.js';

const api = createPlatformApi();
const form = document.querySelector('#enroll-form');
const message = document.querySelector('#message');

function showMessage(text, isError = false) {
  message.textContent = text;
  message.className = 'message visible' + (isError ? ' error' : '');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const userId = document.querySelector('#user-id').value.trim();
  const enrollmentToken = document.querySelector('#enrollment-token').value.trim();
  const password = document.querySelector('#password').value;
  const passwordConfirm = document.querySelector('#password-confirm').value;
  const button = form.querySelector('button[type="submit"]');
  if (password.length < 12 || password.length > 1024) {
    showMessage('يجب أن تتكون كلمة المرور من 12 حرفاً على الأقل.', true);
    return;
  }
  if (password !== passwordConfirm) {
    showMessage('كلمتا المرور غير متطابقتين.', true);
    return;
  }
  button.disabled = true;
  try {
    await api.request('/auth/enroll', {
      method: 'POST',
      body: { userId, enrollmentToken, password }
    });
    form.reset();
    showMessage('تم تفعيل الحساب بنجاح. جارٍ نقلك إلى المتجر…');
    window.location.replace('/storefront.html');
  } catch (error) {
    showMessage(error.message || 'تعذر تفعيل الحساب. تحقق من الرمز وصلاحيته.', true);
  } finally {
    button.disabled = false;
  }
});
