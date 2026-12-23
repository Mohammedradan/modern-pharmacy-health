import { mountDock } from './care-nav.js';
import { createPlatformApi } from './platform-api.js';
import { mountAdminNavigation } from './admin-shell.js';
import {
  authPath, dashboard, destinationFor, pagePath, pagesFor, preparePage, roleLabel, sessionUser
} from './platform-session.js';

let leaving = false;
function goToLogin(rememberPage = true) {
  if (leaving) return;
  leaving = true;
  const { pathname, search, hash } = window.location;
  document.body.hidden = true;
  window.location.replace(authPath('/login.html', rememberPage ? pathname + search + hash : ''));
}

// Only protected pages redirect on expiry. A failed login is handled by the login form.
export const api = createPlatformApi({ onUnauthorized: () => goToLogin() });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

let actionDialogSequence = 0;

/**
 * Reusable in-app confirmation / reason dialog. Uses the native dialog element
 * for focus management and Escape handling, while keeping all text as text nodes.
 */
function actionDialog({ mode, title, message, confirmLabel, cancelLabel, placeholder, minLength = 0, maxLength = 1000, destructive = false }) {
  return new Promise(resolve => {
    const previousFocus = document.activeElement;
    const dialog = element('dialog', 'form-dialog action-dialog');
    if (destructive) dialog.setAttribute('role', 'alertdialog');
    const form = element('form');
    form.noValidate = true;
    const titleId = 'action-dialog-title-' + (++actionDialogSequence);
    const heading = element('h2', '', title);
    heading.id = titleId;
    dialog.setAttribute('aria-labelledby', titleId);
    form.append(heading, element('p', 'dialog-copy', message));

    let field = null;
    let feedback = null;
    if (mode === 'prompt') {
      field = element('textarea', 'action-dialog-input');
      field.rows = 4;
      field.maxLength = maxLength;
      field.placeholder = placeholder || '';
      field.setAttribute('aria-label', title);
      field.setAttribute('aria-describedby', 'action-dialog-feedback-' + actionDialogSequence);
      feedback = element('p', 'form-feedback');
      feedback.id = 'action-dialog-feedback-' + actionDialogSequence;
      feedback.setAttribute('role', 'alert');
      form.append(field, feedback);
    }

    const actions = element('div', 'dialog-actions');
    const cancel = element('button', 'secondary', cancelLabel || 'إلغاء');
    cancel.type = 'button';
    const submit = element('button', destructive ? 'danger' : 'primary', confirmLabel || (mode === 'prompt' ? 'حفظ' : 'متابعة'));
    submit.type = 'submit';
    actions.append(submit, cancel);
    form.append(actions);
    dialog.append(form);
    document.body.append(dialog);

    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(value);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
    cancel.addEventListener('click', () => finish(mode === 'confirm' ? false : null));
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      finish(mode === 'confirm' ? false : null);
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) finish(mode === 'confirm' ? false : null);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (mode === 'confirm') {
        finish(true);
        return;
      }
      const value = field.value.trim();
      if (value.length < minLength) {
        feedback.textContent = minLength
          ? 'يرجى إدخال ' + minLength + ' أحرف على الأقل.'
          : 'يرجى إدخال قيمة صحيحة.';
        field.focus();
        return;
      }
      finish(value);
    });

    dialog.showModal();
    // An accidental Enter must never run a destructive action.
    (field || (destructive ? cancel : submit)).focus();
  });
}

export function confirmDialog(message, options = {}) {
  return actionDialog({
    mode: 'confirm',
    title: options.title || 'تأكيد الإجراء',
    message,
    confirmLabel: options.confirmLabel || 'متابعة',
    cancelLabel: options.cancelLabel || 'إلغاء',
    destructive: options.destructive === true
  });
}

export function promptDialog(message, options = {}) {
  return actionDialog({
    mode: 'prompt',
    title: options.title || 'إدخال السبب',
    message,
    confirmLabel: options.confirmLabel || 'حفظ',
    cancelLabel: options.cancelLabel || 'إلغاء',
    placeholder: options.placeholder || '',
    minLength: options.minLength ?? 1,
    maxLength: options.maxLength ?? 1000
  });
}

export function currencyName(code) {
  return ({ YER: 'ريال يمني', SAR: 'ريال سعودي', USD: 'دولار أمريكي' })[code] || code || '';
}

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '/icons.svg#' + name);
  svg.append(use);
  return svg;
}

