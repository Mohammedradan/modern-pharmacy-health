import { afterEach, expect, it, vi } from 'vitest';
import { currentSession, invalidateSession, invalidateSignedInSession } from '../src/lib/session-store';
import { sessionUser } from '../src/lib/session';

// The session store owns the single `/api/v1/auth/session` read of a boot.
// These tests pin the two properties the performance budget depends on:
//  1. concurrent callers share one request (the login screen reuses the boot answer);
//  2. a settled read is not repeated until it is invalidated.
vi.mock('../src/lib/session', async (original) => ({
  ...(await original<typeof import('../src/lib/session')>()),
  sessionUser: vi.fn(),
}));

const read = vi.mocked(sessionUser);
const guest = null;

afterEach(() => {
  invalidateSession();
  read.mockReset();
});

it('shares one in-flight session read between the guard and the access screen', async () => {
  read.mockResolvedValue(guest);
  const [guard, access] = await Promise.all([currentSession(), currentSession()]);
  expect(guard).toBe(null);
  expect(access).toBe(null);
  expect(read).toHaveBeenCalledTimes(1);
});

it('reuses the settled answer when the signed-out route transition mounts the login screen', async () => {
  read.mockResolvedValue(guest);
  await currentSession();
  await currentSession();
  expect(read).toHaveBeenCalledTimes(1);
});

it('re-reads the session after credentials change or an explicit invalidation', async () => {
  read.mockResolvedValue(guest);
  await currentSession();
  invalidateSession();
  await currentSession();
  expect(read).toHaveBeenCalledTimes(2);
});

it('never serves a security re-check from memory', async () => {
  read.mockResolvedValue(guest);
  await currentSession();
  await currentSession({ fresh: true });
  expect(read).toHaveBeenCalledTimes(2);
});

it('does not cache a failed read', async () => {
  read.mockRejectedValueOnce(new Error('شبكة')).mockResolvedValueOnce(guest);
  await expect(currentSession()).rejects.toThrow();
  await expect(currentSession()).resolves.toBe(null);
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps the guest answer when the guard signs out, so the login screen reuses it', async () => {
  read.mockResolvedValue(guest);
  await currentSession();
  // login() runs after the guard decided there is no session.
  invalidateSignedInSession();
  await currentSession();
  expect(read).toHaveBeenCalledTimes(1);
});

it('drops a rejected session so the access screen cannot bounce back to the dashboard', async () => {
  const owner = { id: 'owner', roles: ['owner'], permissions: ['users.read'] };
  read.mockResolvedValueOnce(owner as never).mockResolvedValueOnce(guest);
  await currentSession();
  invalidateSignedInSession();
  await expect(currentSession()).resolves.toBe(null);
  expect(read).toHaveBeenCalledTimes(2);
});
