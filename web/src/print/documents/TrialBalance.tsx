import type { ReactNode } from 'react';
import { PrintHeader } from '../PrintHeader';
import { PrintFooter } from '../PrintFooter';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintTable } from '../PrintTable';
import { PrintSummary } from '../PrintSummary';
import type { PrintIdentity, PrintColumn } from '../types';

export type TrialBalanceRow = {
  account: string;
  debit: string;
  credit: string;
  balance: string;
  alert?: boolean;
};

export type TrialBalanceProps = {
  identity: PrintIdentity;
  period: string;
  currency: string;
  rows: TrialBalanceRow[];
  summary: { label: string; value: ReactNode; total?: boolean }[];
  filterNote?: string;
  extractedAt?: string;
};

const columns: PrintColumn[] = [
  { header: '\u0627\u0644\u062D\u0633\u0627\u0628' },
  { header: '\u0645\u062F\u064A\u0646', align: 'end', numeric: true },
  { header: '\u062F\u0627\u0626\u0646', align: 'end', numeric: true },
  { header: '\u0627\u0644\u0631\u0635\u064A\u062F', align: 'end', numeric: true },
];

export function TrialBalancePrint({ identity, period, currency, rows, summary, filterNote, extractedAt }: TrialBalanceProps) {
  return (
    <div className="print-root" data-print-size="a4-landscape">
      <PrintHeader identity={identity} title={'\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629'} date={period} />
      <PrintMetaGrid
        items={[
          { label: '\u0627\u0644\u0639\u0645\u0644\u0629', value: currency || '\u2014' },
          { label: '\u0627\u0644\u0641\u062A\u0631\u0629', value: period },
          ...(filterNote ? [{ label: '\u0645\u0644\u0627\u062D\u0638\u0629', value: filterNote }] : []),
          ...(extractedAt ? [{ label: '\u0648\u0642\u062A \u0627\u0644\u0627\u0633\u062A\u062E\u0631\u0627\u062C', value: extractedAt }] : []),
        ]}
      />
      <PrintTable
        caption={'\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629'}
        columns={columns}
        rows={rows.map((row) => [
          row.account,
          row.debit,
          row.credit,
          row.balance,
        ])}
      />
      <PrintSummary rows={summary} />
      <PrintFooter identity={identity} note={'\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629 \u2014 ' + period} />
    </div>
  );
}
