import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

function declarations(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value) values[name] = value.trim();
  }
  return values;
}

const style = read('src/style.css');
const darkBlock = style.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '';
const dark = declarations(darkBlock);

function luminance(hex: string): number {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error('Invalid six-digit color: ' + hex);
  const channels = [0, 2, 4].map(start => {
    const channel = Number.parseInt(value.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^()|[\]\\]/g, '\\$&');
  const match = new RegExp(escaped + '\\s*\\{([^{}]*)\\}', 's').exec(source);
  if (!match) throw new Error('Missing CSS rule: ' + selector);
  return match[1]!;
}

describe('React dark-theme contrast', () => {
  it('provides dark-safe semantic pairs for actions, inverse surfaces and count badges', () => {
    expect(dark['--brand-action-bg']).toBe('#00796b');
    expect(dark['--brand-action-hover']).toBe('#004d40');
    expect(dark['--brand-action-text']).toBe('#ffffff');
    expect(contrast(dark['--brand-action-text']!, dark['--brand-action-bg']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark['--brand-action-text']!, dark['--brand-action-hover']!)).toBeGreaterThanOrEqual(4.5);

    expect(dark['--inverse-surface']).toBe('#1c2f2a');
    expect(dark['--inverse-surface-text']).toBe('#ecf5f0');
    expect(contrast(dark['--inverse-surface-text']!, dark['--inverse-surface']!)).toBeGreaterThanOrEqual(4.5);

    expect(dark['--count-badge-bg']).toBe('#fcd695');
    expect(dark['--count-badge-text']).toBe('#102a26');
    expect(contrast(dark['--count-badge-text']!, dark['--count-badge-bg']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#ffffff', '#932c2c')).toBeGreaterThanOrEqual(4.5);
  });

  it('uses dark-safe action tokens for primary and selected workspace controls', () => {
    const access = read('src/access/access.css');
    const books = read('src/books/books.css');
    const care = read('src/care/care.css');
    const pos = read('src/pos/pos.css');
    const settings = read('src/settings/settings.css');
    const store = read('src/store/store.css');
    const management = read('src/management/management.css');

    expect(rule(access, '.ac-go')).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(access, '.ac-go')).toMatch(/color:\s*var\(--brand-action-text\)/);
    expect(rule(books, ".books-tabs button[aria-pressed='true']")).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(books, ".books-tabs button[aria-pressed='true']")).toMatch(/color:\s*var\(--brand-action-text\)/);
    expect(rule(pos, ".till-tabs button[aria-pressed='true']")).toMatch(/background:\s*var\(--brand-action-bg\)/);
    const activeNav = rule(settings, ".pref-nav-item[aria-pressed='true']");
    expect(activeNav).toMatch(/background:\s*var\(--brand-soft\)/);
    expect(activeNav).toMatch(/color:\s*var\(--brand-hover\)/);
    expect(activeNav).toMatch(/border-inline-start:\s*var\(--s-2xs\)\s*solid\s*var\(--brand\)/);
    const light = declarations(read('../server/public/design-tokens.css'));
    expect(contrast(light['--brand-hover']!, light['--brand-soft']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark['--brand-hover']!, dark['--brand-soft']!)).toBeGreaterThanOrEqual(4.5);
    expect(care).toMatch(/\.care \[aria-current='true'\][\s\S]*?\.care button\.primary\s*\{[^}]*background:\s*var\(--brand-action-hover\);[^}]*color:\s*var\(--brand-action-text\)/);
    expect(rule(management, '.entity-step')).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(management, '.entity-account-avatar')).toMatch(/color:\s*var\(--brand-action-text\);\s*background:\s*var\(--brand-action-bg\)/);
    expect(rule(store, '.shop-bag')).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(store, '.shop-bag')).toMatch(/color:\s*var\(--brand-action-text\)/);
    expect(rule(store, '.shop-view .shop-hero a')).toMatch(/background:\s*var\(--brand-action-hover\)/);
    expect(rule(store, ".shop-cats button[aria-pressed='true']")).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(store, '.shop-product > .ui-button:not(:disabled):hover')).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(style, '.ui-button')).toMatch(/background:\s*var\(--brand-action-bg\)/);
    expect(rule(style, '.ui-button')).toMatch(/color:\s*var\(--brand-action-text\)/);
    expect(rule(style, '.ui-button:hover:not(:disabled)')).toMatch(/background:\s*var\(--brand-action-hover\)/);
    expect(rule(style, '.metrics a.metric-green')).not.toMatch(/gradient|brand-action/);
  });

  it('keeps the six settings badge tones above 4.5:1 in both themes', () => {
    const light = declarations(read('../server/public/design-tokens.css'));
    const pairs: Array<[string, string]> = [
      ['--teal', '--teal-soft'],
      ['--success', '--success-soft'],
      ['--info', '--info-soft'],
      ['--warning', '--warning-soft'],
      ['--purple', '--purple-soft'],
      ['--danger', '--danger-soft'],
    ];
    for (const [fg, bg] of pairs) {
      expect(contrast(light[fg]!, light[bg]!), 'light ' + fg).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark[fg]!, dark[bg]!), 'dark ' + fg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('uses adaptive surfaces and high-contrast inverse labels in dark workspaces', () => {
    const books = read('src/books/books.css');
    const store = read('src/store/store.css');
    const support = read('src/support/support.css');
    const notifications = read('src/notifications/notifications.css');

    expect(rule(books, '.books-tabs')).toMatch(/background:\s*var\(--surface\)/);
    expect(rule(books, '.books-stats .panel:first-child')).toMatch(/background:\s*var\(--inverse-surface\)/);
    expect(rule(books, '.books-stats .panel:first-child')).toMatch(/color:\s*var\(--inverse-surface-text\)/);
    expect(rule(store, '.shop-top')).toMatch(/background:\s*var\(--surface\)/);
    expect(rule(store, '.shop-cats button')).toMatch(/background:\s*var\(--surface\)/);
    expect(rule(store, '.shop-count')).toMatch(/background:\s*var\(--count-badge-bg\)/);
    expect(rule(store, '.shop-count')).toMatch(/color:\s*var\(--count-badge-text\)/);
    expect(rule(support, '.desk-bar')).toMatch(/background:\s*var\(--inverse-surface\)/);
    expect(rule(support, '.desk-bar')).toMatch(/color:\s*var\(--inverse-surface-text\)/);
    expect(rule(support, '.desk-bar > a,\n.desk-bar > button:not(.ui-button)')).toMatch(/color:\s*var\(--inverse-surface-text\)/);
    // The waiting-count chip is a count badge: it must use the shared amber
    // pair (locked at ≥4.5:1 above) instead of ink-2 + rail-accent, which
    // was ≈2.9:1 in light and unreadable in dark.
    expect(rule(support, '.desk-bar b')).toMatch(/background:\s*var\(--count-badge-bg\)/);
    expect(rule(support, '.desk-bar b')).toMatch(/color:\s*var\(--count-badge-text\)/);
    expect(rule(notifications, '.notification-count')).toMatch(/background:\s*var\(--danger-hover\)/);
  });

  it('keeps mobile table cards, dialogs and native choice menus on adaptive surfaces', () => {
    const components = read('src/ui/components.css');
    const mobileTable = rule(components, '.ui-table tr');
    const dialog = rule(components, '.ui-dialog');
    const nativeOptions = rule(components, '.ui-select option,\n.ui-select optgroup');

    expect(mobileTable).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(mobileTable).toMatch(/border-radius:\s*var\(--radius-panel\)/);
    expect(dialog).toMatch(/background:\s*var\(--surface\)/);
    expect(dialog).toMatch(/color:\s*var\(--ink\)/);
    expect(dialog).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(rule(components, '.ui-dialog-body')).toMatch(/padding:\s*20px 22px/);
    expect(components).toMatch(/\.ui-dialog::backdrop\s*\{[^}]*background:\s*rgb\(10 25 23 \/ 54%\);[^}]*backdrop-filter:\s*blur\(6px\)/s);
    expect(nativeOptions).toMatch(/background-color:\s*var\(--surface\)/);
    expect(nativeOptions).toMatch(/color:\s*var\(--ink\)/);

    expect(dark['--surface']).toBe('#132019');
    expect(dark['--surface-muted']).toBe('#1c2f2a');
    expect(contrast(dark['--muted']!, dark['--surface-muted']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark['--ink-2']!, dark['--surface-muted']!)).toBeGreaterThanOrEqual(4.5);
    expect(darkBlock).toMatch(/color-scheme:\s*dark/);
    expect(rule(style, '.matches')).toMatch(/background:\s*var\(--surface\)/);
    expect(rule(style, '.matches a')).toMatch(/color:\s*var\(--ink\)/);
  });

  it('keeps mobile dialogs as bottom sheets and scopes the customer dock to its direct controls', () => {
    const components = read('src/ui/components.css');
    const store = read('src/store/store.css');
    const phoneDialog = components.slice(components.lastIndexOf('@media (max-width: 740px)'));

    expect(phoneDialog).toMatch(/\.ui-dialog\.ui-dialog\.ui-dialog\s*\{[^}]*position:\s*fixed;[^}]*inset-block-start:\s*auto;[^}]*inset-block-end:\s*env\(safe-area-inset-bottom, 0px\);[^}]*border-radius:\s*var\(--radius-dialog\)\s+var\(--radius-dialog\)\s+0\s+0;/s);
    expect(phoneDialog).toMatch(/\.ui-dialog::before\s*\{[^}]*width:\s*40px;[^}]*height:\s*4px;/s);
    expect(phoneDialog).toMatch(/\.ui-dialog\[open\]\s*\{\s*animation:\s*ui-dialog-sheet-in/);
    expect(store).toMatch(/\.market \.customer-layout > \[role='navigation'\] > :is\(a, \.shop-dock-account\)/);
    expect(store).not.toMatch(/\.market \.customer-layout > \[role='navigation'\] :is\(a, \.shop-dock-account\)/);
  });

  it('derives status roles from the shared mobile identity tokens in both themes', () => {
    const lightRoot = [...style.matchAll(/:root\s*\{([^}]*)\}/g)]
      .map(match => match[1]!)
      .find(body => body.includes('--status-success'))!;
    expect(lightRoot).toMatch(/--status-success:\s*var\(--status-available\)/);
    expect(lightRoot).toMatch(/--status-success-bg:\s*var\(--status-available-bg\)/);
    expect(lightRoot).toMatch(/--status-warning-text:\s*var\(--status-cleaning\)/);
    expect(lightRoot).toMatch(/--status-danger-text:\s*var\(--status-occupied\)/);
    expect(lightRoot).toMatch(/--status-neutral-text:\s*var\(--status-maintenance\)/);

    const pairs: Array<[string, string]> = [
      ['--status-available', '--status-available-bg'],
      ['--status-occupied', '--status-occupied-bg'],
      ['--status-cleaning', '--status-cleaning-bg'],
      ['--status-maintenance', '--status-maintenance-bg'],
    ];
    for (const [foreground, background] of pairs) {
      expect(dark[foreground], foreground).toBeTruthy();
      expect(dark[background], background).toBeTruthy();
      expect(contrast(dark[foreground]!, dark[background]!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps feature surfaces adaptive and separates warning from destructive colours', () => {
    const files = ['books/books', 'care/care', 'directory/directory', 'inventory/inventory', 'management/management',
      'pos/pos', 'purchasing/supply', 'settings/settings', 'support/support', 'ui/customer-dock'];
    for (const file of files) {
      const screenRules = read('src/' + file + '.css').replace(/@media print\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
      expect(screenRules, file).not.toMatch(/background(?:-color)?:\s*(?:white|#fff(?:fff)?)\b/);
    }
    expect(dark['--danger-action-bg']).toBe('#c62828');
    expect(contrast('#ffffff', dark['--danger-action-bg']!)).toBeGreaterThanOrEqual(4.5);
    expect(rule(style, '.staff-layout .staff-navigation > a.current')).toMatch(/background:\s*var\(--brand-action-bg\)/);
    const shared = declarations(read('../server/public/design-tokens.css'));
    for (const surface of ['#ffffff', shared['--warning-soft']!]) {
      expect(contrast(shared['--warning']!, surface)).toBeGreaterThanOrEqual(4.5);
    }
    expect(rule(style, '.lowStock')).toMatch(/color:\s*var\(--warning\)/);
    expect(rule(style, '.outOfStock')).toMatch(/color:\s*var\(--danger\)/);
    // One dialog definition: feature styles never bring their own backdrop.
    expect(read('src/ui/components.css').match(/^\.ui-dialog \{/gm)).toHaveLength(1);
  });
});
