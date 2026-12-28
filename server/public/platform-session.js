// One list for navigation, dashboard shortcuts and permitted post-login destinations.
export const dashboard = { path: '/admin.html', label: 'لوحة الإدارة', icon: 'dashboard' };
const staffPages = [
  { path: '/pos.html', label: 'المبيعات والكاشير', icon: 'cart',
    available: can => can('sales.sale.read'),
    description: 'نقطة البيع وسجل المبيعات والفواتير' },
  { path: '/operations.html', label: 'الطلبات والعمليات', icon: 'orders',
    available: can => can('orders.read'),
    description: 'مراجعة الطلبات وتجهيزها وتسليمها' },
  { path: '/inventory.html', label: 'المخزون', icon: 'inventory',
    available: can => can('inventory.read'),
    description: 'متابعة الأرصدة والدفعات وحركة المخزون' },
  { path: '/catalog-browser.html', label: 'دليل الأصناف', icon: 'catalog',
    available: can => can('catalog.product.read'),
    description: 'الأصناف والتصنيفات والوحدات والأسعار' },
  { path: '/purchasing.html', label: 'المشتريات', icon: 'purchasing',
    available: can => can('purchasing.invoice.read') || can('purchasing.payment.read') || can('purchasing.return.read'),
    description: 'الموردون والفواتير والدفعات والمردودات' },
  { path: '/receiving.html', label: 'الاستلام', icon: 'receiving',
    available: can => can('inventory.receipt.post') && can('catalog.product.read'),
    description: 'استلام البضائع وترحيل سندات الاستلام' },
  { path: '/prescriptions.html', label: 'الوصفات وطلبات العلاج', icon: 'prescription',
    available: can => can('prescriptions.read') || can('treatment_requests.read'),
    description: 'مراجعة الوصفات وطلبات العلاج والمحادثة مع المريض' },
  { path: '/customer-account-admin.html', label: 'حسابات العملاء', icon: 'customers',
    available: can => can('customers.account.link'),
    description: 'ربط حسابات العملاء وإصدار رموز التفعيل' },
  { path: '/staff-support.html', label: 'الدعم الفني', icon: 'support',
    available: can => can('support.manage') || can('prescriptions.read'),
    description: 'متابعة التذاكر والرد على استفسارات العملاء' },
  { path: '/courier.html', label: 'التوصيل', icon: 'courier',
    available: can => can('fulfillment.deliver.assigned'),
    description: 'متابعة مهام التوصيل المسندة إليك' },
  { path: '/reports.html', label: 'التقارير والتحليلات', icon: 'reports',
    available: can => can('reports.read'),
    description: 'مبيعات ومشتريات ومخزون ونشاط التوصيل' },
  { path: '/staff-admin.html', label: 'الموظفون والصلاحيات', icon: 'staff',
    available: can => can('users.read') || can('users.manage'),
    description: 'حسابات الموظفين والأدوار ومصفوفة الصلاحيات' },
  { path: '/branches-admin.html', label: 'الفروع', icon: 'branches',
    available: can => can('branches.manage'),
    description: 'إضافة وتعديل الفروع وتفعيلها وتعيين الافتراضي' },
  { path: '/settings-admin.html', label: 'إعدادات النظام', icon: 'settings',
    available: can => can('settings.manage'),
    description: 'بيانات الصيدلية والمتجر والمخزون والتشغيل' },
  { path: '/audit-logs.html', label: 'سجل الرقابة', icon: 'audit',
    available: can => can('audit.read'),
    description: 'كل العمليات الحساسة مع الممثل والوقت والتفاصيل' },
  { path: '/categories-admin.html', label: 'الفئات والجهات', icon: 'branches',
    available: can => can('categories.manage'),
    description: 'إدارة فئات الحسابات والجهات ومتطلبات التسجيل' },
  { path: '/publishing-admin.html', label: 'العروض والنشر', icon: 'reports',
    available: can => can('offers.publish'),
    description: 'اعتماد العروض وتنظيم ظهورها على الموقع والتطبيقات' },
  { path: '/entities-admin.html', label: 'طلبات الجهات', icon: 'customers',
    available: can => can('entities.manage'),
    description: 'اعتماد الجهات والتحكم بحالة حساباتها' }
];
const customerPages = [
  { path: '/storefront.html', label: 'المتجر', icon: 'store' },
  { path: '/treatment-request.html', label: 'طلب علاج واستشارة', icon: 'chat' },
  { path: '/customer-prescriptions.html', label: 'وصفاتي الطبية', icon: 'prescription' },
  { path: '/customer-support.html', label: 'الدعم وخدمة العملاء', icon: 'support' }
];

const roleLabels = {
  owner: 'مالك الصيدلية', branch_manager: 'مدير الفرع', pharmacist: 'صيدلي',
  cashier: 'أمين الصندوق', inventory_officer: 'مسؤول المخزون', accountant: 'محاسب',
  courier: 'مندوب توصيل', support_agent: 'موظف الدعم', customer: 'عميل'
};

export function roleLabel(user) {
  if (user.entity) return `جهة · ${user.entity.categoryName || 'جهة'}`;
  return Object.keys(roleLabels).filter(role => user.roles?.includes(role))
    .map(role => roleLabels[role]).join('، ') || 'حساب مستخدم';
}

