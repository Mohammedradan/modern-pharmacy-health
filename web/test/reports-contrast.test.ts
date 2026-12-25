import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const read = (path: string) => readFileSync(join(webRoot, path), 'utf8');

const reportsCss = read('src/reports/reports.css');
const tokensCss = read('../server/public/design-tokens.css');
const styleCss = read('src/style.css');

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '');
const printStart = reportsCss.search(/\n@media print\b/);
const screenCss = reportsCss.slice(0, printStart);
const printCss = reportsCss.slice(printStart);

function declarations(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value) values[name] = value.trim();
  }
  return values;
}

const darkBlock = styleCss.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '';
const light = { ...declarations(tokensCss), ...declarations(styleCss.replace(darkBlock, '')) };
const dark = { ...light, ...declarations(darkBlock) };

function resolveToken(name: string, table: Record<string, string>): string {
  let value = table[name] ?? light[name] ?? '';
  for (let depth = 0; depth < 5; depth += 1) {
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

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function ratio(table: Record<string, string>, foreground: string, background: string): number {
  return contrast(resolveToken(foreground, table), resolveToken(background, table));
}

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^{}]*)\\}`, 's').exec(source);
  if (!match) throw new Error(`Missing CSS rule: ${selector}`);
  return match[1]!;
}

const reportSources = readdirSync(join(webRoot, 'src', 'reports'))
  .filter((name) => /\.(tsx?|css)$/.test(name))
  .map((name) => ({ name, source: read(join('src', 'reports', name)) }));

describe('reports stylesheet isolation', () => {
  it('never declares a physical box property, only logical ones', () => {
    const physical = /\b(width|height|min-width|max-width|min-height|max-height|margin-(top|right|bottom|left)|padding-(top|right|bottom|left)|border-(top|right|bottom|left)(-[a-z]+)?|top|right|bottom|left|float)\s*:/i;
    const offenders: string[] = [];
    for (const [index, line] of reportsCss.split('\n').entries()) {
      if (!/^\s*[a-z-]+\s*:/.test(line)) continue;
      const declaration = line.slice(0, line.indexOf(';') + 1 || undefined);
      if (physical.test(declaration)) offenders.push(`${index + 1}: ${line.trim()}`);
    }
    expect(offenders).toEqual([]);
    expect(reportsCss).toMatch(/\.reports \{[^}]*min-inline-size:\s*0/);
    expect(reportsCss).toMatch(/inline-size:\s*min\(92vw, 560px\)/);
    expect(reportsCss).toMatch(/block-size:\s*20px/);
    expect(reportsCss).toMatch(/padding-inline:/);
  });

  it('takes every screen colour from the shared tokens', () => {
    const code = stripComments(screenCss);
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(code).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/i);
    expect(code).not.toMatch(/\b(white|black|red|green|orange)\b/i);
    for (const token of ['--surface', '--surface-muted', '--line', '--line-strong', '--line-control', '--ink', '--ink-2', '--muted', '--brand-action-bg', '--brand-action-text', '--brand-soft', '--brand-hover']) {
      expect(screenCss, token).toContain(`var(${token})`);
    }
    expect(rule(screenCss, ".reports .reports-tabs button[aria-pressed='true']"))
      .toMatch(/background:\s*var\(--brand-action-bg\)[\s\S]*color:\s*var\(--brand-action-text\)/);
    expect(rule(screenCss, ".reports-quick button[aria-pressed='true']"))
      .toMatch(/background:\s*var\(--brand-soft\)[\s\S]*color:\s*var\(--brand-hover\)/);
  });

  it('never borrows a light-only *-line token for a dark-mode border', () => {
    for (const banned of ['--accent-soft', '--surface-elevated', '--warning-line', '--info-line', '--success-line', '--danger-line', '--teal-line', '--purple-line', '--brand-line']) {
      expect(reportsCss, banned).not.toContain(banned);
    }
    const borderColours = [...reportsCss.matchAll(/border(?:-[a-z-]+)?-color:\s*([^;]+);|border(?:-[a-z-]+)?:\s*[^;]*?(var\(--[a-z0-9-]+\))/gi)]
      .map((match) => match[1] ?? match[2] ?? '');
    for (const colour of borderColours) {
      if (!colour.startsWith('var(')) continue;
      expect(colour).not.toMatch(/var\(--(warning|info|success|danger|teal|purple|brand)-line\)/);
    }
  });

  it('keeps the 44px control height and the mobile dock clearance', () => {
    expect(resolveToken('--control-h', light)).toBe('44px');
    expect(reportsCss).toMatch(/min-block-size:\s*var\(--control-h\)/);
    const narrowStart = reportsCss.search(/\n@media \(max-width: 820px\)/);
    expect(narrowStart).toBeGreaterThan(0);
    const narrow = reportsCss.slice(narrowStart, printStart);
    expect(narrow).toContain('var(--mobile-dock-clearance)');
    expect(narrow).toContain('env(safe-area-inset-bottom)');
    expect(narrow).not.toMatch(/min-block-size:\s*calc/);
    expect(narrow).not.toMatch(/block-size:\s*(?!100%)\S+/);
  });
});

describe('reports print contract', () => {
  it('prints white paper with black ink even when the app is in dark mode', () => {
    expect(printCss).toMatch(/html,\s*body \{[^}]*background:\s*white/);
    expect(printCss).toMatch(/\.reports,\s*\.reports \* \{[^}]*color:\s*black !important[\s\S]*background:\s*transparent !important/);
    expect(printCss).toMatch(/color-scheme:\s*light/);
    expect(contrast('#000000', '#ffffff')).toBeGreaterThanOrEqual(21);
  });

  it('hides the application chrome and keeps the sheet as the only content', () => {
    const hidden = rule(printCss, '.staff-layout > aside,\n  .staff-layout > header,\n  .staff-layout .dock,\n  .staff-layout dialog,\n  .staff-layout .drawer,\n  .reports-head,\n  .reports-tabs,\n  .reports-tab-hint,\n  .reports-filters,\n  .reports-block-bar,\n  .reports-actions,\n  .reports-hint,\n  .cell-label');
    expect(hidden).toMatch(/display:\s*none !important/);
    // The letterhead exists in the DOM on screen but only becomes visible on paper.
    expect(rule(screenCss, '.reports-print-head')).toMatch(/display:\s*none/);
    expect(rule(printCss, '.reports-print-head')).toMatch(/display:\s*block/);
  });

  it('uses paper units, avoids split rows and repeats the table header', () => {
    expect(printCss).toMatch(/@page \{\s*size:\s*A4;\s*margin:\s*12mm;/);
    expect(printCss).toMatch(/font-size:\s*[\d.]+pt/);
    expect(printCss).toMatch(/padding:\s*[\d.]+mm [\d.]+mm/);
    expect(rule(printCss, '.reports tr')).toMatch(/break-inside:\s*avoid/);
    expect(rule(printCss, '.reports thead')).toMatch(/display:\s*table-header-group/);
    expect(printCss).toMatch(/\.reports-stat,\s*\.reports \.panel,\s*\.reports-card,\s*\.reports-notes \{[^}]*break-inside:\s*avoid/);
    expect(printCss).not.toMatch(/\bpx\b/);
  });
});

describe('reports module hygiene', () => {
  it('ships no emoji, no raster images and only sprite icons', () => {
    for (const { name, source } of reportSources) {
      expect(source, name).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(source, name).not.toContain('<img');
    }
    const tsx = reportSources.filter((file) => file.name.endsWith('.tsx'));
    expect(tsx.length).toBeGreaterThan(0);
    for (const { name, source } of tsx) {
      for (const [, icon] of source.matchAll(/name="([a-z-]+)"|icon="([a-z-]+)"/g)) void icon;
      expect(source, name).not.toMatch(/url\(/);
    }
    expect(read('src/reports/ReportsScreen.tsx')).toMatch(/icon="download"/);
    expect(read('src/reports/ReportsScreen.tsx')).toMatch(/icon="print"/);
  });

  it('keeps end-user copy free of technical jargon', () => {
    for (const { name, source } of reportSources) {
      const arabicStrings = [...source.matchAll(/'([^'\n]*[\u0600-\u06ff][^'\n]*)'/g)].map((match) => match[1]!);
      for (const text of arabicStrings) {
        expect(text, name).not.toMatch(/\bAPI\b/i);
        expect(text, name).not.toMatch(/وحدة صغرى|subunit|minor/);
      }
    }
  });

  it('renders numbers in an LTR isolate with tabular digits', () => {
    const screen = read('src/reports/ReportsScreen.tsx');
    expect(screen).toMatch(/<bdi dir=\{/);
    expect(read('src/reports/ReportsPrintHeader.tsx')).toMatch(/<bdi dir="ltr">/);
    expect(rule(reportsCss, '.reports-result bdi')).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });

  it('declares the print letterhead fields that the screen feeds it', () => {
    const head = read('src/reports/ReportsPrintHeader.tsx');
    for (const field of ['pharmacyName', 'filterLabels', 'extractedAt', 'reportTitle']) {
      expect(head, field).toContain(field);
    }
    expect(head).toMatch(/className="reports-print-head"/);
  });
});

describe('reports contrast', () => {
  const textPairs: Array<[string, string]> = [
    ['--ink', '--surface'],
    ['--ink', '--surface-muted'],
    ['--ink-2', '--surface'],
    ['--ink-2', '--surface-muted'],
    ['--muted', '--surface'],
    ['--muted', '--surface-muted'],
    ['--brand', '--surface'],
    ['--brand', '--surface-muted'],
    ['--brand-hover', '--brand-soft'],
    ['--brand-action-text', '--brand-action-bg'],
    ['--success', '--surface'],
    ['--success', '--surface-muted'],
    ['--warning', '--surface'],
    ['--warning', '--surface-muted'],
    ['--danger', '--surface'],
    ['--danger', '--surface-muted'],
    ['--info', '--surface'],
    ['--info', '--surface-muted'],
    ['--teal', '--surface'],
    ['--purple', '--surface'],
    ['--purple', '--surface-muted'],
  ];

  it('keeps every reports text pair at 4.5:1 or better in both themes', () => {
    for (const [foreground, background] of textPairs) {
      expect(ratio(light, foreground, background), `light ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(dark, foreground, background), `dark ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the pastel indicator pairs readable in both themes', () => {
    const pairs: Array<[string, string]> = [
      ['--success', '--success-soft'],
      ['--warning', '--warning-soft'],
      ['--danger', '--danger-soft'],
      ['--info', '--info-soft'],
      ['--teal', '--teal-soft'],
      ['--purple', '--purple-soft'],
    ];
    for (const [foreground, background] of pairs) {
      expect(ratio(light, foreground, background), `light ${foreground}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(dark, foreground, background), `dark ${foreground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('treats structural lines as non-text and every control border as a 3:1 boundary', () => {
    for (const theme of [light, dark]) {
      expect(ratio(theme, '--line-control', '--surface')).toBeGreaterThanOrEqual(3);
      expect(ratio(theme, '--line-control', '--surface-muted')).toBeGreaterThanOrEqual(3);
      // Structural separators may sit below 3:1 only because nothing depends on them.
      expect(ratio(theme, '--line', '--surface')).toBeLessThan(2.5);
      expect(ratio(theme, '--line-strong', '--surface')).toBeLessThan(2.5);
    }
  });
});
