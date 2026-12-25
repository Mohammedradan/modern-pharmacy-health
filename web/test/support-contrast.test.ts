/**
 * Batch 5B style audit for the support desk.
 *
 * The frozen suites still own the shared identity: `design-tokens.test.ts`
 * locks the ladders, `dark-theme-contrast.test.ts` locks the `.desk-bar`
 * inverse recipe and the count badge. This file only covers what this package
 * must not regress:
 *  - no light-only *-line token is used as a dark-mode border,
 *  - every desk badge/chip pair keeps ≥ 4.5:1 in both themes,
 *  - the stylesheet stays strictly logical (no physical long-hand box
 *    properties, so the RTL layout keeps mirroring),
 *  - no raw hex, borrowed accent surface or emoji enters the workspace,
 *  - numbers, order codes and dates stay isolated with tabular figures.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

const supportCss = read('src/support/support.css');
const supportPage = read('src/support/Support.tsx');
const tokensCss = read('../server/public/design-tokens.css');
const styleCss = read('src/style.css');

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');

function declarations(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [, name, value] of stripComments(source).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value) values[name] = value.trim();
  }
  return values;
}

const darkBlock =
  styleCss.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '';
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

describe('support desk dark-mode and contrast audit', () => {
  it('never borrows a light-only *-line token for a dark-mode border', () => {
    const code = stripComments(supportCss);
    for (const banned of ['--warning-line', '--info-line', '--success-line'])
      expect(code, banned).not.toContain(banned);
    const borderValues = [...code.matchAll(/border(?:-[a-z-]+)?(?:-color)?:\s*([^;]+);/gi)].map(
      (match) => match[1] ?? '',
    );
    for (const value of borderValues)
      expect(value).not.toMatch(/var\(--(warning|info|success)-line\)/);
    // The dark-mode-safe edges the desk actually paints.
    expect(rule(supportCss, '.desk-card')).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(rule(supportCss, '.desk-chip')).toMatch(/border:\s*1px solid var\(--line-control\)/);
    expect(rule(supportCss, '.desk form.desk-status')).toMatch(
      /border-block-start:\s*1px solid var\(--line\)/,
    );
  });

  it('keeps every desk badge and chip pair at 4.5:1 or better in both themes', () => {
    const pairs: Array<[string, string]> = [
      ['--brand-hover', '--brand-soft'],
      ['--warning', '--warning-soft'],
      ['--muted', '--surface-muted'],
      ['--ink-2', '--surface-muted'],
      ['--ink', '--brand-soft'],
      ['--brand-hover', '--surface'],
      ['--inverse-surface-text', '--inverse-surface'],
      ['--count-badge-text', '--count-badge-bg'],
      ['--status-success-text', '--status-success-bg'],
      ['--status-danger-text', '--status-danger-bg'],
      ['--status-warning-text', '--status-warning-bg'],
    ];
    for (const [foreground, background] of pairs) {
      expect(ratio(light, foreground, background), `light ${foreground}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(dark, foreground, background), `dark ${foreground}`).toBeGreaterThanOrEqual(4.5);
    }
    // The exact pairs the desk paints, resolved from the shared tokens.
    expect(rule(supportCss, '.desk-badge')).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(rule(supportCss, '.desk-badge')).toMatch(/color:\s*var\(--muted\)/);
    expect(rule(supportCss, '.desk-badge.open,\n.desk-badge.in_progress')).toMatch(
      /background:\s*var\(--brand-soft\)[\s\S]*color:\s*var\(--brand-hover\)/,
    );
    expect(rule(supportCss, '.desk-badge.waiting_customer')).toMatch(/background:\s*var\(--warning-soft\)/);
    expect(rule(supportCss, '.desk-badge.waiting_customer')).toMatch(/color:\s*var\(--warning\)/);
    expect(rule(supportCss, '.desk-chip b')).toMatch(/background:\s*var\(--surface-muted\)/);
    expect(rule(supportCss, '.desk-chip b')).toMatch(/color:\s*var\(--ink-2\)/);
    // The frozen inverse bar and count badge recipe is untouched.
    expect(rule(supportCss, '.desk-bar')).toMatch(/background:\s*var\(--inverse-surface\)/);
    expect(rule(supportCss, '.desk-bar')).toMatch(/color:\s*var\(--inverse-surface-text\)/);
    expect(rule(supportCss, '.desk-bar > a,\n.desk-bar > button:not(.ui-button)')).toMatch(
      /color:\s*var\(--inverse-surface-text\)/,
    );
    expect(rule(supportCss, '.desk-bar b')).toMatch(/background:\s*var\(--count-badge-bg\)/);
    expect(rule(supportCss, '.desk-bar b')).toMatch(/color:\s*var\(--count-badge-text\)/);
  });

  it('declares only logical box properties', () => {
    const physical =
      /^(width|height|min-width|max-width|min-height|max-height|margin-(top|right|bottom|left)|padding-(top|right|bottom|left)|border-(top|right|bottom|left)(-[a-z]+)?|inset|top|right|bottom|left|float|clear)$/;
    const offenders: string[] = [];
    for (const [index, line] of stripComments(supportCss).split('\n').entries()) {
      const declaration = /^\s*([a-z-]+)\s*:/.exec(line);
      if (!declaration) continue;
      if (physical.test(declaration[1]!)) offenders.push(`${index + 1}: ${line.trim()}`);
    }
    expect(offenders).toEqual([]);
    expect(supportCss).toMatch(/min-inline-size:\s*0/);
    expect(supportCss).toMatch(/max-inline-size:\s*1160px/);
    expect(supportCss).toMatch(/min-block-size:\s*var\(--touch\)/);
    expect(supportCss).toMatch(/padding-block:\s*90px/);
    expect(supportCss).toMatch(/scroll-margin-block:\s*100px/);
  });

  it('never adds a raw palette value, a borrowed surface or an emoji', () => {
    const code = stripComments(supportCss);
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(code).not.toMatch(/--accent-soft|--surface-elevated/);
    expect(code).not.toMatch(/:\s*(white|black|red|green|orange)\b/i);
    const emoji = /\p{Extended_Pictographic}/u;
    expect(supportCss).not.toMatch(emoji);
    expect(supportPage).not.toMatch(emoji);
    // Icons come from the shared sprite through <Icon>, never from a text glyph.
    expect(supportPage).not.toMatch(/[\u2190-\u21ff\u2600-\u27bf]/);
    expect(supportPage).toMatch(/<Icon name="/);
  });

  it('isolates numbers, order codes and dates with tabular figures', () => {
    expect(supportPage).toContain('<bdi dir="ltr">');
    expect(supportCss).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(supportCss).toMatch(/\.desk-row bdi,\n\.desk-meta bdi,\n\.desk-bubble bdi \{/);
    expect(supportCss).toMatch(/min-block-size:\s*var\(--touch\)/);
    expect(supportCss).toContain('env(safe-area-inset-bottom, 0px)');
    expect(supportCss).toContain('@media (max-width: 820px)');
  });
});
