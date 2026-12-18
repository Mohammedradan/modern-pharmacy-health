import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Showcase } from '../src/design-system/showcase';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('presents real components with local sample data and switches theme without persisting it', async () => {
  document.documentElement.dataset.theme = 'light';
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const user = userEvent.setup();
  const view = render(<Showcase />);
  expect(screen.getByRole('heading', { name: 'دليل المكونات' })).toBeTruthy();
  expect(screen.getByRole('table', { name: 'الطلبات التجريبية' })).toBeTruthy();
  expect(screen.getByText('لا توجد نتائج تجريبية.')).toBeTruthy();
  await user.type(screen.getByRole('searchbox', { name: 'بحث تجريبي' }), 'دواء');
  expect((screen.getByRole('searchbox', { name: 'بحث تجريبي' }) as HTMLInputElement).value).toBe('دواء');
  await user.selectOptions(screen.getByRole('combobox', { name: 'تصفية تجريبية' }), 'ready');
  expect((screen.getByRole('combobox', { name: 'تصفية تجريبية' }) as HTMLSelectElement).value).toBe('ready');
  await user.click(screen.getByRole('button', { name: 'الوضع الداكن' }));
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(storage).not.toHaveBeenCalled();
  view.unmount();
  expect(document.documentElement.dataset.theme).toBe('light');
  delete document.documentElement.dataset.theme;
});
