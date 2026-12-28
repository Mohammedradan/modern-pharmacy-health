import { forwardRef } from 'react';
import { PrintFooter } from '../PrintFooter';
import { PrintHeader } from '../PrintHeader';
import { PrintShell } from '../PrintShell';
import { PrintSummary } from '../PrintSummary';
import { PrintTable } from '../PrintTable';
import { printMoney } from '../money';
import type { PrintIdentity, PrintSize } from '../types';

export type SalesInvoiceLine = {
  id: string;
  name: string;
  sku: string;
  quantity: string;
  unit?: string | undefined;
  unitPrice: string;
  lineTotal: string;
};

export type SalesInvoiceProps = {
  identity: PrintIdentity;
  size: PrintSize;
  number: string;
  status: string;
  date: string;
  customer?: string | undefined;
  lines: SalesInvoiceLine[];
  scale: number;
  currency: string;
  tax?: string | undefined;
  delivery?: string | undefined;
  total: string;
  paid: string;
  credit: string;
  saleNumber: string;
};

export const SalesInvoice = forwardRef<HTMLDivElement, SalesInvoiceProps>(function SalesInvoice(
  {
    identity,
    size,
    number,
    status,
    date,
    customer,
    lines,
    scale,
    currency,
    tax,
    delivery,
    total,
    paid,
    credit,
    saleNumber,
  },
  ref,
) {
  const amount = (value: string) => printMoney(value, scale, currency);
  return (
    <PrintShell ref={ref} size={size}>
      <PrintHeader identity={identity} title="فاتورة" number={number} status={status} date={date} />
      {customer ? <p className="print-customer">العميل: {customer}</p> : null}
      <PrintTable
        caption="بنود الفاتورة"
        columns={[
          { header: 'الصنف والرمز' },
          { header: 'الكمية والوحدة' },
          { header: 'سعر الوحدة', numeric: true },
          { header: 'الإجمالي', numeric: true },
        ]}
        rows={lines.map((line) => [
          <>
            {line.name}
            <small>
              <bdi dir="ltr">{line.sku}</bdi>
            </small>
          </>,
          <>
            <bdi dir="ltr">{line.quantity}</bdi>
            {line.unit ? ` ${line.unit}` : ''}
          </>,
          amount(line.unitPrice),
          amount(line.lineTotal),
        ])}
      />
      <PrintSummary
        rows={[
          ...(tax && BigInt(tax) > 0n ? [{ label: 'الضريبة', value: amount(tax) }] : []),
          ...(delivery && BigInt(delivery) > 0n ? [{ label: 'رسوم التوصيل', value: amount(delivery) }] : []),
          { label: 'الإجمالي', value: amount(total), total: true },
          { label: 'المدفوع', value: amount(paid) },
          { label: 'الآجل', value: amount(credit) },
          {
            label: 'رقم عملية البيع المرجعي',
            value: <bdi dir="ltr">{saleNumber}</bdi>,
          },
        ]}
      />
      <PrintFooter identity={identity} note="شكرًا لثقتكم" />
    </PrintShell>
  );
});
