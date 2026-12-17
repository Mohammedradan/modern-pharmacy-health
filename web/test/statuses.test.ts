import { expect, it } from 'vitest';
import { entityStatuses, offerStatuses, orderStatuses, ticketStatuses, careStatuses, statusLabel } from '../src/lib/statuses';

it('localizes supported statuses and never echoes unknown status strings', () => {
  expect(statusLabel(offerStatuses, 'published')).toBe('منشور');
  expect(statusLabel(offerStatuses, 'paused')).toBe('متوقف مؤقتاً');
  for (const map of [entityStatuses, offerStatuses, orderStatuses, ticketStatuses, careStatuses]) {
    expect(statusLabel(map, 'unknown_server_status')).toBe('حالة غير معروفة');
    expect(statusLabel(map, '__proto__')).toBe('حالة غير معروفة');
    for (const value of Object.values(map)) expect(value.labelAr).not.toMatch(/^[a-z_]+$/i);
  }
});
