import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(process.cwd(), 'src');
// The staff shell moved to its own lazy route module for code splitting.
const main = readFileSync(resolve(root, 'app/App.tsx'), 'utf8');
const overview = readFileSync(resolve(root, 'dashboard/DashboardOverview.tsx'), 'utf8');
const overviewCss = readFileSync(resolve(root, 'dashboard/dashboard-overview.css'), 'utf8');
const styleCss = readFileSync(resolve(root, 'style.css'), 'utf8');
const tokensCss = readFileSync(resolve(root, '../../server/public/design-tokens.css'), 'utf8');
const styles = styleCss + '\n' + overviewCss;

function declarations(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value) values[name] = value.trim();
  }
  return values;
}
const light = declarations([...tokensCss.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1]!).join('\n'));
const dark = declarations(styleCss.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '');
function luminance(hex: string): number {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error('Invalid six-digit color: ' + hex);
  const channels = [0, 2, 4].map((start) => {
    const channel = Number.parseInt(value.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}
function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('responsive dashboard composition', () => {
  it('keeps the dashboard sections semantic and individually addressable', () => {
    for (const section of [
      'dashboard-overview',
      'dashboard-notices',
      'dashboard-hero',
      'dashboard-metrics',
      'dashboard-tasks',
      'dashboard-content',
      'dashboard-shortcuts',
    ]) {
      expect(overview).toContain(section);
      expect(styles).toContain('.' + section);
    }
    expect(main).toContain('<DashboardOverview');
    expect(overview).toContain('aria-label="مؤشرات اليوم"');
    expect(overview).toContain('aria-label="ما يحتاج انتباهك الآن"');
    expect(overview).toContain('aria-live="polite"');
  });

  it('uses four equal desktop KPI cards and a 2×2 mobile grid without inventing values', () => {
    expect(styles).toMatch(/\.dashboard-metrics\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(styles).toMatch(/\.dashboard-metrics\s*>\s*a\.metric-green\s*\{[^}]*grid-column:\s*auto/s);
    expect(styles).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?\.dashboard-metrics\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(overview).toContain('const salesSummary = data.today ? salesSummaryLabels(data.today) : undefined;');
    expect(overview).toContain("title: 'مبيعات اليوم'");
    expect(overview).toContain('value: data.today?.orders');
    expect(overview).not.toMatch(/trend|forecast|growthRate|sparkline/i);
  });

  it('collapses metric, task and shortcut grids at tablet and phone breakpoints', () => {
    expect(styles).toMatch(/\.dashboard-metrics\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(styles).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?\.dashboard-metrics\s*\{[^}]*repeat\(2,/);
    expect(styles).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?\.dashboard-tasks,[\s\S]*?grid-template-columns:\s*repeat\(2,/);
    expect(styles).toMatch(/@media \(max-width:\s*740px\)[\s\S]*?\.dashboard-overview\s*\{/);
  });

  it('distributes the attention strip evenly (4 / 2×2 / 1) with no empty cells', () => {
    // Cards keep a 240px floor: tracks never shrink until Arabic words break
    // letter-by-letter on medium screens (~900–1250px).
    expect(overviewCss).toMatch(/\.dashboard-attention-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*240px\),\s*1fr\)\)/);
    expect(overviewCss).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?\.dashboard-attention-grid\s*\{[^}]*minmax\(min\(100%,\s*280px\),\s*1fr\)/);
    expect(overviewCss).toMatch(/\.dashboard-attention-grid\s*>\s*a:last-child:nth-child\(odd\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
    expect(overviewCss).toMatch(/@media \(max-width:\s*739px\)[\s\S]*?\.dashboard-attention-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });

  it('draws the account avatar circle on the avatar only, not on the nested role label', () => {
    expect(styles).toMatch(/\.account > span \{[^}]*border-radius:\s*50%/);
    expect(styles).not.toMatch(/\.account span\b/);
  });

  it('uses the light emerald staff rail from the approved reference', () => {
    expect(styles).toContain('.staff-layout > aside,');
    expect(styles).toMatch(/\.staff-layout > aside,[\s\S]*?background:\s*var\(--surface\)/);
    expect(styles).toMatch(/\.staff-layout \.staff-navigation > a\.current\s*\{[^}]*background:\s*var\(--brand-action-bg\)/);
    expect(styles).toMatch(/\.staff-layout \.staff-navigation \.nav-group-toggle\[aria-expanded='true'\][\s\S]*?background:\s*var\(--brand-soft\)/);
  });

  it('positions only the mobile drawer close button absolutely, never accordion toggles', () => {
    expect(styles).toMatch(/\.drawer\s*>\s*button\s*\{[^}]*position:\s*absolute;/);
    expect(styles).not.toMatch(/\.drawer\s+button\s*\{[^}]*position:\s*absolute;/);
    expect(styles).toContain('.staff-navigation .nav-group-toggle');
  });

  it('preserves reduced-motion behavior for dashboard hover transitions', () => {
    expect(styles).toMatch(/@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.dashboard-metrics\s*>\s*a[\s\S]*?transition:\s*none/);
  });

  it('uses the six shared pastel SVG badge pairs with WCAG AA contrast in both themes', () => {
    const tones: Array<[string, string, string]> = [
      ['emerald', '--teal', '--teal-soft'],
      ['success', '--success', '--success-soft'],
      ['blue', '--info', '--info-soft'],
      ['amber', '--warning', '--warning-soft'],
      ['violet', '--purple', '--purple-soft'],
      ['rose', '--danger', '--danger-soft'],
    ];
    for (const [tone, fg, bg] of tones) {
      expect(overviewCss, tone).toContain(`.dashboard-tone-${tone} {`);
      expect(overviewCss, tone).toContain(`--dashboard-tone-bg: var(${bg})`);
      expect(overviewCss, tone).toContain(`--dashboard-tone-fg: var(${fg})`);
      expect(contrast(light[fg]!, light[bg]!), `${tone} light`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark[fg]!, dark[bg]!), `${tone} dark`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [text, surface] of [['--ink', '--surface'], ['--ink', '--surface-muted'], ['--muted', '--surface'], ['--muted', '--surface-muted'], ['--muted', '--brand-soft']] as const) {
      expect(contrast(light[text]!, light[surface]!), `${text}/${surface} light`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark[text]!, dark[surface]!), `${text}/${surface} dark`).toBeGreaterThanOrEqual(4.5);
    }
    // Dashboard palette and layout stay token-only and strictly logical.
    expect(overviewCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(overviewCss).not.toMatch(/(?:^|[;{])\s*(?:left|right|inset-left|inset-right|margin-left|margin-right|padding-left|padding-right|border-left(?:-[\w-]+)?|border-right(?:-[\w-]+)?|scroll-margin-left|scroll-margin-right|scroll-padding-left|scroll-padding-right|float|clear|text-align\s*:\s*(?:left|right))/i);
    expect(overview).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
});

it('keeps the courier empty state full-width and readable', () => {
  expect(styles).toMatch(/\.dashboard-overview\s*>\s*p\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  expect(styles).toContain('overflow-wrap: anywhere');
});

it('limits metric icon sizing to direct children so sales values can wrap naturally', () => {
  expect(styles).not.toMatch(/\.metrics\s+span\s*[,\{]/);
  expect(styles).toContain('.metrics > a > span');
  expect(styles).toMatch(/\.dashboard-metrics\s*>\s*a\.metric-green\s*\{[^}]*grid-column:\s*auto/s);
  expect(styles).toMatch(/\.staff-layout \.dock > a,[\s\S]*?flex-direction:\s*column/);
});

it('keeps the sticky shell header at the reference topbar height', () => {
  // Visual reference: topbar ≈60px. The 44px controls plus 6px block padding
  // fit inside the 60px minimum at every shell breakpoint.
  expect(styles).toMatch(/header\s*\{[^}]*min-height:\s*60px/);
  expect(styles).toMatch(/header\s*\{[^}]*padding:\s*6px 3%/);
  expect(styles).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?header\s*\{\s*gap: var\(--s3\);\s*padding: 6px 2%;/);
  expect(styles).toMatch(/@media \(max-width:\s*740px\)[\s\S]*?header\s*\{\s*min-height:\s*60px;/);
});
