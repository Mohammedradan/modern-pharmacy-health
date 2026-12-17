// Keep mobile shortcuts inside the destinations granted by pagesFor().
// Customer-only destinations (care, prescriptions and support) stay in the
// permission-filtered drawer; the dock reserves its four slots for shopping.
export function dockItems(pages, customer) {
  if (customer) {
    const store = pages.find(page => page.path === '/storefront.html');
    if (!store) return [];
    return [
      { href: store.path + '#view-shop', label: 'المتجر', glyph: 'store', key: 'store' },
      { href: store.path + '#offers-section', label: 'العروض', glyph: 'gift', key: 'offers' },
      { href: store.path + '#order-history', label: 'طلباتي', glyph: 'orders', key: 'orders' },
      { href: store.path + '#shop-cart', label: 'السلة', glyph: 'cart', key: 'cart' }
    ];
  }

  const shortcuts = [
    ['admin', 'الرئيسية'], ['pos', 'المبيعات'], ['operations', 'الطلبات'], ['prescriptions', 'الوصفات'],
    ['inventory', 'المخزون'], ['courier', 'التوصيل'], ['reports', 'التقارير']
  ];
  const items = [];
  for (const [slug, label] of shortcuts) {
    const page = pages.find(item => item.path === `/${slug}.html`);
    if (!page) continue;
    items.push({ href: page.path, label, glyph: page.icon, key: slug });
    if (items.length === 4) break;
  }
  return items;
}

export function mountDock(pages, open, icon, customer = false) {
  const dock = document.createElement('nav');
  dock.className = 'care-dock';
  dock.setAttribute('aria-label', customer ? 'تنقل العميل' : 'وصول سريع');
  for (const {href, glyph, label, key} of dockItems(pages, customer)) {
    const link = document.createElement('a');
    link.href = href;
    link.dataset.dockItem = key;
    link.append(icon(glyph), label);
    dock.append(link);
  }
  const more = document.createElement('button');
  more.type = 'button';
  more.dataset.dockMore = customer ? 'customer' : 'workspace';
  more.setAttribute('aria-label', customer ? 'المزيد من خدمات العميل' : 'المزيد من أقسام المنصة');
  more.append(icon('menu'), 'المزيد');
  more.addEventListener('click', () => open.click());
  dock.append(more);
  document.body.append(dock);

  function highlight() {
    const path = ['/', '/index.html'].includes(location.pathname) ? '/storefront.html' : location.pathname;
    const hash = location.hash === '#catalog-start' ? '#view-shop' :
      location.hash === '#view-orders' ? '#order-history' : location.hash || '#view-shop';
    for (const link of dock.querySelectorAll('a')) {
      if (link.pathname === path && (!link.hash || link.hash === hash)) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
    const moreIsCurrent = customer && (
      ['/treatment-request.html', '/customer-prescriptions.html', '/customer-support.html'].includes(path) ||
      (path === '/storefront.html' && ['#view-treatment', '#view-addresses'].includes(location.hash))
    );
    if (moreIsCurrent) more.setAttribute('aria-current', 'page');
    else more.removeAttribute('aria-current');
  }
  highlight();
  window.addEventListener('hashchange', highlight);
}

// The remaining utilities are shared by staff workspaces.
export function workspaceSearch(pages, icon) {
  const root = document.createElement('details');
  root.className = 'workspace-search';
  const trigger = document.createElement('summary');
  trigger.setAttribute('aria-label', 'البحث في الأقسام');
  trigger.append(icon('search'));
  const panel = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = 'ابحث في الأقسام…';
  input.setAttribute('aria-label', input.placeholder);
  const list = document.createElement('div');
  function filter() {
    list.replaceChildren();
    for (const page of pages) {
      if (!page.label.includes(input.value.trim())) continue;
      const link = document.createElement('a');
      link.href = page.path;
      link.append(icon(page.icon), page.label);
      list.append(link);
    }
    if (!list.childElementCount) list.textContent = 'لا توجد نتائج';
  }
  input.addEventListener('input', filter);
  root.addEventListener('toggle', () => { if (root.open) input.focus(); });
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape') { root.open = false; trigger.focus(); }
  });
  document.addEventListener('click', event => { if (!root.contains(event.target)) root.open = false; });
  filter();
  panel.append(input, list);
  root.append(trigger, panel);
  return root;
}
