import { afterEach, expect, it } from 'vitest';
import { login } from '../src/dashboard';
import { navigateClient, onClientNavigation } from '../src/lib/navigation';

// Regression guard for the 921 ms of wasted work in the Lighthouse trace:
// the unauthenticated guard must hand over to the login screen inside the same
// document, keeping `returnTo`, instead of reloading (which re-fetched the
// bundles, the session and the font).
afterEach(() => {
  history.replaceState(null, '', '/');
});

it('switches to the login screen client-side and preserves returnTo', () => {
  history.replaceState(null, '', '/app/dashboard');
  const seen: string[] = [];
  const stop = onClientNavigation((url) => seen.push(url));

  login();

  expect(location.pathname).toBe('/app/login');
  expect(location.search).toBe('?returnTo=%2Fapp%2Fdashboard');
  expect(seen).toEqual(['/app/login?returnTo=%2Fapp%2Fdashboard']);
  stop();
});

it('keeps the query string of a filtered dispatch screen in returnTo', () => {
  history.replaceState(null, '', '/app/orders?state=under_review');
  const stop = onClientNavigation(() => {});

  login();

  expect(location.pathname).toBe('/app/login');
  expect(location.search).toBe('?returnTo=%2Fapp%2Forders%3Fstate%3Dunder_review');
  stop();
});

it('does not reload when the guard fires twice on the login screen', () => {
  history.replaceState(null, '', '/app/dashboard');
  const seen: string[] = [];
  const stop = onClientNavigation((url) => seen.push(url));

  login();
  login();

  // The second call is a no-op transition, not a document replacement.
  expect(seen).toEqual([
    '/app/login?returnTo=%2Fapp%2Fdashboard',
    '/app/login?returnTo=%2Fapp%2Fdashboard',
  ]);
  expect(location.pathname).toBe('/app/login');
  stop();
});

it('reports an unhandled transition so callers fall back to a real navigation', () => {
  history.replaceState(null, '', '/app/dashboard');
  expect(navigateClient('/app/login')).toBe(false);
  expect(location.pathname).toBe('/app/dashboard');
});
