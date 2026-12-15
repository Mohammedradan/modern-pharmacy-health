import { mountDock, workspaceSearch } from './care-nav.js';
// Executive app shell for every staff workspace: a grouped, collapsible
// sidebar on desktop (slide-over drawer on mobile) plus a topbar carrying the
// breadcrumb, the interactive active-branch switcher, permission-aware quick
// actions and the account menu. Presentation only — every control talks to a
// real API through the injected platform client.

const NAV_GROUPS = [
  {
    id: 'overview',
    label: 'لوحة القيادة',
    icon: 'dashboard',
    paths: ['/admin.html', '/reports.html']
  },
  {
    id: 'operations',
    label: 'التشغيل اليومي',
    icon: 'orders',
    paths: ['/pos.html', '/operations.html', '/prescriptions.html', '/courier.html', '/staff-support.html']
  },
  {
    id: 'supply',
    label: 'المخزون والتوريد',
    icon: 'inventory',
    paths: ['/catalog-browser.html', '/inventory.html', '/purchasing.html', '/receiving.html']
  },
  {
    id: 'management',
    label: 'الإدارة والتحكم',
    icon: 'settings',
    paths: [
      '/staff-admin.html', '/branches-admin.html', '/entities-admin.html', '/categories-admin.html',
      '/publishing-admin.html', '/customer-account-admin.html', '/settings-admin.html', '/audit-logs.html'
    ]
  }
];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function brand(path) {
  const link = element('a', 'app-brand');
  link.href = path;
  const mark = document.createElement('img');
  mark.src = '/pharmacy.svg';
  mark.alt = '';
  const name = element('span', '', 'الصيدلية الحديثة');
  name.append(element('small', '', 'MODERN PHARMACY'));
  link.append(mark, name);
  return link;
}

function actionIcon(iconName) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `/icons.svg#${iconName}`);
  svg.append(use);
  return svg;
}

function quickAction({ label, href, iconName, onClick }) {
  const node = element(href ? 'a' : 'button', 'ghost topbar-action');
  if (!href) node.type = 'button';
  else node.href = href;
  if (iconName) node.append(actionIcon(iconName));
  node.append(label);
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

async function loadBranchContext(api) {
  try {
    return await api.request('/admin/branch-context');
  } catch {
    return null;
  }
}

function buildBranchSwitcher(api, context, onSwitched) {
  const wrap = element('label', 'branch-switcher');
  wrap.setAttribute('for', 'active-branch-switcher');
  wrap.append(element('span', 'branch-switcher-label', 'الفرع النشط'));
  const select = element('select');
  select.id = 'active-branch-switcher';
  select.setAttribute('aria-label', 'الفرع النشط');
  // Compact phones hide the visible label; keep it close to the control so the
  // select still reads as the active branch.
  select.title = 'الفرع النشط';
  // Phones only have ~200px for the select, so the branch code suffix is
  // dropped there (a native select cannot wrap or ellipsize its own text).
  const compactLabel = window.matchMedia('(max-width: 768px)');
  const optionLabel = branch => compactLabel.matches ? branch.name : `${branch.name} — ${branch.code}`;
  for (const branch of context.branches) {
    const option = document.createElement('option');
    option.value = branch.id;
    option.textContent = optionLabel(branch);
    option.selected = branch.id === context.activeBranchId;
    select.append(option);
  }
  const relabel = () => {
    context.branches.forEach((branch, index) => {
      if (select.options[index]) select.options[index].textContent = optionLabel(branch);
    });
  };
  compactLabel.addEventListener('change', relabel);
  if (!context.branches.some(branch => branch.id === context.activeBranchId) && context.branches[0]) {
    select.value = context.branches[0].id;
  }
  select.addEventListener('change', async () => {
    select.disabled = true;
    try {
      await api.request('/admin/branch-context', {
        method: 'PATCH', body: { branchId: select.value }
      });
      onSwitched();
    } catch (error) {
      select.disabled = false;
      select.value = context.activeBranchId;
      window.dispatchEvent(new CustomEvent('admin-shell-message', {
        detail: error.message || 'تعذر تغيير الفرع النشط.'
      }));
    }
  });
  wrap.append(select);
  return wrap;
}

function buildAccountMenu(user, { openPasswordDialog, redirectAfterLogout, api, icon }) {
  const menu = element('details', 'account-menu');
  const summary = element('summary', 'account-summary');
  const avatar = element('span', 'avatar');
  avatar.append(icon('user'));
  const who = element('span', 'account-who');
  who.append(
    element('bdi', '', user.display_name || user.phone || user.email || 'حساب المستخدم'),
    element('small', '', roleText(user))
  );
  summary.append(avatar, who, icon('chevron'));

  const panel = element('div', 'account-panel');
  const password = element('button', 'ghost', 'تغيير كلمة المرور');
  password.type = 'button';
  password.addEventListener('click', () => {
    menu.open = false;
    openPasswordDialog();
  });
  const logout = element('button', 'ghost account-logout', 'تسجيل الخروج');
  logout.type = 'button';
  const errorBox = element('p', 'logout-error');
  errorBox.setAttribute('role', 'alert');
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    logout.setAttribute('aria-busy', 'true');
    errorBox.textContent = '';
    try {
      await api.logout();
      redirectAfterLogout();
    } catch (error) {
      errorBox.textContent = error.message || 'تعذّر تسجيل الخروج. حاول مجددًا.';
      logout.disabled = false;
      logout.removeAttribute('aria-busy');
    }
  });
  panel.append(password, logout, errorBox);
  menu.append(summary, panel);
  return menu;
}

