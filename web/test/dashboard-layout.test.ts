import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(process.cwd(), 'src');
const main = readFileSync(resolve(root, 'main.tsx'), 'utf8');
const styles = readFileSync(resolve(root, 'style.css'), 'utf8');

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
      expect(main).toContain(section);
      expect(styles).toContain('.' + section);
    }
    expect(main).toContain('aria-label="مؤشرات اليوم"');
    expect(main).toContain('aria-label="مهام تحتاج متابعة"');
    expect(main).toContain('aria-live="polite"');
  });

  it('uses four equal desktop KPI cards and a 2×2 mobile grid without inventing values', () => {
    const referenceGrid = styles.slice(styles.lastIndexOf('/* React /app palette and four-card KPI grid'));
    expect(referenceGrid).toMatch(/grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(referenceGrid).toMatch(/\.dashboard-metrics\s*>\s*a\.metric-green\s*\{[^}]*grid-column:\s*auto/s);
    expect(referenceGrid).toMatch(/@media \(max-width:\s*1220px\)[\s\S]*?grid-template-columns:\s*repeat\(2,/);
    expect(main).toContain('const salesSummary = data.today ? salesSummaryLabels(data.today) : undefined;');
    expect(main).toContain('title: \'مبيعات اليوم\'');
    expect(main).toContain('value: data.today?.orders');
    expect(main).not.toMatch(/trend|forecast|growthRate|sparkline/i);
  });

  it('collapses metric, task and shortcut grids at tablet and phone breakpoints', () => {
    expect(styles).toMatch(/@media \(max-width:\s*1220px\)[\s\S]*?\.dashboard-metrics\s*\{[^}]*repeat\(6,/);
    expect(styles).toMatch(/@media \(max-width:\s*1220px\)[\s\S]*?\.dashboard-metrics\s*>\s*a\.metric-green\s*\{[^}]*span 3/);
    expect(styles).toMatch(/@media \(max-width:\s*1220px\)[\s\S]*?\.dashboard-tasks\s*\{[^}]*repeat\(2,/);
    expect(styles).toMatch(/@media \(max-width:\s*991px\)[\s\S]*?\.dashboard-metrics\s*\{[^}]*repeat\(2,/);
    expect(styles).toMatch(/@media \(max-width:\s*740px\)[\s\S]*?\.dashboard-overview\s*\{/);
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
});

it('keeps the courier empty state full-width and readable', () => {
  expect(styles).toMatch(/\.dashboard-overview\s*>\s*p\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  expect(styles).toContain('overflow-wrap: anywhere');
});

it('limits metric icon sizing to direct children so sales values can wrap naturally', () => {
  expect(styles).not.toMatch(/\.metrics\s+span\s*[,\{]/);
  expect(styles).toContain('.metrics > a > span');
  expect(styles).toMatch(/\.dashboard-metrics > a\.metric-green\s*\{[^}]*flex-direction:\s*row/s);
  expect(styles).toMatch(/\.dashboard-metrics > a\.metric-green ~ a:last-child:nth-child\(even\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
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
