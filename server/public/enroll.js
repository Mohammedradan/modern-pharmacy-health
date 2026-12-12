import { startAuthForm } from './auth-form.js';
const params = new URLSearchParams(location.search);
const userInput = document.querySelector('#user-id');
const phone = params.get('identifier');
if (phone) userInput.value = phone;
if (params.has('userId')) userInput.value = params.get('userId');
if (params.has('enrollmentToken')) document.querySelector('#enrollment-token').value = params.get('enrollmentToken');
startAuthForm((api, data) => {
  const password = data.get('password');
  if (password.length < 12 || password.length > 1024) throw new Error('يجب أن تتكون كلمة المرور من 12 حرفاً على الأقل.');
  if (password !== data.get('passwordConfirm')) throw new Error('كلمتا المرور غير متطابقتين.');
  const account = data.get('userId').trim();
  return api.request('/auth/enroll', { method: 'POST', body: {
    ...(account.startsWith('+') || /^\d{9,15}$/.test(account) ? { identifier: account } : { userId: account }),
    enrollmentToken: data.get('enrollmentToken').trim(), password
  } });
});
