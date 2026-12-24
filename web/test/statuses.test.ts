import { expect, it } from 'vitest';
import { activeStatuses, entityStatuses, offerStatuses, orderStatuses, ticketStatuses, careStatuses, statusLabel } from '../src/lib/statuses';

it('localizes supported statuses and never echoes unknown status strings', () => {
  expect(statusLabel(offerStatuses, 'published')).toBe('منشور');
  expect(statusLabel(offerStatuses, 'paused')).toBe('متوقف مؤقتاً');
  expect(statusLabel(entityStatuses, 'suspended')).toBe('حساب موقوف');
  expect(entityStatuses.suspended.tone).toBe('danger');
  expect(activeStatuses.inactive.tone).toBe('danger');
  expect(activeStatuses.active.tone).toBe('success');
  for (const map of [activeStatuses, entityStatuses, offerStatuses, orderStatuses, ticketStatuses, careStatuses]) {
    expect(statusLabel(map, 'unknown_server_status')).toBe('حالة غير معروفة');
    expect(statusLabel(map, '__proto__')).toBe('حالة غير معروفة');
    for (const value of Object.values(map)) expect(value.labelAr).not.toMatch(/^[a-z_]+$/i);
  }
});

it('uses semantic status tones rather than embedding palette values in status data', () => {
  for (const map of [entityStatuses, offerStatuses, orderStatuses, ticketStatuses, careStatuses]) {
    for (const value of Object.values(map)) {
      expect(['neutral', 'success', 'warning', 'danger']).toContain(value.tone);
      expect(value).not.toHaveProperty('bg');
      expect(value).not.toHaveProperty('text');
    }
  }
});
