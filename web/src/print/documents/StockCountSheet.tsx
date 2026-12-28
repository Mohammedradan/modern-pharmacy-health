import { PrintHeader } from '../PrintHeader';
import { PrintFooter } from '../PrintFooter';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintTable } from '../PrintTable';
import { PrintSignatures } from '../PrintSignatures';
import type { PrintIdentity, PrintColumn } from '../types';

export type StockCountRow = {
  sku: string;
  product: string;
  batch: string;
  expiry: string;
  bookQuantity: string;
  actualQuantity?: string;
  difference?: string;
};

export type StockCountSheetProps = {
  identity: PrintIdentity;
  date: string;
  rows: StockCountRow[];
  filterNote?: string;
};

const columns: PrintColumn[] = [
  { header: '\u0627\u0644\u0631\u0645\u0632' },
  { header: '\u0627\u0644\u0635\u0646\u0641' },
  { header: '\u0627\u0644\u062F\u0639\u0641\u0629' },
  { header: '\u062A\u0627\u0631\u064A\u062E \u0627\u0644\u0627\u0646\u062A\u0647\u0627\u0621' },
  { header: '\u0627\u0644\u0643\u0645\u064A\u0629 \u0627\u0644\u062F\u0641\u062A\u0631\u064A\u0629', align: 'end', numeric: true },
  { header: '\u0627\u0644\u062C\u0631\u062F \u0627\u0644\u0641\u0639\u0644\u064A', align: 'end', numeric: true },
  { header: '\u0627\u0644\u0641\u0631\u0642', align: 'end', numeric: true },
];

export function StockCountSheetPrint({ identity, date, rows, filterNote }: StockCountSheetProps) {
  return (
    <div className="print-root" data-print-size="a4-portrait">
      <PrintHeader
        identity={identity}
        title={'\u0643\u0634\u0641 \u0627\u0644\u062C\u0631\u062F \u0627\u0644\u0645\u062E\u0632\u0646\u064A'}
        date={date}
        draft
      />
      <PrintMetaGrid
        items={[
          { label: '\u062A\u0627\u0631\u064A\u062E \u0627\u0644\u062C\u0631\u062F', value: date },
          ...(filterNote ? [{ label: '\u0645\u0644\u0627\u062D\u0638\u0629', value: filterNote }] : []),
        ]}
      />
      <PrintTable
        caption={'\u0643\u0634\u0641 \u0627\u0644\u062C\u0631\u062F \u0627\u0644\u0645\u062E\u0632\u0646\u064A'}
        columns={columns}
        rows={rows.map((row) => [
          row.sku,
          row.product,
          row.batch,
          row.expiry,
          row.bookQuantity,
          row.actualQuantity ?? '',
          row.difference ?? '',
        ])}
      />
      <PrintSignatures labels={[
        '\u0645\u062F\u064A\u0631 \u0627\u0644\u0645\u062E\u0632\u0646',
        '\u0645\u062D\u0627\u0633\u0628 \u0627\u0644\u0645\u062E\u0632\u0648\u0646',
        '\u0645\u062F\u064A\u0631 \u0627\u0644\u0635\u064A\u062F\u0644\u064A\u0629',
      ]} />
      <PrintFooter identity={identity} note={'\u0643\u0634\u0641 \u062C\u0631\u062F \u0645\u062E\u0632\u0646\u064A \u2014 ' + date} />
    </div>
  );
}
