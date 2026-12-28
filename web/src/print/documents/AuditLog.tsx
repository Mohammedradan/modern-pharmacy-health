import { PrintHeader } from '../PrintHeader';
import { PrintFooter } from '../PrintFooter';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintTable } from '../PrintTable';
import type { PrintIdentity, PrintColumn } from '../types';

export type AuditLogRow = {
  date: string;
  action: string;
  actor: string;
  entityType: string;
  entityId: string;
  branch: string;
  reason?: string;
};

export type AuditLogPrintProps = {
  identity: PrintIdentity;
  filterNote: string;
  rows: AuditLogRow[];
  extractedAt?: string;
};

const columns: PrintColumn[] = [
  { header: '\u0627\u0644\u062A\u0627\u0631\u064A\u062E \u0648\u0627\u0644\u0648\u0642\u062A' },
  { header: '\u0627\u0644\u0625\u062C\u0631\u0627\u0621' },
  { header: '\u0627\u0644\u0645\u0646\u0641\u0651\u0630' },
  { header: '\u0646\u0648\u0639 \u0627\u0644\u0633\u062C\u0644' },
  { header: '\u0627\u0644\u0645\u0639\u0631\u0651\u0641' },
  { header: '\u0627\u0644\u0641\u0631\u0639' },
];

export function AuditLogPrint({ identity, filterNote, rows, extractedAt }: AuditLogPrintProps) {
  return (
    <div className="print-root" data-print-size="a4-landscape">
      <PrintHeader
        identity={identity}
        title={'\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642'}
      />
      <PrintMetaGrid
        items={[
          { label: '\u0646\u0637\u0627\u0642 \u0627\u0644\u062A\u0635\u0641\u064A\u0629', value: filterNote || '\u0643\u0644 \u0627\u0644\u0623\u062D\u062F\u0627\u062B' },
          ...(extractedAt ? [{ label: '\u0648\u0642\u062A \u0627\u0644\u0627\u0633\u062A\u062E\u0631\u0627\u062C', value: extractedAt }] : []),
        ]}
      />
      <PrintTable
        caption={'\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642'}
        columns={columns}
        rows={rows.map((row) => [
          row.date,
          row.action,
          row.actor,
          row.entityType,
          row.entityId,
          row.branch,
        ])}
      />
      <PrintFooter identity={identity} note={'\u0633\u062C\u0644 \u0627\u0644\u062A\u062F\u0642\u064A\u0642 \u2014 ' + filterNote} />
    </div>
  );
}
