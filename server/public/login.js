import { startAuthForm } from './auth-form.js';

const password = document.querySelector('#password');
const toggle = document.querySelector('#toggle-password');
toggle.addEventListener('click', () => {
  const reveal = password.type === 'password';
  password.type = reveal ? 'text' : 'password';
  toggle.setAttribute('aria-label', reveal ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
  toggle.querySelector('use').setAttribute('href', reveal ? '/icons.svg#eye-off' : '/icons.svg#eye');
});

startAuthForm((api, data) => api.login(data.get('identifier').trim(), data.get('password')));
