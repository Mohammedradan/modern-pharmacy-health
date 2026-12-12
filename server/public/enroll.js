import { startAuthForm } from './auth-form.js';

startAuthForm((api, data) => {
  const password = data.get('password');
  if (password.length < 12 || password.length > 1024) {
    throw new Error('يجب أن تتكون كلمة المرور من 12 حرفاً على الأقل.');
  }
  if (password !== data.get('passwordConfirm')) throw new Error('كلمتا المرور غير متطابقتين.');
  return api.request('/auth/enroll', {
    method: 'POST',
    body: {
      userId: data.get('userId').trim(),
      enrollmentToken: data.get('enrollmentToken').trim(),
      password
    }
  });
});
