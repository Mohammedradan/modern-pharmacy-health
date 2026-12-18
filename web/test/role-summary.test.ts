import { expect, it } from 'vitest';
import { summarizeRoles } from '../src/lib/role-summary';

it('keeps a compact visible role summary and preserves the full accessible title', () => {
  expect(summarizeRoles('مدير الفرع، صيدلي، أمين الصندوق، مندوب توصيل')).toEqual({
    visible: 'مدير الفرع، صيدلي',
    remaining: 2,
    title: 'مدير الفرع، صيدلي، أمين الصندوق، مندوب توصيل',
  });
});
