// Presentation only. The workspace owns permissions and the mobile dialog.
const main = document.querySelector('main');
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function setupShell() {
  // The executive admin shell builds its own sidebar and topbar.
  if (document.body.dataset.shell === 'admin') return;
  const bar = main.firstElementChild;
  const profile = document.querySelector('.sidebar .profile');
  if (!profile || !bar?.querySelector('h1')) return;
  bar.classList.add('topbar');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'collapse-nav ghost';
  toggle.setAttribute('aria-label', 'طي أو توسيع القائمة');
  toggle.setAttribute('aria-expanded', 'true');
  toggle.append(icon('menu'));
  toggle.addEventListener('click', () => {
    const collapsed = document.body.classList.toggle('compact-nav');
    toggle.setAttribute('aria-expanded', String(!collapsed));
  });
  for (const link of document.querySelectorAll(
    '.sidebar-links a, .sidebar .logout',
  )) {
    link.title = link.textContent;
  }
  bar.prepend(toggle);
  bar.append(profile.cloneNode(true));
}

function setupTabs(groups) {
  const strip = document.createElement('div');
  strip.className = 'view-tabs';
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', document.title);
  groups[0].before(strip);
  const tabs = groups.map((group) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `tab-${group.id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', group.id);
    tab.append(icon(group.dataset.icon), group.dataset.label);
    group.setAttribute('role', 'tabpanel');
    group.setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', () => select(tab));
    strip.append(tab);
    return tab;
  });
  function select(active) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(active === tab));
      tab.tabIndex = active === tab ? 0 : -1;
      groups[i].classList.toggle('is-inactive', tab !== active);
    });
  }
  strip.addEventListener('keydown', (event) => {
    const visible = tabs.filter((tab) => !tab.hidden);
    const index = visible.indexOf(event.target);
    const next = {
      ArrowLeft: index + 1,
      ArrowRight: index - 1,
      Home: 0,
      End: visible.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = visible.at(next % visible.length);
    select(tab);
    tab.focus();
  });
  // Never set hidden on panels: purchasing reads it to decide which APIs to call.
  function sync() {
    const target = document.getElementById(location.hash.slice(1));
    tabs.forEach((tab, i) => {
      tab.hidden = !groups[i].querySelector(':scope > :not([hidden])');
    });
    const visible = tabs.filter((tab) => !tab.hidden);
    strip.hidden = visible.length < 2;
    const linked = tabs.find(
      (tab, i) => !tab.hidden && groups[i].contains(target),
    );
    select(linked || visible.find((tab) => tab.tabIndex === 0) || visible[0]);
  }
  const observer = new MutationObserver(sync);
  for (const group of groups) {
    for (const child of group.children) {
      if (
        child.matches(
          '[data-requires], #customer-orders-panel, #customer-addresses-panel',
        )
      ) {
        observer.observe(child, {
          attributes: true,
          attributeFilter: ['hidden'],
        });
      }
    }
  }
  // Creation opens the new item's details in the browse panel.
  const detail = document.getElementById('product-detail');
  if (detail) {
    const browse = tabs[groups.indexOf(detail.closest('.view-group'))];
    new MutationObserver(() => {
      if (!detail.hidden) select(browse);
    }).observe(detail, { attributes: true, attributeFilter: ['hidden'] });
  }
  window.addEventListener('hashchange', sync);
  document
    .querySelector('.cart-link')
    ?.addEventListener('click', () => select(tabs[0]));
  sync();
}

const groups = [...main.querySelectorAll('.view-group')];
if (groups.length) setupTabs(groups);
if (!main.classList.contains('shop')) {
  const ready = new MutationObserver(() => {
    if (!main.hidden) {
      ready.disconnect();
      setupShell();
    }
  });
  if (main.hidden)
    ready.observe(main, { attributes: true, attributeFilter: ['hidden'] });
  else setupShell();
}
