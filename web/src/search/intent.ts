import { useEffect, useRef, useState } from 'react';

// One-shot in-memory handoff; never reuse a term across users or branches.
type SearchIntent = { path: string; term: string; viewer: string; branch: string };
let pending: SearchIntent | undefined;

export function setSearchIntent(path: string, term?: string, viewer?: string, branch?: string | null) {
  pending = term && viewer && branch ? { path, term: term.slice(0, 128), viewer, branch } : undefined;
  if (pending && typeof window !== 'undefined' && window.location.pathname === path) {
    const current = pending;
    pending = undefined;
    window.dispatchEvent(new CustomEvent<SearchIntent>('pharmacy:search-intent', { detail: current }));
  }
}

export function takeSearchIntent(path: string, viewer?: string, branch?: string | null) {
  if (!pending || pending.path !== path) return '';
  const current = pending;
  pending = undefined;
  return current.viewer === viewer && current.branch === branch ? current.term : '';
}

export function useSearchIntent(path: string, viewer?: string, branch?: string | null) {
  const scope = JSON.stringify([path, viewer ?? '', branch ?? '']);
  const [state, setState] = useState(() => ({
    scope,
    term: takeSearchIntent(path, viewer, branch),
  }));
  const [revision, bumpRevision] = useState(0);
  // Derive against the current scope during render so an old branch's term is
  // never briefly shown or queried while the clearing effect is pending.
  const term = state.scope === scope ? state.term : '';
  const setTerm = (value: string) => setState({ scope, term: value });
  useEffect(() => {
    if (state.scope !== scope) setState({ scope, term: '' });
  }, [scope, state.scope]);
  useEffect(() => {
    const receive = (event: Event) => {
      const intent = (event as CustomEvent<SearchIntent>).detail;
      if (intent?.path === path && intent.viewer === viewer && intent.branch === branch) {
        setState({ scope, term: intent.term });
        bumpRevision((value) => value + 1);
      }
    };
    window.addEventListener('pharmacy:search-intent', receive);
    return () => window.removeEventListener('pharmacy:search-intent', receive);
  }, [path, viewer, branch, scope]);
  return [term, setTerm, revision] as const;
}
