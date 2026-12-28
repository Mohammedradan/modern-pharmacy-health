import type { ReactNode } from 'react';
import { PrintHeader } from '../PrintHeader';
import { PrintFooter } from '../PrintFooter';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintTable } from '../PrintTable';
import type { PrintIdentity, PrintColumn } from '../types';

export type GenericReportProps = {
  identity: PrintIdentity;
  title: string;
  size?: 'a4-portrait' | 'a4-landscape';
  metadata: { label: string; value: ReactNode }[];
  columns: PrintColumn[];
  rows: ReactNode[][];
  foot?: ReactNode[];
  note?: string;
  extractedAt?: string;
};

export function GenericReportPrint({
  identity,
  title,
  size = 'a4-landscape',
  metadata,
  columns,
  rows,
  foot,
  note,
  extractedAt,
}: GenericReportProps) {
  const meta = extractedAt
    ? [...metadata, { label: '\u0648\u0642\u062A \u0627\u0644\u0627\u0633\u062A\u062E\u0631\u0627\u062C', value: extractedAt }]
    : metadata;

  return (
    <div className="print-root" data-print-size={size}>
      <PrintHeader identity={identity} title={title} />
      <PrintMetaGrid items={meta} />
      <PrintTable caption={title} columns={columns} rows={rows} foot={foot} />
      {note ? <p className="print-note">{note}</p> : null}
      <PrintFooter identity={identity} note={title} />
    </div>
  );
}
