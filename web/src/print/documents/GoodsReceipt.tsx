import { forwardRef } from 'react';
import { PrintFooter } from '../PrintFooter';
import { PrintHeader } from '../PrintHeader';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintShell } from '../PrintShell';
import { PrintSignatures } from '../PrintSignatures';
import { PrintSummary } from '../PrintSummary';
import { PrintTable } from '../PrintTable';
import { printMoney } from '../money';
import type { PrintIdentity } from '../types';

export type GoodsReceiptLine = {
  id: string;
  name: string;
  sku: string;
  batch?: string | null | undefined;
  expiry?: string | null | undefined;
  accepted: string;
  rejected: string;
  cost: string;
  total: string;
};

export type GoodsReceiptProps = {
  identity: PrintIdentity;
  number: string;
  status: string;
  date: string;
  source: string;
  reference?: string | null | undefined;
  draft?: boolean | undefined;
  lines: GoodsReceiptLine[];
  scale: number;
  currency: string;
  total: string;
};

export const GoodsReceipt = forwardRef<HTMLDivElement, GoodsReceiptProps>(function GoodsReceipt(
  { identity, number, status, date, source, reference, draft, lines, scale, currency, total },
  ref,
) {
  const amount = (value: string) => printMoney(value, scale, currency);
  return (
    <PrintShell ref={ref} size="a4-landscape" draft={draft}>
      <PrintHeader
        identity={identity}
        title="سند استلام بضائع"
        number={number}
        status={status}
        date={date}
        draft={draft}
      />
      <PrintMetaGrid
        items={[
          { label: 'المصدر', value: source },
          { label: 'المرجع', value: reference },
        ]}
      />
      <PrintTable
        caption="بنود سند الاستلام"
        columns={[
          { header: 'الصنف' },
          { header: 'الدفعة' },
          { header: 'الانتهاء' },
          { header: 'المقبول', numeric: true },
          { header: 'المرفوض', numeric: true },
          { header: 'التكلفة', numeric: true },
          { header: 'الإجمالي', numeric: true },
        ]}
        rows={lines.map((line) => [
          <>
            {line.name}
            <small>
              <bdi dir="ltr">{line.sku}</bdi>
            </small>
          </>,
          line.batch || '—',
          line.expiry || '—',
          <bdi dir="ltr">{line.accepted}</bdi>,
          <bdi dir="ltr">{line.rejected}</bdi>,
          amount(line.cost),
          amount(line.total),
        ])}
      />
      <PrintSummary rows={[{ label: 'إجمالي قيمة السند', value: amount(total), total: true }]} />
      <PrintSignatures labels={['أمين المخزون', 'المستلم', 'الاعتماد']} />
      <PrintFooter identity={identity} />
    </PrintShell>
  );
});
