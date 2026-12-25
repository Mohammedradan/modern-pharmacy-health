/**
 * Batch 5A style audit for the operations surfaces (inventory, purchasing).
 *
 * The frozen suites still own the shared identity: `design-tokens.test.ts`
 * locks the ladders and `dark-theme-contrast.test.ts` locks the semantic
 * pairs. This file only covers what this package must not regress:
 *  - no light-only *-line token is used as a dark-mode border,
 *  - every badge pair in the two stylesheets keeps ≥ 4.5:1 in both themes,
 *  - both stylesheets stay strictly logical (no physical long-hand box
 *    properties, so the RTL layout keeps mirroring),
 *  - no raw hex, borrowed accent surface or emoji enters the package.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

const inventoryCss = read('src/inventory/inventory.css');
const supplyCss = read('src/purchasing/supply.css');
const inventoryPage = read('src/inventory/InventoryPage.tsx');
const supplyPage = read('src/purchasing/Supply.tsx');
const tokensCss = read('../server/public/design-tokens.css');
const styleCss = read('src/style.css');

const stylesheets = [
  { name: 'inventory.css', source: inventoryCss },
  { name: 'supply.css', source: supplyCss },
] as const;

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');

function declarations(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [, name, value] of stripComments(source).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value) values[name] = value.trim();
  }
  return values;
}

const darkBlock = styleCss.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '';
const light = { ...declarations(tokensCss), ...declarations(styleCss.replace(darkBlock, '')) };
const dark = { ...light, ...declarations(darkBlock) };

function resolveToken(name: string, table: Record<string, string>): string {
  let value = table[name] ?? light[name] ?? '';
  for (let depth = 0; depth < 6; depth += 1) {
    const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value.trim());
    if (!alias) break;
    value = table[alias[1]!] ?? light[alias[1]!] ?? '';
  }
  return value;
}

function luminance(color: string): number {
  const value = color.trim().replace(/^#/, '');
  const six = value.length === 3 ? [...value].map((c) => c + c).join('') : value;
  if (!/^[0-9a-f]{6}$/i.test(six)) throw new Error(`Invalid six-digit color: ${color}`);
  const channels = [0, 2, 4].map((start) => {
    const channel = Number.parseInt(six.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function ratio(table: Record<string, string>, foreground: string, background: string): number {
  const [lighter, darker] = [
    luminance(resolveToken(foreground, table)),
    luminance(resolveToken(background, table)),
  ].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^{}]*)\\}`, 's').exec(source);
  if (!match) throw new Error(`Missing CSS rule: ${selector}`);
  return match[1]!;
}

describe('operations package dark-mode and contrast audit', () => {
  it('never borrows a light-only *-line token for a dark-mode border', () => {
    for (const { name, source } of stylesheets) {
      const code = stripComments(source);
      for (const banned of ['--warning-line', '--info-line', '--success-line'])
        expect(code, `${name} · ${banned}`).not.toContain(banned);
      const borderValues = [
        ...code.matchAll(/border(?:-[a-z-]+)?(?:-color)?:\s*([^;]+);/gi),
      ].map((match) => match[1] ?? '');
      for (const value of borderValues)
        expect(value, name).not.toMatch(/var\(--(warning|info|success)-line\)/);
    }
    // The one finding of the audit: the urgent expiry range keeps the amber
    // surface but takes its edge from the shared strong line token.
    expect(rule(inventoryCss, '.stock-expiry-range.urgent')).toMatch(
      /border-color:\s*var\(--line-strong\)/,
    );
    expect(rule(inventoryCss, '.stock-expiry-range.urgent')).toMatch(
      /background:\s*var\(--warning-soft\)/,
    );
  });

  it('keeps every package badge pair at 4.5:1 or better in both themes', () => {
    const pairs: Array<[string, string]> = [
      ['--brand-hover', '--brand-soft'],
      ['--danger', '--danger-soft'],
      ['--warning', '--warning-soft'],
      ['--status-success-text', '--status-success-bg'],
      ['--status-danger-text', '--status-danger-bg'],
      ['--status-warning-text', '--status-warning-bg'],
      ['--status-neutral-text', '--status-neutral-bg'],
      ['--count-badge-text', '--count-badge-bg'],
      ['--inverse-surface-text', '--inverse-surface'],
    ];
    for (const [foreground, background] of pairs) {
      expect(ratio(light, foreground, background), `light ${foreground}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(dark, foreground, background), `dark ${foreground}`).toBeGreaterThanOrEqual(4.5);
    }
    // The exact pairs the two screens paint, resolved from the shared tokens.
    expect(rule(inventoryCss, '.stock-status')).toMatch(/color:\s*var\(--brand-hover\)/);
    expect(rule(inventoryCss, '.stock-status')).toMatch(/background:\s*var\(--brand-soft\)/);
    expect(rule(inventoryCss, '.stock-status.expired,\n.stock-status.outOfStock,\n.stock-status.blocked'))
      .toMatch(/color:\s*var\(--danger\)[\s\S]*background:\s*var\(--danger-soft\)/);
    expect(rule(inventoryCss, '.stock-status.nearExpiry,\n.stock-status.lowStock,\n.stock-status.quarantine'))
      .toMatch(/color:\s*var\(--warning\)[\s\S]*background:\s*var\(--warning-soft\)/);
    expect(rule(supplyCss, '.supply .late')).toMatch(/color:\s*var\(--danger\)/);
    expect(rule(supplyCss, '.supply .late')).toMatch(/background:\s*var\(--danger-soft\)/);
    expect(rule(supplyCss, '.su-guard')).toMatch(/color:\s*var\(--warning\)/);
    expect(rule(supplyCss, '.su-guard')).toMatch(/background:\s*var\(--warning-soft\)/);
    expect(rule(supplyCss, '.su-tabs button[aria-pressed=\'true\']')).toMatch(
      /color:\s*var\(--brand\)/,
    );
    expect(rule(supplyCss, '.supply small')).toMatch(/color:\s*var\(--muted\)/);
    expect(ratio(dark, '--muted', '--surface-muted')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(dark, '--ink-2', '--surface-muted')).toBeGreaterThanOrEqual(4.5);
  });

  it('declares only logical box properties in both stylesheets', () => {
    const physical = /^(width|height|min-width|max-width|min-height|max-height|margin-(top|right|bottom|left)|padding-(top|right|bottom|left)|border-(top|right|bottom|left)(-[a-z]+)?|inset|top|right|bottom|left|float|clear)$/;
    for (const { name, source } of stylesheets) {
      const offenders: string[] = [];
      for (const [index, line] of stripComments(source).split('\n').entries()) {
        const declaration = /^\s*([a-z-]+)\s*:/.exec(line);
        if (!declaration) continue;
        if (physical.test(declaration[1]!)) offenders.push(`${name}:${index + 1}: ${line.trim()}`);
      }
      expect(offenders).toEqual([]);
    }
    // The logical replacements that keep the RTL layout honest.
    expect(inventoryCss).toMatch(/inline-size:\s*min\(94vw, 490px\)/);
    expect(inventoryCss).toMatch(/min-block-size:\s*var\(--touch\)/);
    expect(supplyCss).toMatch(/border-block-end:\s*3px solid transparent/);
    expect(supplyCss).toMatch(/margin-block-start:\s*10px/);
  });

  it('never adds a raw palette value, a borrowed surface or an emoji', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    for (const { name, source } of stylesheets) {
      const code = stripComments(source);
      expect(code, name).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(code, name).not.toMatch(/--accent-soft|--surface-elevated/);
      expect(code, name).not.toMatch(/:\s*(white|black|red|green|orange)\b/i);
      expect(source, name).not.toMatch(emoji);
    }
    for (const [name, source] of [
      ['InventoryPage.tsx', inventoryPage],
      ['Supply.tsx', supplyPage],
    ] as const) {
      expect(source, name).not.toMatch(emoji);
      // Icons come from the shared sprite through <Icon>, never from text.
      expect(source, name).not.toMatch(/[\u2190-\u21ff\u2600-\u27bf]/);
    }
  });

  it('isolates numbers and codes in bidi isolates with tabular figures', () => {
    expect(inventoryPage).toContain('<bdi>');
    expect(supplyPage).toContain('<bdi>');
    expect(inventoryCss).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(supplyCss).toMatch(/font-variant-numeric:\s*tabular-nums/);
    // Every table/column cell that prints a quantity is wrapped in a bdi.
    expect(inventoryPage).toMatch(/<bdi>\{fmt\(r\.on_hand_base\)\}<\/bdi>/);
    expect(inventoryPage).toMatch(/<bdi>\{fmt\(r\.available_base\)\}<\/bdi>/);
  });
});
