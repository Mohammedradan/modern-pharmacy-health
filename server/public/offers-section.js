// Public "approved offers & services" section of the storefront.
// Reads published offers only (and their filtered view) from the shared
// publication API — the same JSON Android and Windows clients consume.
import { createPlatformApi } from './platform-api.js';

const $ = (selector) => document.querySelector(selector);
const api = createPlatformApi();

const KIND_LABELS = { offer: 'عرض', service: 'خدمة', package: 'باقة' };

function fmtPrice(offer) {
  const currency = (!offer.currencyCode || offer.currencyCode === 'YER') ? 'ر.ي' : offer.currencyCode;
  try {
    const amount = Number(offer.priceMinor) / 100;
    return new Intl.NumberFormat('ar-YE-u-nu-latn', { maximumFractionDigits: 2 }).format(amount) + ' ' + currency;
  } catch {
    return '—';
  }
}

function fmtDate(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('ar-YE-u-nu-latn', { dateStyle: 'medium' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const state = { offers: [], filter: 'all' };

function renderFilters() {
  const categories = new Map();
  for (const offer of state.offers) {
    const code = offer.entity?.categoryCode;
    if (!code) continue;
    categories.set(code, offer.entity?.categoryName || code);
  }
  const root = $('#offer-filters');
  if (!root) return;
  root.replaceChildren();
  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'offer-filter' + (state.filter === 'all' ? ' is-active' : '');
  all.textContent = `كل الجهات (${state.offers.length})`;
  all.addEventListener('click', () => { state.filter = 'all'; render(); });
  root.append(all);
  for (const [code, name] of categories) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'offer-filter' + (state.filter === code ? ' is-active' : '');
    const count = state.offers.filter(o => o.entity?.categoryCode === code).length;
    chip.textContent = `${name} (${count})`;
    chip.addEventListener('click', () => { state.filter = code; render(); });
    root.append(chip);
  }
}

function renderCard(offer) {
  const card = document.createElement('article');
  card.className = 'shop-offer-card';
  const icon = document.createElement('span');
  icon.className = 'shop-offer-badge';
  icon.textContent = KIND_LABELS[offer.kind] || offer.kind;
  card.append(icon);
  const title = document.createElement('h3');
  title.textContent = offer.title;
  card.append(title);
  if (offer.description) {
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent = offer.description;
    card.append(desc);
  }
  const value = document.createElement('strong');
  value.className = 'shop-offer-value';
  value.textContent = offer.discountPercent
    ? `خصم ${offer.discountPercent}%`
    : offer.priceMinor !== null && offer.priceMinor !== undefined
      ? fmtPrice(offer)
      : 'عرض خاص';
  card.append(value);
  const meta = document.createElement('div');
  meta.className = 'shop-offer-meta';
  const entitySpan = document.createElement('span');
  entitySpan.textContent = offer.entity?.name || '—';
  const categorySpan = document.createElement('span');
  categorySpan.textContent = offer.entity?.categoryName || '';
  meta.append(entitySpan);
  if (categorySpan.textContent) meta.append(document.createTextNode(' · ' + categorySpan.textContent));
  card.append(meta);
  if (offer.isFeatured) {
    const star = document.createElement('span');
    star.className = 'shop-offer-star';
    star.title = 'عرض مميز';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '/icons.svg#star');
    svg.append(use);
    star.append(svg);
    card.append(star);
  }
  return card;
}

function render() {
  const grid = $('#offers-grid');
  if (!grid) return;
  renderFilters();
  grid.replaceChildren();
  const filtered = state.filter === 'all' ? state.offers : state.offers.filter(o => o.entity?.categoryCode === state.filter);
  if (!filtered.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا توجد عروض منشورة حالياً.';
    grid.append(empty);
    return;
  }
  for (const offer of filtered) grid.append(renderCard(offer));
}

export async function loadOffersSection() {
  const section = $('#offers-section');
  if (!section) return;
  try {
    const result = await api.request('/public/offers');
    state.offers = result?.offers ?? [];
    section.hidden = state.offers.length === 0;
    render();
  } catch {
    section.hidden = true;
  }
}
