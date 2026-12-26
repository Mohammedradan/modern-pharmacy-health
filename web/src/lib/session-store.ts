import { api } from './platform-api';
import { sessionUser as readSessionUser } from './session';

type SessionUserResult = Awaited<ReturnType<typeof readSessionUser>>;

/**
 * Single source of truth for `GET /api/v1/auth/session` on a boot.
 *
 * The unauthenticated dashboard trip used to fetch the session, hard-reload into
 * the login screen and fetch it again. This store collapses concurrent reads and
 * keeps the settled answer for a very short window, so the access screen reuses
 * the boot answer instead of issuing a second request.
 *
 * Correctness rules:
 *  - Mutations (login, logout, registration, any write) invalidate the entry, so
 *    a fresh session is always read *after* the credentials change.
 *  - Security re-checks pass `{ fresh: true }` and always hit the network, so a
 *    stale-permission or cross-tab hijack check is never served from memory.
 */
const SETTLED_TTL_MS = 30_000;

type Entry = { at: number; result: Promise<SessionUserResult> };
let entry: Entry | null = null;
// Last settled answer, so callers can ask "was a session open?" without awaiting.
let settled = false;
let signedIn = false;

function invalidate() {
  entry = null;
  settled = false;
  signedIn = false;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // Every platform write dispatches this event (see platform-api.js).
  window.addEventListener('pharmacy:platform-mutated', invalidate);
  // Another tab signing in or out must not leave this tab with a stale answer.
  window.addEventListener('storage', (event) => {
    if (event.key === 'pharmacy.platform.cache.invalidate') invalidate();
  });
}

export function invalidateSession() {
  invalidate();
}

/**
 * Used by `login()`: a guard that signs out a *guest* must not invalidate the
 * answer it just read, otherwise the login screen re-issues the same request.
 * Only a cached "signed in" answer is dropped, because the API has just rejected
 * the session and the access screen must not bounce straight back.
 */
export function invalidateSignedInSession() {
  if (settled && signedIn) invalidate();
}

export function currentSession(options: { fresh?: boolean } = {}): Promise<SessionUserResult> {
  const now = Date.now();
  if (!options.fresh && entry && now - entry.at < SETTLED_TTL_MS) return entry.result;
  const pending: Entry = { at: now, result: readSessionUser(api) };
  // A failed read is never cached: the next caller retries the network.
  pending.result.then(
    (user) => {
      if (entry !== pending) return;
      settled = true;
      signedIn = user !== null;
    },
    () => {
      if (entry === pending) entry = null;
    },
  );
  if (options.fresh) return pending.result;
  entry = pending;
  return pending.result;
}
