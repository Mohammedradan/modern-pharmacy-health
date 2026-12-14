import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const design=readFileSync(new URL('../public/design.css',import.meta.url),'utf8');
const receiving=readFileSync(new URL('../public/receiving.css',import.meta.url),'utf8');
const tabletShell=design.match(/@media\s*\(max-width:\s*1024px\)\s*\{[^}]*\}/s)?.[0] ?? '';
const narrowReceiving=receiving.match(/@media\s*\(max-width:\s*760px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

test('goods receiving keeps its two-column layout on tablets above 760px',()=>{
  assert.doesNotMatch(tabletShell,/\.receiving-grid\s*\{/);
  assert.match(narrowReceiving,/\.receiving-grid\s*\{\s*grid-template-columns:\s*1fr/);
});

test('no stylesheet defines a custom property as a copy of itself',()=>{
  // docs/full-ui-audit.md P0-A: `--danger-soft: var(--danger-soft)` silently
  // resolved every consumer to the inherited fallback and emptied the token.
  const publicDir=new URL('../public/',import.meta.url);
  const offenders=[];
  for(const file of readdirSync(publicDir).filter((f)=>f.endsWith('.css'))){
    const src=readFileSync(new URL(file,publicDir),'utf8');
    for(const m of src.matchAll(/--([a-z0-9-]+)\s*:\s*var\(--\1\s*\)/g)){
      offenders.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders,[]);
});