export function pagesFor(user) {
  if (user.entity) {
    const page = { path: '/entity-portal.html', label: user.entity.categoryName || 'بوابة الجهة', icon: 'building', entity: true };
    return [page];
  }
  const roles = new Set(user.roles);
  const permissions = new Set(user.permissions);
  const pages = [];
  if (Object.keys(roleLabels).some(role => role !== 'customer' && roles.has(role))) {
    const can = permission => permissions.has(permission);
    pages.push(dashboard, ...staffPages.filter(page => page.available(can)));
  }
  if (roles.has('customer') && permissions.has('customer.self.read')) pages.push(...customerPages);
  // A staff account that also holds a verified customer link (pharmacist buying for
  // their own household) can reach the treatment-request screen as well.
  if (!roles.has('customer') && permissions.has('customer.self.read')) {
    pages.push(customerPages.find(page => page.path === '/treatment-request.html'));
  }
  return pages;
}

export function staffPortalAvailable(user) {
  return pagesFor(user).includes(dashboard);
}

export function pagePath(pathname) {
  return pathname === '/index.html' ? '/admin.html' : pathname;
}

// Only literal, known local paths. Never send the browser to an arbitrary URL,
// an API, login/enrollment, or a screen unavailable to the newly signed-in user.
export function safeReturnTo(value, pages) {
  const list = pages ?? [dashboard, ...staffPages, ...customerPages];
  if (typeof value !== 'string' || value.length > 2048 || /[\\\x00-\x1f]/.test(value)) return '';
  const path = pagePath(value.split(/[?#]/, 1)[0]);
  if (path === '/app/settings' && list.some(page => page.path === '/settings-admin.html')) return value;
  if (path === '/app/audit' && list.some(page => page.path === '/audit-logs.html')) return value;
  if (path === '/app/help' && list.some(page => page.path === '/customer-support.html')) return value;
  if (path === '/app/support' && list.some(page => page.path === '/staff-support.html')) return value;
  if (path === '/app/care' && list.some(page => page.path === '/customer-prescriptions.html')) return value;
  if (path === '/app/review' && list.some(page => page.path === '/prescriptions.html')) return value;
  if (path === '/app/store' && list.some(page => page.path === '/storefront.html')) return value;
  if (path === '/app/reports' && list.some(page => page.path === '/reports.html')) return value;
  if (path === '/app/accounting' && !pages) return value;
  if (path === '/app/pos' && list.some(page => page.path === '/pos.html')) return value;
  if (path === '/app/purchasing' && list.some(page => page.path === '/purchasing.html')) return value;
  if (path === '/app/receiving' && list.some(page => page.path === '/receiving.html')) return value;
  if (path === '/app/orders' && list.some(page => page.path === '/operations.html')) return value;
  if (path === '/app/courier' && list.some(page => page.path === '/courier.html')) return value;
  if (path === '/app/staff' && list.some(page => page.path === '/staff-admin.html')) return value;
  if (path === '/app/branches' && list.some(page => page.path === '/branches-admin.html')) return value;
  if (path === '/app/customers' && list.some(page => page.path === '/customer-account-admin.html')) return value;
  if (path === '/app/suppliers' && !pages) return value;
  if (path === '/app/inventory' && list.some(page => page.path === '/inventory.html')) return value;
  if (path === '/app/catalog' && list.some(page => page.path === '/catalog-browser.html')) return value;
  if (path === '/app/dashboard' && list.includes(dashboard)) return value;
  if (path === '/app/guide' && list.includes(dashboard)) return value;
  return list.some(page => page.path === path) ? value : '';
}

export function accountingPage(user) {
  if (['accounting.account.read','accounting.journal.read','accounting.reconcile','accounting.period.read']
    .some(permission => user.permissions?.includes(permission))) {
    return { path: '/app/accounting', label: 'المحاسبة', icon: 'bank' };
  }
}

export function destinationFor(user, returnTo) {
  const pages = pagesFor(user);
  if (pages.includes(dashboard) && user.permissions?.includes('purchasing.supplier.read')) {
    pages.push({ path: '/app/suppliers', label: 'الموردون', icon: 'building' });
  }
  const accounting = accountingPage(user);
  if (pages.includes(dashboard) && accounting) pages.push(accounting);
  return safeReturnTo(returnTo, pages) || pages[0]?.path || '/';
}

export function authPath(path, returnTo) {
  const target = safeReturnTo(returnTo);
  return target && target !== '/' ? `${path}?returnTo=${encodeURIComponent(target)}` : path;
}

export async function sessionUser(api) {
  try {
    const session = await api.session();
    return session?.authenticated === true && session.user ? session.user : null;
  } catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
}

export function inAndroidApp(userAgent) {
  // Older APKs use Android's default WebView UA. This is a layout hint only.
  return /\bModernPharmacyApp\b/.test(userAgent) || /\bAndroid\b.*;\s*wv\b/i.test(userAgent);
}

export function preparePage() {
  document.documentElement.classList.toggle('in-app', inAndroidApp(navigator.userAgent));
  // Back/forward cache can restore a document without running its modules again.
  window.addEventListener('pagehide', event => {
    if (event.persisted) document.body.hidden = true;
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload();
  });
}
