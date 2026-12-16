// One-shot in-memory handoff; never reuse a term across users or branches.
let pending: { path: string; term: string; viewer: string; branch: string } | undefined;
export function setSearchIntent(path: string, term?: string, viewer?: string, branch?: string | null) {
  pending = term && viewer && branch ? { path, term: term.slice(0, 128), viewer, branch } : undefined;
}
export function takeSearchIntent(path: string, viewer?: string, branch?: string | null) {
  if (!pending || pending.path !== path) return '';
  const current = pending;
  pending = undefined;
  return current.viewer === viewer && current.branch === branch ? current.term : '';
}