function roleText(user) {
  const labels = {
    owner: 'مالك الصيدلية', branch_manager: 'مدير الفرع', pharmacist: 'صيدلي',
    cashier: 'أمين الصندوق', inventory_officer: 'مسؤول المخزون', accountant: 'محاسب',
    courier: 'مندوب توصيل', support_agent: 'موظف الدعم', customer: 'عميل'
  };
  const roles = (user.roles || []).map(role => labels[role]).filter(Boolean);
  return roles.join('، ') || 'حساب مستخدم';
}

function buildSidebar({ user, pages, current, api, icon, openPasswordDialog, redirectAfterLogout }) {
  const available = new Set(pages.map(page => page.path));
  const home = pages[0]?.path || '/admin.html';

  const sidebar = element('aside', 'sidebar admin-sidebar');
  const top = element('div', 'sidebar-top');
  const collapse = element('button', 'collapse-nav ghost');
  collapse.type = 'button';
  collapse.setAttribute('aria-label', 'طي أو توسيع القائمة');
  collapse.setAttribute('aria-expanded', 'true');
  collapse.append(icon('menu'));
  collapse.addEventListener('click', () => {
    const collapsed = document.body.classList.toggle('compact-nav');
    collapse.setAttribute('aria-expanded', String(!collapsed));
  });
  const close = element('button', 'close-nav');
  close.type = 'button';
  close.setAttribute('aria-label', 'إغلاق القائمة');
  close.append(icon('close'));
  top.append(brand(home), collapse, close);

  const nav = element('nav', 'sidebar-links admin-nav');
  nav.setAttribute('aria-label', 'أقسام الإدارة');
  for (const group of NAV_GROUPS) {
    const paths = group.paths.filter(path => available.has(path));
    if (!paths.length) continue;
    const section = element('section', 'nav-group');
    section.append(element('h2', 'nav-group-title', group.label));
    for (const path of paths) {
      const page = pages.find(candidate => candidate.path === path);
      if (!page) continue;
      const link = element('a');
      link.href = page.path;
      link.append(icon(page.icon || group.icon), page.label);
      if (page === current) link.setAttribute('aria-current', 'page');
      section.append(link);
    }
    nav.append(section);
  }

  const account = element('div', 'sidebar-account');
  const profile = element('div', 'profile');
  const avatar = element('span', 'avatar');
  avatar.append(icon('user'));
  const identity = element('div');
  identity.append(
    element('bdi', '', user.display_name || user.phone || user.email || 'حساب المستخدم'),
    element('small', '', roleText(user))
  );
  profile.append(avatar, identity);
  const logout = element('button', 'logout');
  logout.type = 'button';
  logout.append(icon('logout'), 'تسجيل الخروج');
  const errorBox = element('p', 'logout-error');
  errorBox.setAttribute('role', 'alert');
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    logout.setAttribute('aria-busy', 'true');
    errorBox.textContent = '';
    try {
      await api.logout();
      redirectAfterLogout();
    } catch (error) {
      errorBox.textContent = error.message || 'تعذّر تسجيل الخروج. حاول مجددًا.';
      logout.disabled = false;
      logout.removeAttribute('aria-busy');
    }
  });
  account.append(profile, logout, errorBox);

  sidebar.append(top, nav, account);
  return { sidebar, close };
}

