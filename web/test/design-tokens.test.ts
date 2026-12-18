/**
 * The React dashboard shares one visual identity with the platform UI.
 * `server/public/design.css` owns the palette and the radius / spacing / type
 * ladders; `web/src/style.css` mirrors them so the optional dashboard matches
 * the staff screens instead of carrying a second theme.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs from `web/`; fall back to `web/` under the repo root when invoked
// from the repository top level. Shared tokens live in server/public/design.css.
const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const srcDir = join(webRoot, 'src');
const design = readFileSync(resolve(webRoot, '../server/public/design.css'), 'utf8');
const style = readFileSync(join(srcDir, 'style.css'), 'utf8');
const components = readFileSync(join(srcDir, 'ui', 'components.css'), 'utf8');
const careStyle = readFileSync(join(srcDir, 'care', 'care.css'), 'utf8');
const storeStyle = readFileSync(join(srcDir, 'store', 'store.css'), 'utf8');
const platformShell = readFileSync(resolve(webRoot, '../server/public/platform-shell.css'), 'utf8');

const tokens = (source: string): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const match of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (!name || !value) continue;
    if (!(name in map)) map[name] = value.trim();
  }
  return map;
};

function relativeLuminance(hex: string): number {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error(`Invalid hex color: ${hex}`);
  const channels = [0, 2, 4].map((start) => {
    const channel = Number.parseInt(value.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrastRatio(foreground: string, background: string): number {
  const values = [relativeLuminance(foreground), relativeLuminance(background)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });

describe('shared design identity', () => {
  it('mirrors the server/public/design.css palette and ladders', () => {
    const shared = tokens(design);
    const own = tokens(style);
    const names = [
      '--brand', '--brand-hover', '--brand-soft', '--brand-line',
      '--teal', '--teal-soft', '--teal-line',
      '--ink', '--ink-2', '--page', '--surface', '--surface-muted',
      '--muted', '--line', '--line-strong', '--line-control',
      '--danger', '--danger-soft', '--danger-line',
      '--success', '--success-soft', '--warning', '--warning-soft',
      '--info', '--info-soft',
      '--radius-dot', '--radius-sm', '--radius-control', '--radius-panel',
      '--radius-card', '--radius-dialog', '--radius-pill',
      '--s-2xs', '--s1', '--s-xs', '--s2', '--s-sm', '--s3', '--s-md',
      '--s4', '--s-lg', '--s5', '--s6', '--s8',
      '--text-2xs', '--text-xs', '--text-sm', '--text-md', '--text-base', '--text-lg',
    ];
    for (const name of names) {
      expect(own[name], name).toBe(shared[name]);
    }
  });

  it('keeps shared rail, shadows and the effective focus ring aligned', () => {
    const shared = tokens(design);
    const own = tokens(style);
    for (const name of ['--rail-2', '--rail-line', '--rail-text', '--rail-muted', '--rail-accent', '--shadow-sm', '--shadow-md', '--focus-ring']) {
      expect(own[name], name).toBe(shared[name]);
    }
    // --rail means a color on the platform but a responsive width in React.
    expect(own['--rail-color']).toBe(shared['--rail']);
    expect([...style.matchAll(/--focus-ring\s*:/g)]).toHaveLength(1);
  });

  it('retires the old dashboard palette and rails color', () => {
    const legacy = /#047b72|#10263f|#63748a|#e3ebf1|#f3f7fa|#102841/i;
    for (const file of [...cssFiles(srcDir), join(webRoot, 'index.html')]) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(legacy);
    }
    // The dashboard body background and the page token stay in sync.
    expect(style).toMatch(/background:\s*var\(--page\)/);
    expect(readFileSync(join(webRoot, 'index.html'), 'utf8')).toContain('content="#0b2a26"');
  });

  it('maps radii, gaps and readable font sizes onto the shared ladders', () => {
    for (const file of cssFiles(srcDir)) {
      const source = readFileSync(file, 'utf8');
      const rawRadius = [...source.matchAll(/border-radius\s*:\s*([^;}]+)/g)].find(([, value]) => {
        const v = value.trim();
        if (v === '0' || v.startsWith('50%') || v.includes('var(--radius-')) return false;
        return /\d+px/.test(v);
      });
      expect(rawRadius?.[0], file).toBeUndefined();
      const rawGap = /(?<![-\w])gap\s*:\s*(?!var\()([^;}]*\d+px)/.exec(source);
      expect(rawGap?.[0], file).toBeUndefined();
      for (const match of source.matchAll(/font-size\s*:\s*([0-9]*\.?[0-9]+)px/g)) {
        expect(Number(match[1]), `${file}: ${match[0]}`).toBeGreaterThan(16);
      }
    }
  });

  it('keeps primary text, muted text, focus accents and control borders above WCAG contrast floors', () => {
    const shared = tokens(design);
    const own = tokens(style);
    const white = own['--surface']!;
    expect(contrastRatio(own['--brand']!, white)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(own['--muted']!, white)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(own['--teal']!, white)).toBeGreaterThanOrEqual(3);
    expect(own['--line-control']).toBe(shared['--line-control']);
    expect(contrastRatio(own['--line-control']!, white)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(shared['--line-control']!, shared['--surface']!)).toBeGreaterThanOrEqual(3);
    expect(design).toContain('border: 1px solid var(--line-control)');
    expect(platformShell).toContain('border: 1px solid var(--line-control)');
  });

  it('preserves button contrast and semantic feedback in both themes', () => {
    const light = tokens(style);
    const darkStart = style.indexOf(':root:is([data-theme="dark"], .theme-dark)');
    const dark = tokens(style.slice(darkStart));
    for (const theme of [light, dark]) {
      expect(contrastRatio(theme['--surface']!, theme['--brand']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme['--surface']!, theme['--brand-hover']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme['--brand-hover']!, theme['--brand-soft']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme['--brand-hover']!, theme['--brand-line']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme['--danger']!, theme['--danger-soft']!)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio('#ffffff', '#ba3434')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#ffffff', '#932c2c')).toBeGreaterThanOrEqual(4.5);
    expect(style).toContain('.ui-button:hover:not(:disabled)');
    expect(components).toContain('.ui-button.quiet:hover:not(:disabled)');
    expect(components).toContain('.ui-button.negative:hover:not(:disabled)');
    const darkSurfaceRule = style.match(/:root\[data-theme="dark"\] :where\(\.panel,[\s\S]*?\)\s*\{/)?.[0];
    expect(darkSurfaceRule).not.toContain('.ui-notice');
  });

  it('uses one tokenized keyboard focus recipe and a global reduced-motion policy', () => {
    expect(style.match(/:focus-visible/g)).toHaveLength(1);
    expect(style).toMatch(/:focus-visible\s*\{\s*outline:\s*3px solid var\(--teal\)/);
    expect(style).toContain('box-shadow: var(--focus-ring)');
    expect(style).toContain('@media (prefers-reduced-motion: reduce)');
    expect(style).toContain('animation-iteration-count: 1 !important');
    expect(style).toContain('transition-duration: 0.01ms !important');
    expect(careStyle).toMatch(/\.care-panel:focus\s*\{\s*outline:\s*3px solid var\(--teal\)/);
  });

  it('keeps coarse-pointer controls readable and touch-sized across customer and staff workspaces', () => {
    expect(style).toContain('@media (pointer: coarse)');
    expect(style).toContain('min-height: 44px');
    expect(style).toContain('font-size: var(--text-lg)');
    expect(style).toContain('.care-nav a');
    expect(style).toContain('.shop-user');
    expect(style).toContain('.dock a');
  });

  it('keeps the customer shopping dock fixed, safe-area aware and clear of page content', () => {
    expect(storeStyle).toMatch(/\.market \.customer-layout > \[role='navigation'\] \{[\s\S]*?position: fixed;[\s\S]*?padding-bottom: env\(safe-area-inset-bottom, 0px\);[\s\S]*?z-index: var\(--z-mobile-dock\);/);
    expect(storeStyle).toContain('padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px))');
    expect(storeStyle).toContain('min-height: 64px');
  });

  it('keeps the fixed mobile dock clear of focused content and device safe areas', () => {
    expect(style).toContain('--mobile-dock-clearance: 110px');
    expect(style).toContain('--z-mobile-dock: 20');
    expect(style).toContain('padding-bottom: calc(var(--mobile-dock-clearance) + env(safe-area-inset-bottom))');
    expect(style).toContain('scroll-padding-bottom: calc(var(--mobile-dock-clearance) + env(safe-area-inset-bottom))');
    expect(style).toContain('z-index: var(--z-mobile-dock)');
  });
});

it('defines the requested semantic surface and medical dark palette tokens', () => {
  const own = tokens(style);
  for (const name of [
    '--surface-base', '--surface-1', '--surface-2', '--text-primary',
    '--text-secondary', '--text-muted', '--border-interactive', '--focus-ring',
    '--brand-primary', '--brand-tonal', '--status-fefo-critical', '--status-fefo-warn',
    '--status-low-stock', '--status-rx-pending', '--status-success', '--status-info',
    '--status-whatsapp',
  ]) expect(own[name], name).toBeTruthy();
  expect(style).toContain('--page: #0a1715');
  expect(style).toContain('--surface: #12211e');
  expect(style).toContain('--surface-muted: #1a2f2b');
});

it('keeps dark medical surfaces, text and interactive borders above WCAG contrast floors', () => {
  const darkStart = style.indexOf(':root:is([data-theme="dark"], .theme-dark)');
  expect(darkStart).toBeGreaterThan(-1);
  const dark = tokens(style.slice(darkStart));
  expect(contrastRatio(dark['--ink']!, dark['--page']!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(dark['--muted']!, dark['--page']!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(dark['--line-control']!, dark['--surface']!)).toBeGreaterThanOrEqual(3);
  expect(contrastRatio(dark['--brand']!, dark['--surface']!)).toBeGreaterThanOrEqual(4.5);
});
