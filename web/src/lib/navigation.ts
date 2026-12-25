/**
 * Client-side navigation seam.
 *
 * `login()` in `dashboard.ts` used to call `location.replace(...)`, which threw
 * the whole document away: the bundles, the session bootstrap, the Cairo font
 * request and the icon sprite were fetched again (~921 ms of wasted work in the
 * Lighthouse trace). Registering the root renderer here lets the auth guard
 * perform the same transition with `history.replaceState` instead.
 *
 * Everything else stays a normal browser navigation: a full document load is
 * still the fallback whenever no root renderer is listening (for example when a
 * stale tab renders a module that was never bootstrapped).
 */
export type ClientNavigationListener = (url: string) => void;

const listeners = new Set<ClientNavigationListener>();

export function onClientNavigation(listener: ClientNavigationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Returns true when the transition was handled without reloading the document. */
export function navigateClient(target: string, options: { replace?: boolean } = {}): boolean {
  if (listeners.size === 0) return false;
  let url: URL;
  try {
    url = new URL(target, location.href);
  } catch {
    return false;
  }
  // Never hand the document to another origin, even if a caller builds a bad URL.
  if (url.origin !== location.origin) return false;
  const next = url.pathname + url.search + url.hash;
  const current = location.pathname + location.search + location.hash;
  if (next !== current) {
    if (options.replace === false) history.pushState(history.state, '', next);
    else history.replaceState(history.state, '', next);
  }
  for (const listener of [...listeners]) listener(next);
  // A no-op transition (already on the target screen) is still "handled": it must
  // never fall back to a reload that would just re-render the same screen.
  return true;
}