function brand(path) {
  const link = element('a', 'app-brand');
  link.href = path;
  const mark = element('img');
  mark.src = '/pharmacy.svg';
  mark.alt = '';
  const name = element('span', '', 'الصيدلية الحديثة');
  name.append(element('small', '', 'MODERN PHARMACY'));
  link.append(mark, name);
  return link;
}

export function openPasswordDialog() {
  let dialog = document.querySelector('#account-password-dialog');
  if (!dialog) {
    dialog = element('dialog', 'password-dialog'); dialog.id = 'account-password-dialog';
    const form = element('form'); form.method = 'dialog';
    form.append(element('h2', '', 'تغيير كلمة المرور'), element('p', 'muted', 'اختر كلمة مرور جديدة لا تقل عن 12 حرفاً. ستُنهى الجلسات الأخرى لحماية حسابك.'));
    for (const [name, label, autocomplete] of [['currentPassword','كلمة المرور الحالية','current-password'],['password','كلمة المرور الجديدة','new-password'],['confirmPassword','تأكيد كلمة المرور الجديدة','new-password']]) {
      const wrap = element('label', '', label), input = element('input'); input.name = name; input.type = 'password'; input.autocomplete = autocomplete; input.required = true; if (name !== 'currentPassword') input.minLength = 12; wrap.append(input); form.append(wrap);
    }
    const note = element('p','form-feedback'); note.setAttribute('role','status');
    const actions = element('div','dialog-actions'); const submit=element('button','primary','حفظ كلمة المرور');submit.type='submit'; const cancel=element('button','secondary','إلغاء');cancel.type='button';cancel.addEventListener('click',()=>dialog.close()); actions.append(submit,cancel); form.append(note,actions);
    form.addEventListener('submit',async event=>{event.preventDefault();const values=new FormData(form),password=values.get('password');if(password!==values.get('confirmPassword')){note.textContent='كلمتا المرور غير متطابقتين.';return;}submit.disabled=true;note.textContent='';try{await api.request('/auth/password',{method:'POST',body:{currentPassword:values.get('currentPassword'),password}});note.textContent='تم تحديث كلمة المرور. يرجى تسجيل الدخول مجدداً.';setTimeout(()=>location.replace('/login.html'),700);}catch(error){note.textContent=error.message||'تعذر تغيير كلمة المرور.';submit.disabled=false;}});
    dialog.append(form); document.body.append(dialog);
  }
  dialog.showModal(); dialog.querySelector('input').focus();
}

function account(user) {
  const footer = element('div', 'sidebar-account');
  const profile = element('div', 'profile');
  const avatar = element('span', 'avatar');
  avatar.append(icon('user'));
  const identity = element('div');
  identity.append(element('bdi', '', user.display_name || user.phone || user.email),
    element('small', '', roleLabel(user)));
  profile.append(avatar, identity);
  const errorBox = element('p', 'logout-error');
  errorBox.setAttribute('role', 'alert');
  const logout = element('button', 'logout');
  logout.type = 'button';
  logout.append(icon('logout'), 'تسجيل الخروج');
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    logout.setAttribute('aria-busy', 'true');
    errorBox.textContent = '';
    try {
      await api.logout();
      goToLogin(false);
    } catch (error) {
      errorBox.textContent = error.message || 'تعذّر تسجيل الخروج. حاول مجددًا.';
      logout.disabled = false;
      logout.removeAttribute('aria-busy');
    }
  });
  footer.append(profile);
  if (user.roles?.includes('customer')) {
    const settings = element('button', 'account-settings', 'حسابي · تغيير كلمة المرور'); settings.type = 'button';
    settings.addEventListener('click', () => openPasswordDialog()); footer.append(settings);
  }
  footer.append(logout, errorBox);
  return footer;
}

