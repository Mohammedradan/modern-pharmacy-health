import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../public/', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');

test('shared action dialogs are exported with accessible confirm and reason flows', () => {
  const shell = read('platform-shell.js');
  assert.match(shell, /export function confirmDialog\(/);
  assert.match(shell, /export function promptDialog\(/);
  assert.match(shell, /dialog\.showModal\(\)/);
  assert.match(shell, /event\.preventDefault\(\);\s*finish\(mode === 'confirm' \? false : null\)/);
  assert.match(read('design.css'), /dialog\.action-dialog \.action-dialog-input/);
});

test('high-impact pharmacy workflows no longer use browser-native confirm or prompt boxes', () => {
  const workflows = [
    'branches-admin.js', 'staff-admin.js', 'categories-admin.js',
    'customer-account-admin.js', 'catalog-browser.js', 'entity-portal.js',
    'purchasing.js', 'courier.js', 'operations.js', 'pos.js',
    'treatment-review.js', 'treatment-request.js', 'support-ui.js'
  ];
  for (const name of workflows) {
    const source = read(name);
    assert.doesNotMatch(source, /window\.(?:confirm|prompt)\s*\(/, name + ' must use the in-app dialog');
    assert.match(source, /confirmDialog|promptDialog/, name + ' must import the shared dialog API');
  }
});

test('treatment rejection asks through a destructive confirmation that starts on cancel', () => {
  const shell = read('platform-shell.js');
  assert.match(shell, /destructive \? cancel : submit\)\)\.focus\(\)/);
  assert.match(shell, /if \(destructive\) dialog\.setAttribute\('role', 'alertdialog'\)/);
  assert.match(read('treatment-review.js'), /await confirm\('تأكيد رفض طلب العلاج[^)]*destructive:true/);
});
