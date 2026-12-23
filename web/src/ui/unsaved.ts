import { useEffect, useMemo, useRef } from 'react';
import { confirmAction } from './confirm';

/**
 * Registry of forms that currently hold typed, unsaved data. The shared dialog,
 * in-app navigation, branch switching and page unload all consult it, so no
 * screen needs its own `beforeunload` wiring.
 */
type Prompt = { message?: string; title?: string; confirmLabel?: string; cancelLabel?: string };
const checks = new Map<() => boolean, Prompt>();

export function registerUnsaved(check: () => boolean, prompt: Prompt = {}) {
  checks.set(check, prompt);
  return () => {
    checks.delete(check);
  };
}

export function hasUnsavedChanges() {
  return [...checks.keys()].some((check) => check());
}

export function confirmDiscard({
  message = 'لديك بيانات لم تُحفظ بعد. ستفقدها إذا تابعت الخروج.',
  title = 'تجاهل التغييرات غير المحفوظة؟',
  confirmLabel = 'تجاهل التغييرات',
  cancelLabel = 'متابعة التعديل',
}: Prompt = {}) {
  return confirmAction(message, { title, confirmLabel, cancelLabel, destructive: true });
}

/** Resolves true when nothing is unsaved, or when the user accepts losing it. */
export async function canLeave(message?: string) {
  const dirty = [...checks].find(([check]) => check());
  if (!dirty) return true;
  return confirmDiscard(message ? { ...dirty[1], message } : dirty[1]);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (hasUnsavedChanges()) event.preventDefault();
  });
  // In-app links ask first and continue only after the user accepts.
  let asking = false;
  window.addEventListener('pharmacy:before-navigate', (event) => {
    if (event.defaultPrevented || !hasUnsavedChanges()) return;
    event.preventDefault();
    const resume = (event as CustomEvent<{ resume?: () => void }>).detail?.resume;
    if (asking || !resume) return;
    asking = true;
    void canLeave()
      .then((accepted) => {
        if (accepted) resume();
      })
      .finally(() => {
        asking = false;
      });
  });
}

export type UnsavedGuard = {
  isDirty: () => boolean;
  mark: () => void;
  reset: () => void;
  /** Ask only when dirty; an accepted prompt clears the flag. */
  leave: () => Promise<boolean>;
};

/**
 * Tracks one form. Pass `resetKey` to clear the flag when the form is replaced,
 * for example after a successful save.
 */
export function useUnsavedGuard(resetKey?: unknown): UnsavedGuard {
  const dirty = useRef(false);
  const key = useRef(resetKey);
  if (key.current !== resetKey) {
    key.current = resetKey;
    dirty.current = false;
  }
  useEffect(() => registerUnsaved(() => dirty.current), []);
  return useMemo(
    () => ({
      isDirty: () => dirty.current,
      mark: () => {
        dirty.current = true;
      },
      reset: () => {
        dirty.current = false;
      },
      leave: async () => {
        if (!dirty.current) return true;
        if (!(await confirmDiscard())) return false;
        dirty.current = false;
        return true;
      },
    }),
    [],
  );
}

/** Register a page-level form whose dirty state is already known by the page. */
export function useUnsavedChanges(dirty: boolean, prompt?: Prompt) {
  const current = useRef(dirty);
  current.current = dirty;
  const text = useRef(prompt);
  useEffect(() => registerUnsaved(() => current.current, text.current), []);
}
