import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const design=readFileSync(new URL('../public/design.css',import.meta.url),'utf8');
const receiving=readFileSync(new URL('../public/receiving.css',import.meta.url),'utf8');
const tabletShell=design.match(/@media\s*\(max-width:\s*1024px\)\s*\{[^}]*\}/s)?.[0] ?? '';
const narrowReceiving=receiving.match(/@media\s*\(max-width:\s*760px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

test('goods receiving keeps its two-column layout on tablets above 760px',()=>{
  assert.doesNotMatch(tabletShell,/\.receiving-grid\s*\{/);
  assert.match(narrowReceiving,/\.receiving-grid\s*\{\s*grid-template-columns:\s*1fr/);
});
