import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

function rule(source: string, selector: string): string {
  const start = source.indexOf(selector);
  if (start < 0) throw new Error('Missing CSS selector: ' + selector);
  const open = source.indexOf('{', start);
  const close = source.indexOf('}', open);
  if (open < 0 || close < 0) throw new Error('Missing CSS block: ' + selector);
  return source.slice(open + 1, close);
}

describe('shared React page patterns', () => {
  const components = read('src/ui/components.css');
  const catalog = read('src/catalog/catalog.css');
  const inventory = read('src/inventory/inventory.css');
  const catalogPage = read('src/catalog/Catalog.tsx');
  const inventoryPage = read('src/inventory/InventoryPage.tsx');

  it('uses one token-based page grid in catalog and inventory', () => {
    const pageGrid = rule(components, '.ui-page-grid');
    expect(pageGrid).toContain('display: grid;');
    expect(pageGrid).toContain('grid-template-columns: minmax(0, 1fr);');
    expect(pageGrid).toContain('gap: var(--gap);');
    expect(catalogPage).toContain('className="catalog ui-page-grid"');
    expect(inventoryPage).toContain('className="stock-page ui-page-grid"');
    expect(catalog).not.toContain('.catalog {');
    expect(inventory).not.toContain('.stock-page {');
  });

  it('shares the compact branch context line and icon treatment', () => {
    expect(rule(components, '.ui-page-meta')).toContain('gap: var(--s-xs);');
    expect(rule(components, '.ui-page-meta')).toContain('font-size: var(--text-xs);');
    expect(rule(components, '.ui-page-meta svg')).toContain('color: var(--brand);');
    expect(catalogPage).toContain('<small className="ui-page-meta">');
    expect(inventoryPage).toContain('<small className="ui-page-meta">');
    expect(catalog).not.toContain('.cat-title small {');
    expect(inventory).not.toContain('.stock-top small {');
  });

  it('uses the same selected-tab state while preserving page-specific tab layouts', () => {
    const activeTab = rule(components, ".ui-tabs button[aria-pressed='true']");
    expect(activeTab).toContain('background: var(--brand-soft);');
    expect(activeTab).toContain('color: var(--brand);');
    expect(activeTab).toContain('border-radius: var(--radius-control) var(--radius-control) 0 0;');
    expect(catalogPage).toContain('className="cat-tabs ui-tabs"');
    expect(inventoryPage).toContain('className="stock-tabs ui-tabs"');
    expect(catalog).not.toContain(".cat-tabs button[aria-pressed='true']");
    expect(inventory).not.toContain(".stock-tabs [aria-pressed='true']");
  });

  it('shares the page grid and loading skeleton across dispatch, store and dashboard', () => {
    const dispatchPage = read('src/dispatch/Dispatch.tsx');
    const dispatch = read('src/dispatch/dispatch.css');
    const store = read('src/store/Store.tsx');
    const storeStyle = read('src/store/store.css');
    const dashboard = read('src/dashboard/DashboardOverview.tsx');

    expect(dispatchPage).toContain("'dispatch-page ui-page-grid '");
    expect(store).toContain('className="shop-view ui-page-grid"');
    expect(dashboard).toContain('className="orders-skeleton ui-skeleton"');
    expect(dispatchPage).toContain('className="dispatch-skeleton ui-skeleton"');
    expect(rule(components, '.ui-skeleton span')).toContain('animation: ui-skeleton-loading');
    expect(components).toContain('@keyframes ui-skeleton-loading');
    expect(dispatch).not.toContain('dispatch-loading');
    expect(dispatch).not.toContain('grid-template-columns: repeat(6, 1fr)');
    expect(storeStyle).not.toMatch(/\.shop-view\s*\{[^}]*display:\s*grid/);
  });
});
