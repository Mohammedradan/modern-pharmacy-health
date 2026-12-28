import type { PrintMetaItem } from './types';

export function PrintMetaGrid({ items }: { items: PrintMetaItem[] }) {
  const shown = items.filter((item) => {
    if (item.value == null || item.value === false) return false;
    if (typeof item.value === 'string' && !item.value.trim()) return false;
    return true;
  });
  if (!shown.length) return null;
  return (
    <dl className="print-meta">
      {shown.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
