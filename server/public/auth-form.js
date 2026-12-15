import { createPlatformApi } from './platform-api.js';
import { authPath, destinationFor, preparePage, safeReturnTo, sessionUser } from './platform-session.js';

// Login and one-time enrollment both start a cookie session. Never infer a role
// from the form, the URL or the response to the POST.
export async function startAuthForm(submit) {
  preparePage();
  const api = createPlatformApi();
  const returnTo = safeReturnTo(new URLSearchParams(location.search).get('returnTo'));
  const form = document.querySelector('form');
  const button = form.querySelector('button[type="submit"]');
  const message = document.querySelector('#message');
  const link = document.querySelector('#auth-link');
  link.href = authPath(link.pathname, returnTo);

  async function continueSession() {
    const user = await sessionUser(api);
    if (!user) return false;
    window.location.replace(destinationFor(user, returnTo));
    return true;
  }

  try {
    if (await continueSession()) return;
  } catch {
    message.textContent = 'تعذّر التحقق من الجلسة. تحقق من الاتصال وأعد المحاولة.';
    form.hidden = true;
    const retry = document.querySelector('#retry');
    retry.hidden = false;
    retry.addEventListener('click', () => window.location.reload());
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    message.textContent = '';
    try {
      await submit(api, new FormData(form));
    } catch (error) {
      message.textContent = error.message || 'تعذّر إكمال الطلب. حاول مجددًا.';
      button.disabled = false;
      button.removeAttribute('aria-busy');
      return;
    }
    form.reset();
    try {
      if (await continueSession()) return;
      message.textContent = 'لم يتم حفظ الجلسة. تأكد من السماح بملفات الارتباط ثم سجّل الدخول.';
    } catch {
      message.textContent = 'تعذّر التحقق من الجلسة بعد نجاح الطلب. تحقق من الاتصال ثم تابع.';
    }
    // The enrollment token may already have been consumed. Do not replay the POST.
    button.removeAttribute('aria-busy');
    form.hidden = true;
    link.href = authPath('/login.html', returnTo);
    link.textContent = 'متابعة تسجيل الدخول';
    link.parentElement.replaceChildren(link);
  });
  document.querySelector('main').hidden = false;
}
