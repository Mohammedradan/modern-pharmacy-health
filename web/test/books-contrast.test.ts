import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Accounting-screen contrast and style guardrails. Values are resolved from the real
// token sources (style.css for the themed palette, design-tokens.css for the light base).
const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'style.css')) ? cwd : resolve(cwd, 'web');
const repoRoot = resolve(webRoot, '..');
const read = (path: string) => readFileSync(path, 'utf8');

function declarations(source: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value) values[name] = value.trim();
  }
  return values;
}

const styleSource = read(join(webRoot, 'src', 'style.css'));
const tokenSource = read(join(repoRoot, 'server', 'public', 'design-tokens.css'));
const darkBlock = styleSource.match(/:root:is\(\[data-theme="dark"\],\s*\.theme-dark\)\s*\{([^}]*)\}/s)?.[1] ?? '';
const darkOwn = declarations(darkBlock);
const lightOwn = declarations(styleSource.replace(/:root:is\([^{]*\{[^}]*\}/gs, ''));
const tokens = declarations(tokenSource);
const light = { ...tokens, ...lightOwn };
const dark = { ...light, ...darkOwn };

function resolveColor(name: string, scope: Record<string, string>, depth = 0): string {
  if (depth > 12) throw new Error('Token cycle at ' + name);
  const raw = scope[name];
  if (!raw) throw new Error('Missing token ' + name);
  const ref = /^var\((--[a-z0-9-]+)(?:\s*,[^)]*)?\)$/i.exec(raw);
  if (ref?.[1]) return resolveColor(ref[1], scope, depth + 1);
  return raw;
}

function luminance(hex: string): number {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error('Not a six-digit colour: ' + hex);
  const channels = [0, 2, 4].map(start => {
    const channel = Number.parseInt(value.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

const pairs: [string, string, string][] = [
  // [label, text token, background token]
  ['draft badge', '--status-neutral-text', '--status-neutral-bg'],
  ['posted badge', '--status-success-text', '--status-success-bg'],
  ['reversed badge', '--status-warning-text', '--status-warning-bg'],
  ['balance-check badge', '--status-danger-text', '--status-danger-bg'],
  ['primary action', '--brand-action-text', '--brand-action-bg'],
  ['body text on surface', '--ink', '--surface'],
  ['muted text on surface', '--muted', '--surface'],
  ['muted text on balance strip', '--muted', '--surface-muted'],
  ['accent link on surface', '--brand', '--surface'],
  ['body text on page', '--ink', '--page'],
];

describe('accounting screen contrast (WCAG >= 4.5)', () => {
  for (const [label, text, background] of pairs) {
    it(`light: ${label}`, () => {
      expect(contrast(resolveColor(text, light), resolveColor(background, light))).toBeGreaterThanOrEqual(4.5);
    });
    it(`dark: ${label}`, () => {
      expect(contrast(resolveColor(text, dark), resolveColor(background, dark))).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe('accounting screen styles', () => {
  const books = read(join(webRoot, 'src', 'books', 'books.css'));
  const sources = [
    'Books.tsx',
    'Dialogs.tsx',
    'model.ts',
    'journal-draft.ts',
  ].map(file => [file, read(join(webRoot, 'src', 'books', file))] as const);

  it('uses no physical-direction or physical-size declarations', () => {
    const physical =
      /(^|[;{\s])(?:min-|max-)?(?:width|height)\s*:|(?:^|[;{\s])(?:margin|padding|inset|border)-(?:top|bottom|left|right)(?:-[a-z]+)?\s*:|(?:^|[;{\s])(?:top|bottom|left|right)\s*:|text-align\s*:\s*(?:left|right)\b/gm;
    const css = books.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css.match(physical) ?? []).toEqual([]);
  });

  it('uses no emoji, no retired tokens and no new hex colours in the books CSS', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    expect(emoji.test(books)).toBe(false);
    expect(books).not.toMatch(/--accent-soft|--surface-elevated/);
    expect(books).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    // Warning, info and success lines are not visible borders in the dark theme.
    expect(books).not.toMatch(/border(?:-[a-z]+)?\s*:[^;]*var\(--(?:warning|info|success)-line\)/);
  });

  it('keeps the component TSX free of emoji and physical inline styles', () => {
    for (const [file, source] of sources) {
      expect(/\p{Extended_Pictographic}/u.test(source), file).toBe(false);
      expect(source, file).not.toMatch(/style=\{\{[^}]*\b(?:left|right|width|height):/);
    }
  });

  it('wraps numeric and date output in left-to-right isolates', () => {
    const dialogs = sources.find(([file]) => file === 'Dialogs.tsx')![1];
    expect(dialogs).toMatch(/<bdi dir="ltr" className="tabular-nums">\{l\.account_code\}<\/bdi>/);
    expect(dialogs).toMatch(/<bdi dir="ltr" className="tabular-nums">\{j\.posting_date\}<\/bdi>/);
  });

  it('keeps the dialog footer inside the DialogFrame footer slot with safe-area padding', () => {
    const dialogs = sources.find(([file]) => file === 'Dialogs.tsx')![1];
    expect(dialogs).toMatch(/footer=\{/);
    expect(books).toMatch(/env\(safe-area-inset-bottom\)/);
  });
});
