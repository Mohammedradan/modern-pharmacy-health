import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const read = name => readFileSync(join(publicDir, name), 'utf8');
const pages = () => readdirSync(publicDir).filter(name => name.endsWith('.html'));
const styles = () => readdirSync(publicDir).filter(name => name.endsWith('.css'));

test('core design tokens are declared exactly once in the canonical stylesheet', () => {
  const design = read('design-tokens.css');
  for (const token of [
    '--brand:', '--brand-hover:', '--brand-soft:', '--brand-line:',
    '--page:', '--rail-color:', '--teal:', '--ink:', '--muted-2:',
    '--radius-control:', '--radius-card:', '--focus-ring:', '--motion-fast:'
  ]) {
    const count = design.split(token).length - 1;
    assert.equal(count, 1, token + ' must appear exactly once in design-tokens.css (found ' + count + ')');
  }
  assert.match(read('design.css'), /--rail:\s*var\(--rail-color\)/,
    'legacy platform --rail remains a compatibility alias to the canonical color');
});

test('no legacy identity hexes survive in styles, pages or the Android shell', () => {
  // navy/teal/gray values from the pre-unification palette (UI audit),
  // including the Android shell's former teal set.
  const legacy = /0f4c81|0b3b66|eaf1f8|c9d9ea|a94442|f5f7fa|0b1b32|f3f6fa|087b68|172b43|073e45|142f32|526766|f5f8f7/i;
  for (const name of [...styles(), ...pages()]) {
    const match = legacy.exec(read(name));
    assert.ok(!match, `${name} still contains legacy identity value ${match?.[0]}`);
  }
  const mainActivity = readFileSync(
    new URL('../../android/src/com/modernpharmacy/app/MainActivity.java', import.meta.url), 'utf8'
  );
  assert.ok(!legacy.test(mainActivity), 'MainActivity must use the shared brand palette');
  const brand = /--brand:\s*(#[0-9a-f]{6})/i.exec(read('design-tokens.css'))?.[1];
  assert.ok(brand, 'expected a hex --brand value in design.css');
  assert.match(mainActivity, new RegExp(`BRAND = 0xff${brand.slice(1)}`, 'i'),
    'Android brand must match design.css --brand');
  assert.ok(!/0xff2563eb/i.test(mainActivity), 'retired blue brand must not return');
  // The sidebar logo tile is part of the shared identity, not a legacy holdout.
  const mark = read('pharmacy.svg');
  assert.ok(!legacy.test(mark), 'pharmacy.svg must use the shared brand palette');
  assert.ok(mark.includes(`#${brand.slice(1)}`),
    'pharmacy.svg logo tile must match design-tokens.css --brand');
});

test('every page theme-color matches the canonical --rail-color token', () => {
  const design = read('design-tokens.css');
  const railCount = design.split('--rail-color:').length - 1;
  assert.equal(railCount, 1, '--rail-color must be declared once');
  const rail = /--rail-color:\s*(#[0-9a-f]{6})/i.exec(design)?.[1];
  assert.ok(rail, 'expected a hex --rail-color value');
  for (const name of pages()) {
    const meta = /theme-color" content="(#[0-9a-f]{6})"/i.exec(read(name))?.[1];
    assert.equal(meta?.toLowerCase(), rail.toLowerCase(), name + ' theme-color');
  }
});

test('font stacks reference only shipped families', () => {
  assert.ok(!read('design.css').includes('IBM Plex Sans Arabic'),
    'design.css must not request the unloaded IBM Plex Sans Arabic');
  assert.ok(!read('storefront.css').includes('IBM Plex Sans Arabic'),
    'storefront.css must not request the unloaded IBM Plex Sans Arabic');
  assert.match(read('storefront.css'), /@font-face\{font-family:Alexandria/,
    'Alexandria remains the shipped webfont');
});