export function mountNavigation(user, pages, current) {
  const sidebar = element('aside', 'sidebar');
  const top = element('div', 'sidebar-top');
  const home = pages[0]?.path || '/';
  const close = element('button', 'close-nav');
  close.type = 'button';
  close.setAttribute('aria-label', 'إغلاق القائمة');
  close.append(icon('close'));
  top.append(brand(home), close);
  const nav = element('nav', 'sidebar-links');
  nav.setAttribute('aria-label', 'أقسام الصيدلية');
  for (const page of pages) {
    const link = element('a');
    link.href = page.path;
    link.append(icon(page.icon), page.label);
    if (page === current) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }
  if (user.roles?.includes('customer')) {
    const accountLink = element('a'); accountLink.href = '/storefront.html#view-account';
    accountLink.append(icon('user'), 'حسابي'); nav.append(accountLink);
    const orders = element('a'); orders.href = '/storefront.html#order-history'; orders.append(icon('orders'), 'طلباتي'); nav.append(orders);
    for (const [hash, label, glyph] of [
      ['view-addresses', 'عناويني المحفوظة', 'pin'], ['view-treatment', 'طلباتي العلاجية', 'chat']
    ]) {
      const link = element('a');
      link.href = '/storefront.html#' + hash;
      link.append(icon(glyph), label);
      nav.append(link);
    }
  }
  sidebar.append(top, nav, account(user));

  // The same sidebar becomes a modal drawer, including focus trapping and Escape.
  const drawer = element('dialog', 'nav-drawer');
  drawer.id = 'nav-drawer';
  drawer.setAttribute('aria-label', 'قائمة التنقل');
  const mobileBar = element('div', 'mobile-bar');
  const open = element('button', 'open-nav');
  open.type = 'button';
  open.setAttribute('aria-controls', drawer.id);
  open.setAttribute('aria-expanded', 'false');
  open.append(icon('menu'), 'القائمة');
  mountDock(pages, open, icon, user.roles?.includes('customer'));
  mobileBar.append(open, brand(home));
  open.addEventListener('click', () => {
    drawer.showModal();
    open.setAttribute('aria-expanded', 'true');
    document.body.classList.add('drawer-open');
  });
  close.addEventListener('click', () => drawer.close());
  sidebar.addEventListener('click', event => {
    if (event.target.closest('.sidebar-links a') && drawer.open) drawer.close();
  });
  drawer.addEventListener('click', event => {
    if (event.target === drawer) drawer.close();
  });
  drawer.addEventListener('close', () => {
    open.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('drawer-open');
  });
  document.body.classList.add('shell');
  document.body.prepend(mobileBar, drawer);
  const compact = window.matchMedia('(max-width: 991px)');
  function layout() {
    if (drawer.open) drawer.close();
    if (compact.matches) drawer.append(sidebar);
    else document.body.prepend(sidebar);
  }
  compact.addEventListener('change', layout);
  layout();
}

function showFailure(message) {
  const main = document.querySelector('main');
  const box = element('section', 'panel page-error');
  box.setAttribute('role', 'alert');
  const retry = element('button', 'secondary', 'إعادة المحاولة');
  retry.type = 'button';
  retry.addEventListener('click', () => window.location.reload());
  box.append(element('p', '', message), retry);
  main.replaceChildren(box);
  main.hidden = false;
}

export function redirectAfterLogout() {
  goToLogin(false);
}

/**
 * Boots a protected workspace. `{ shell: 'admin' }` renders the executive
 * admin shell (grouped sidebar + topbar with branch switcher); the default
 * shell keeps the classic single-list navigation used by customer screens.
 */
export async function startWorkspace(load, options = {}) {
  preparePage();
  let user;
  try {
    user = await sessionUser(api);
  } catch {
    showFailure('تعذّر التحقق من الجلسة. تحقق من الاتصال وأعد المحاولة.');
    return;
  }
  if (!user) return goToLogin();

  const pages = pagesFor(user);
  const current = pages.find(page => page.path === pagePath(window.location.pathname));
  if (!current && pages.length) {
    window.location.replace(destinationFor(user));
    return;
  }
  if (options.shell === 'admin') {
    mountAdminNavigation({
      user, pages, current, api, icon,
      openPasswordDialog, redirectAfterLogout
    });
  } else {
    mountNavigation(user, pages, current);
  }
  if (!current || (current === dashboard && pages.length === 1)) {
    showFailure('لا توجد أقسام متاحة لحسابك حالياً. راجع مسؤول الصيدلية للتحقق من دورك والفرع المرتبط بحسابك.');
    return;
  }
  const main = document.querySelector('main');
  // Hide unavailable panels before revealing the workspace. The API still enforces
  // permissions and resource scope on every read and command.
  for (const panel of main.querySelectorAll('[data-requires]')) {
    panel.hidden = !panel.dataset.requires.split(/\s+/).every(code => user.permissions.includes(code));
  }
  main.hidden = false;
  main.setAttribute('aria-busy', 'true');
  try {
    await load(user, pages);
  } catch (error) {
    // An unavailable resource or missing permission is not an expired session.
    if (!leaving) showFailure(error.message || 'تعذّر تحميل بيانات الصفحة.');
  } finally {
    main.removeAttribute('aria-busy');
  }
}
