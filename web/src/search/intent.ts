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
  const [term, setTerm] = useState(() => takeSearchIntent(path, viewer, branch));
  const [revision, bumpRevision] = useState(0);
  const scope = JSON.stringify([path, viewer ?? '', branch ?? '']);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current !== scope) {
      previousScope.current = scope;
      setTerm('');
    }
  }, [scope]);
  useEffect(() => {
    const receive = (event: Event) => {
      const intent = (event as CustomEvent<SearchIntent>).detail;
      if (intent?.path === path && intent.viewer === viewer && intent.branch === branch) {
        setTerm(intent.term);
        bumpRevision((value) => value + 1);
      }
    };
    window.addEventListener('pharmacy:search-intent', receive);
    return () => window.removeEventListener('pharmacy:search-intent', receive);
  }, [path, viewer, branch]);
  return [term, setTerm, revision] as const;
}