function buildTopbar({ user, pages, current, api, icon, openPasswordDialog, redirectAfterLogout }) {
  const permissions = new Set(user.permissions || []);
  const topbar = element('header', 'topbar admin-topbar');

  const breadcrumb = element('nav', 'breadcrumb');
  breadcrumb.setAttribute('aria-label', 'مسار الصفحة');
  const home = element('a', 'crumb', 'لوحة الإدارة');
  home.href = '/admin.html';
  breadcrumb.append(home);
  if (current && current.path !== '/admin.html') {
    breadcrumb.append(element('span', 'crumb-sep', '‹'));
    breadcrumb.append(element('span', 'crumb current', current.label));
  } else {
    breadcrumb.append(element('span', 'crumb-sep', '‹'));
    breadcrumb.append(element('span', 'crumb current', 'الرئيسية'));
  }

  const actions = element('div', 'topbar-actions');
  if (permissions.has('catalog.product.manage')) {
    actions.append(quickAction({ label: 'إضافة صنف', iconName: 'plus', href: '/catalog-browser.html#product-create-form' }));
  }
  if (permissions.has('orders.read')) {
    actions.append(quickAction({ label: 'مراجعة الطلبات', iconName: 'orders', href: '/operations.html?status=submitted' }));
  }
  const search = workspaceSearch(pages, icon);
  const alerts = element('a', 'alert-link');
  alerts.href = '/admin.html#alerts-panel';
  alerts.setAttribute('aria-label', 'تنبيهات التشغيل');
  alerts.append(icon('bell'));
  topbar.append(breadcrumb, search, actions);
  if (permissions.has('orders.read') || permissions.has('inventory.read')) topbar.append(alerts);
  topbar.append(buildAccountMenu(user, { openPasswordDialog, redirectAfterLogout, api, icon }));

  // Branch switcher is appended asynchronously so a slow API never blocks the shell.
  const holder = element('div', 'branch-switcher-holder');
  holder.hidden = true;
  topbar.insertBefore(holder, actions);
  loadBranchContext(api).then(context => {
    if (!context || !context.branches?.length) return;
    holder.hidden = false;
    holder.append(buildBranchSwitcher(api, context, () => window.location.reload()));
  }).catch(() => {});

  return topbar;
}

/**
 * Mounts the executive shell around an already-authorized workspace page.
 * Called by startWorkspace({ shell:'admin'}) after the session check.
 */
export function mountAdminNavigation({ user, pages, current, api, icon, openPasswordDialog, redirectAfterLogout }) {
  const deps = { user, pages, current, api, icon, openPasswordDialog, redirectAfterLogout };
  const { sidebar, close } = buildSidebar(deps);
  const topbar = buildTopbar(deps);
  const main = document.querySelector('main');

  document.body.dataset.shell = 'admin';
  document.body.classList.add('shell', 'admin-shell');

  // Mobile: the sidebar becomes a modal slide-over drawer with focus trapping.
  const drawer = element('dialog', 'nav-drawer');
  drawer.id = 'nav-drawer';
  drawer.setAttribute('aria-label', 'قائمة الإدارة');
  const mobileBar = element('div', 'mobile-bar');
  const open = element('button', 'open-nav');
  open.type = 'button';
  open.setAttribute('aria-controls', drawer.id);
  open.setAttribute('aria-expanded', 'false');
  open.append(icon('menu'), 'القائمة');
  mountDock(pages, open, icon);
  mobileBar.append(open, brand(pages[0]?.path || '/admin.html'));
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
  drawer.append(sidebar);

  const search = topbar.querySelector('.workspace-search');
  const alerts = topbar.querySelector('.alert-link');
  const compact = window.matchMedia('(max-width: 1024px)');
  function layout() {
    if (drawer.open) drawer.close();
    if (compact.matches) {
      drawer.append(sidebar);
      // Android APKs already render a native toolbar; keep the web search in
      // the admin topbar to avoid stacking a second web toolbar above the dock.
      if (!document.documentElement.classList.contains('in-app')) {
        mobileBar.append(search);
        if (alerts) mobileBar.append(alerts);
      }
    } else {
      document.body.prepend(sidebar);
      topbar.querySelector('.breadcrumb').after(search);
      if (alerts) topbar.querySelector('.topbar-actions').after(alerts);
    }
  }
  compact.addEventListener('change', layout);

  document.body.prepend(mobileBar, drawer);
  if (main) document.body.insertBefore(topbar, main);
  else document.body.append(topbar);
  layout();

  // Shell-level notices (e.g. a rejected branch switch) surface as a toast.
  window.addEventListener('admin-shell-message', event => {
    let toast = document.querySelector('.admin-shell-message');
    if (!toast) {
      toast = element('p', 'admin-shell-message');
      toast.setAttribute('role', 'alert');
      document.body.append(toast);
    }
    toast.textContent = String(event.detail || '');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => toast.remove(), 4200);
  });
}
