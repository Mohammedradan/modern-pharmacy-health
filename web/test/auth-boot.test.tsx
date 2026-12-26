import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// End-to-end guard for the reported bottleneck: opening `/app/dashboard` while
// signed out must (1) call `/api/v1/auth/session` exactly once, (2) hand over to
// the login screen inside the same document, and (3) still render the form.
const session = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/platform-api', () => ({
  api: { session, request: vi.fn(), logout: vi.fn() },
}));

import Access from '../src/access/Access';
import { resume } from '../src/access/model';
import { loadWorkspace } from '../src/dashboard';
import { invalidateSession } from '../src/lib/session-store';
import { onClientNavigation } from '../src/lib/navigation';

afterEach(() => {
  cleanup();
  invalidateSession();
  session.mockReset();
  history.replaceState(null, '', '/');
});

it('reads the session once across the guard and the login screen', async () => {
  history.replaceState(null, '', '/app/dashboard');
  session.mockResolvedValue({ authenticated: false });
  const transitions: string[] = [];
  const stop = onClientNavigation((url) => transitions.push(url));

  await loadWorkspace('/app/dashboard');

  // Client-side hand-over: the document and its already-fetched assets survive.
  expect(transitions).toEqual(['/app/login?returnTo=%2Fapp%2Fdashboard']);
  expect(location.pathname).toBe('/app/login');
  expect(session).toHaveBeenCalledTimes(1);

  render(<Access mode="login" />);
  await screen.findByLabelText('كلمة المرور');
  expect(screen.getByLabelText('رقم الهاتف أو البريد الإلكتروني')).toBeTruthy();
  // The access screen reused the boot answer instead of re-reading the session.
  expect(session).toHaveBeenCalledTimes(1);

  stop();
});

it('keeps returnTo for a deep staff link so the user lands where they aimed', async () => {
  history.replaceState(null, '', '/app/pos');
  session.mockResolvedValue({ authenticated: false });
  const transitions: string[] = [];
  const stop = onClientNavigation((url) => transitions.push(url));

  await loadWorkspace('/app/pos');

  expect(transitions).toEqual(['/app/login?returnTo=%2Fapp%2Fpos']);
  expect(session).toHaveBeenCalledTimes(1);
  stop();
});

it('resumes an authenticated session at the screen it asked for', async () => {
  session.mockResolvedValue({
    authenticated: true,
    user: { id: 'owner', roles: ['owner'], permissions: ['sales.sale.read'] },
  });
  await expect(resume('/app/pos')).resolves.toBe('/app/pos');
  // A screen the account cannot open falls back to its own landing page.
  session.mockReset();
  invalidateSession();
  session.mockResolvedValue({
    authenticated: true,
    user: { id: 'owner', roles: ['owner'], permissions: [] },
  });
  await expect(resume('/app/pos')).resolves.toBe('/app/dashboard');
});
