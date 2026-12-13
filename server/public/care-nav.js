// Use only the destinations authorized by pagesFor(). The full drawer remains
// available even for roles with no matching shortcuts.
export function dockItems(pages, customer) {
  const items = [];
  const shortcuts = customer ? [
    ['storefront', 'الرئيسية', 'store', '#view-shop'],
    ['storefront', 'طلباتي', 'orders', '#order-history'],
    ['treatment-request', 'طلب علاج', 'camera'],
    ['storefront', 'السلة', 'cart', '#shop-cart']
  ] : [
    ['admin', 'الرئيسية'], ['pos', 'المبيعات'], ['operations', 'الطلبات'], ['prescriptions', 'الوصفات'],
    ['inventory', 'المخزون'], ['courier', 'التوصيل'], ['reports', 'التقارير']
  ];
  for (const [slug, label, glyph, hash = ''] of shortcuts) {
    const page = pages.find(item => item.path === `/${slug}.html`);
    if (!page) continue;
    items.push({ href: page.path + hash, label, glyph: glyph || page.icon });
    if (items.length === 4) break;
  }
  return items;
}

export function mountDock(pages, open, icon, customer = false) {
  const dock = document.createElement('nav');
  dock.className = 'care-dock';
  dock.setAttribute('aria-label', 'وصول سريع');
  for (const {href, glyph, label} of dockItems(pages, customer)) {
    const link = document.createElement('a');
    link.href = href;
    link.append(icon(glyph), label);
    dock.append(link);
  }
  const more = document.createElement('button');
  more.type = 'button';
  more.append(icon('menu'), 'المزيد');
  more.addEventListener('click', () => open.click());
  dock.append(more);
  document.body.append(dock);
  function highlight() {
    const path = ['/', '/index.html'].includes(location.pathname) ? '/storefront.html' : location.pathname;
    const hash = location.hash === '#catalog-start' ? '#view-shop' : location.hash || '#view-shop';
    for (const link of dock.querySelectorAll('a')) {
      if (link.pathname === path && (!link.hash || link.hash === hash)) {
        link.setAttribute('aria-current', 'page');
      } else link.removeAttribute('aria-current');
    }
  }
  highlight();
  window.addEventListener('hashchange', highlight);
}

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
