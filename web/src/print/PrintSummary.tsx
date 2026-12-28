import type { PrintSummaryRow } from './types';

export function PrintSummary({ rows }: { rows: PrintSummaryRow[] }) {
  const shown = rows.filter((row) => row.value != null && row.value !== '');
  if (!shown.length) return null;
  return (
    <div className="print-summary">
      {shown.map((row) => (
        <div key={row.label} className={row.total ? 'print-summary-row print-total' : 'print-summary-row'}>
          <span>{row.label}</span>
          {row.total ? <strong>{row.value}</strong> : <span>{row.value}</span>}
        </div>
      ))}
    </div>
  );
}
