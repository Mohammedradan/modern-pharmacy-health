import { PrintHeader } from '../PrintHeader';
import { PrintFooter } from '../PrintFooter';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintTable } from '../PrintTable';
import type { PrintIdentity, PrintColumn } from '../types';

export type LedgerRow = {
  date: string;
  journalNumber: string;
  description: string;
  debit: string;
  credit: string;
  runningBalance: string;
};

export type LedgerPrintProps = {
  identity: PrintIdentity;
  accountName: string;
  accountCode: string;
  period: string;
  currency: string;
  openingBalance: string;
  rows: LedgerRow[];
  closingBalance: string;
  filterNote?: string;
  extractedAt?: string;
};

const columns: PrintColumn[] = [
  { header: '\u0627\u0644\u062A\u0627\u0631\u064A\u062E' },
  { header: '\u0631\u0642\u0645 \u0627\u0644\u0642\u064A\u062F' },
  { header: '\u0627\u0644\u0628\u064A\u0627\u0646' },
  { header: '\u0645\u062F\u064A\u0646', align: 'end', numeric: true },
  { header: '\u062F\u0627\u0626\u0646', align: 'end', numeric: true },
  { header: '\u0627\u0644\u0631\u0635\u064A\u062F \u0627\u0644\u062A\u0631\u0627\u0643\u0645\u064A', align: 'end', numeric: true },
];

export function LedgerPrint({ identity, accountName, accountCode, period, currency, openingBalance, rows, closingBalance, filterNote, extractedAt }: LedgerPrintProps) {
  return (
    <div className="print-root" data-print-size="a4-landscape">
      <PrintHeader
        identity={identity}
        title={'\u0643\u0634\u0641 \u062D\u0633\u0627\u0628 \u2014 ' + accountName}
        number={accountCode}
        date={period}
      />
      <PrintMetaGrid
        items={[
          { label: '\u0627\u0644\u062D\u0633\u0627\u0628', value: accountCode + ' \u2014 ' + accountName },
          { label: '\u0627\u0644\u0639\u0645\u0644\u0629', value: currency || '\u2014' },
          { label: '\u0627\u0644\u0641\u062A\u0631\u0629', value: period },
          { label: '\u0627\u0644\u0631\u0635\u064A\u062F \u0627\u0644\u0627\u0641\u062A\u062A\u0627\u062D\u064A', value: openingBalance },
          ...(filterNote ? [{ label: '\u0645\u0644\u0627\u062D\u0638\u0629', value: filterNote }] : []),
          ...(extractedAt ? [{ label: '\u0648\u0642\u062A \u0627\u0644\u0627\u0633\u062A\u062E\u0631\u0627\u062C', value: extractedAt }] : []),
        ]}
      />
      <PrintTable
        caption={'\u0643\u0634\u0641 \u062D\u0633\u0627\u0628 ' + accountName}
        columns={columns}
        rows={rows.map((row) => [
          row.date,
          row.journalNumber,
          row.description,
          row.debit,
          row.credit,
          row.runningBalance,
        ])}
        foot={[
          '',
          '',
          '\u0627\u0644\u0631\u0635\u064A\u062F \u0627\u0644\u062E\u062A\u0627\u0645\u064A',
          '',
          '',
          closingBalance,
        ]}
      />
      <PrintFooter identity={identity} note={'\u0643\u0634\u0641 \u062D\u0633\u0627\u0628 ' + accountCode} />
    </div>
  );
}
