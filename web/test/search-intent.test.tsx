import { afterEach, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { cleanup, render, screen } from '@testing-library/react';
import { useSearchIntent, setSearchIntent } from '../src/search/intent';

function Probe({ path, viewer = 'user', branch = 'branch' }: { path: string; viewer?: string; branch?: string }) {
  const [term, , revision] = useSearchIntent(path, viewer, branch);
  return <output>{term}:{revision}</output>;
}

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  setSearchIntent('/clear', undefined);
});

it('updates the currently open screen through an in-memory handoff', () => {
  history.replaceState(null, '', '/app/catalog');
  render(<Probe path="/app/catalog" />);
  act(() => setSearchIntent('/app/catalog', 'دواء', 'user', 'branch'));
  expect(screen.getByText('دواء:1')).toBeTruthy();
  act(() => setSearchIntent('/app/catalog', 'دواء', 'user', 'branch'));
  expect(screen.getByText('دواء:2')).toBeTruthy();
  expect(location.search).toBe('');
});

it('consumes a pending handoff only for the matching destination, user and branch', () => {
  history.replaceState(null, '', '/app/catalog');
  setSearchIntent('/app/orders', 'ORD-123', 'user', 'branch');
  const ui = render(<Probe path="/app/orders" />);
  expect(screen.getByText('ORD-123')).toBeTruthy();
  ui.unmount();
  setSearchIntent('/app/orders', 'ORD-456', 'user', 'branch');
  render(<Probe path="/app/orders" viewer="other" />);
  expect(screen.queryByText('ORD-456')).toBeNull();
});
