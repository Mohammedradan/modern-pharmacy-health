import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const design=readFileSync(new URL('../public/design.css',import.meta.url),'utf8');
const receiving=readFileSync(new URL('../public/receiving.css',import.meta.url),'utf8');
const tabletShell=design.match(/@media\s*\(max-width:\s*991px\)\s*\{[^}]*\}/s)?.[0] ?? '';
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

test('the shell switches layout at the visual reference 992px step',()=>{
  // The visual reference is responsive at 320/375/390/768/992/1440: the
  // desktop rail starts at 992px and the mobile drawer covers up to 991px.
  // CSS and the matchMedia switches in the shell scripts must move together.
  const shell=readFileSync(new URL('../public/platform-shell.css',import.meta.url),'utf8');
  assert.match(shell,/@media \(min-width: 992px\)/,'desktop rail from 992px');
  assert.match(shell,/@media \(max-width: 991px\)/,'mobile drawer up to 991px');
  const shellJs=readFileSync(new URL('../public/platform-shell.js',import.meta.url),'utf8');
  assert.match(shellJs,/matchMedia\('\(max-width: 991px\)'\)/,
    'platform-shell.js drawer switch stays in lockstep with the CSS step');
  const adminJs=readFileSync(new URL('../public/admin-shell.js',import.meta.url),'utf8');
  assert.match(adminJs,/matchMedia\('\(max-width: 991px\)'\)/,
    'admin-shell.js drawer switch stays in lockstep with the CSS step');
  const react=readFileSync(new URL('../../web/src/style.css',import.meta.url),'utf8');
  assert.match(react,/@media \(max-width: 991px\)/,'React shell uses the same 991px step');
});
