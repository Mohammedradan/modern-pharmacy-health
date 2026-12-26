/**
 * Readiness contract for the document placeholder.
 *
 * Every screen renders `.message` inside `#root` until it is ready, and browser
 * acceptance suites treat "`#root` has content but no `.message`" as a mounted
 * workspace. The static document shell and the lazy-route fallback must publish
 * the same marker, otherwise a half-booted document (placeholder still on screen
 * while the route chunk or the workspace request resolves) looks ready and the
 * assertions that follow inspect an empty shell.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BootScreen } from '../src/ui/boot';

// Vitest runs from `web/`; fall back to `web/` under the repo root when invoked
// from the repository top level.
const cwd = process.cwd();
const webRoot = existsSync(join(cwd, 'src', 'boot.css')) ? cwd : resolve(cwd, 'web');

describe('boot placeholder', () => {
  it('publishes the loading marker in the static document shell', () => {
    const document = readFileSync(join(webRoot, 'index.html'), 'utf8');
    expect(document).toMatch(/<div id="root"[^>]*>\s*<div class="boot-screen message">/);
  });

  it('keeps the loading marker on the lazy route fallback', () => {
    const { container } = render(<BootScreen />);
    const placeholder = container.firstElementChild as HTMLElement;
    expect(placeholder.className.split(' ')).toContain('boot-screen');
    expect(placeholder.className.split(' ')).toContain('message');
    expect(placeholder.querySelector('.boot-card')).not.toBeNull();
    expect(placeholder.textContent).toBe('جارٍ تحميل التطبيق…');
  });

  it('reserves the auth card box without picking up the message margins', () => {
    const boot = readFileSync(join(webRoot, 'src', 'boot.css'), 'utf8');
    // `.message` centers a short notice with a 25vh margin; the placeholder
    // centers its own card, so that margin must be cancelled or the reserved
    // box shifts by a quarter of the viewport.
    expect(boot).toMatch(/\.boot-screen\.message\s*\{[^}]*margin:\s*0/);
  });
});
