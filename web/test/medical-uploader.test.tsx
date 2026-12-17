import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Upload } from '../src/care/Forms';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('offers Arabic camera and picker controls and permits removing and reselecting the same file', () => {
  const pick = vi.fn();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() }));
  render(<Upload pick={pick} />);
  const input = screen.getByLabelText('اختيار صورة أو PDF من الجهاز') as HTMLInputElement;
  const camera = screen.getByLabelText('التقاط صورة بالكاميرا');
  expect(input.accept).toBe('image/jpeg,image/png,image/webp,application/pdf');
  expect(camera.getAttribute('capture')).toBe('environment');
  const file = new File(['image'], 'demo.png', { type: 'image/png' });
  fireEvent.change(input, { target: { files: [file] } });
  expect(screen.getByText(/demo.png/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'إزالة الملف' }));
  expect(input.value).toBe('');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  fireEvent.change(input, { target: { files: [file] } });
  expect(pick).toHaveBeenLastCalledWith(file);
});

it('rejects files outside the allowed MIME types or over five MiB', () => {
  const pick = vi.fn();
  render(<Upload pick={pick} />);
  const input = screen.getByLabelText('اختيار صورة أو PDF من الجهاز');
  const file = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.pdf', { type: 'application/pdf' });
  fireEvent.change(input, { target: { files: [file] } });
  expect(screen.getByRole('alert').textContent).toContain('حجمه');
  expect(pick).toHaveBeenLastCalledWith(undefined);
});
