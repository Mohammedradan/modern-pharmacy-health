import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const read = name => readFileSync(join(publicDir, name), 'utf8');

test('auth controls retain a visible keyboard focus indicator', () => {
  const auth = read('auth.css');
  const design = read('design.css');

  assert.match(auth,
    /\.auth-page \.auth-content :where\(input, select, textarea, button, a, \[role="button"\], \[tabindex\]\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--brand\);[^}]*outline-offset:\s*2px;/s);
  // The shared platform sheet resets input outlines on :focus; the auth rule
  // deliberately has enough specificity to preserve the keyboard-only ring.
  assert.match(design, /body :is\(\.page, \.auth-content, dialog\) :is\(input,select,textarea\):focus/);
  assert.match(auth, /\.category-card:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--brand\);[^}]*outline-offset:\s*2px;/s);
});

test('auth password and action controls meet the 44px touch target floor', () => {
  const auth = read('auth.css');

  assert.match(auth,
    /#toggle-password\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*min-height:\s*44px;/s);
  assert.match(auth,
    /@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.auth-page \.auth-content :where\(button, a, \[role="button"\]\)\s*\{[^}]*min-height:\s*44px;/s);
});

test('all auth entry points load the refreshed stylesheet without changing their forms', () => {
  for (const page of ['login.html', 'register.html', 'enroll.html']) {
    const html = read(page);
    assert.match(html, /href="\/auth\.css\?v=20261220a"/, page);
    assert.match(html, /href="\/design\.css\?v=20261220e"/, page);
    assert.match(html, /class="auth-content"/, page);
  }
});
