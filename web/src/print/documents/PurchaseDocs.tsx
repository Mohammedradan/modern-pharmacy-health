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

export type PurchaseInvoiceLine = {
  id: string;
  name: string;
  sku: string;
  batch?: string | null | undefined;
  expiry?: string | null | undefined;
  accepted: string;
  rejected: string;
  cost: string;
};

export type PurchaseInvoiceProps = {
  identity: PrintIdentity;
  number: string;
  status: string;
  date: string;
  due?: string | null | undefined;
  supplier: string;
  lines: PurchaseInvoiceLine[];
  scale: number;
  currency: string;
  total: string;
  paid: string;
  returned: string;
  outstanding: string;
};

export const PurchaseInvoice = forwardRef<HTMLDivElement, PurchaseInvoiceProps>(
  function PurchaseInvoice(
    {
      identity,
      number,
      status,
      date,
      due,
      supplier,
      lines,
      scale,
      currency,
      total,
      paid,
      returned,
      outstanding,
    },
    ref,
  ) {
    const amount = (value: string) => printMoney(value, scale, currency);
    return (
      <PrintShell ref={ref} size="a4-portrait">
        <PrintHeader identity={identity} title="فاتورة مشتريات" number={number} status={status} date={date} />
        <PrintMetaGrid
          items={[
            { label: 'المورد', value: supplier },
            { label: 'الاستحقاق', value: due },
          ]}
        />
        <PrintTable
          caption="بنود فاتورة المشتريات"
          columns={[
            { header: 'الصنف' },
            { header: 'الدفعة' },
            { header: 'الانتهاء' },
            { header: 'المقبول', numeric: true },
            { header: 'المرفوض', numeric: true },
            { header: 'تكلفة الوحدة', numeric: true },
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
          ])}
        />
        <PrintSummary
          rows={[
            { label: 'الإجمالي', value: amount(total), total: true },
            { label: 'المدفوع', value: amount(paid) },
            { label: 'المرتجع', value: amount(returned) },
            { label: 'المتبقي', value: amount(outstanding) },
          ]}
        />
        <PrintFooter identity={identity} />
      </PrintShell>
    );
  },
);

export type SupplierPaymentProps = {
  identity: PrintIdentity;
  status: string;
  date: string;
  supplier: string;
  method: string;
  reference?: string | null | undefined;
  amount: string;
  scale: number;
  currency: string;
};

export const SupplierPayment = forwardRef<HTMLDivElement, SupplierPaymentProps>(
  function SupplierPayment(
    { identity, status, date, supplier, method, reference, amount, scale, currency },
    ref,
  ) {
    return (
      <PrintShell ref={ref} size="a4-portrait">
        <PrintHeader identity={identity} title="سند صرف مورد" status={status} date={date} />
        <PrintMetaGrid
          items={[
            { label: 'المورد', value: supplier },
            { label: 'طريقة الدفع', value: method },
            { label: 'المرجع', value: reference },
          ]}
        />
        <PrintSummary
          rows={[{ label: 'المبلغ', value: printMoney(amount, scale, currency), total: true }]}
        />
        <PrintSignatures labels={['المستلم', 'المحاسب']} />
        <PrintFooter identity={identity} />
      </PrintShell>
    );
  },
);

export type PurchaseReturnProps = {
  identity: PrintIdentity;
  number: string;
  status: string;
  date: string;
  supplier: string;
  invoiceNumber: string;
  reason?: string | undefined;
  total: string;
  scale: number;
  currency: string;
};

export const PurchaseReturn = forwardRef<HTMLDivElement, PurchaseReturnProps>(
  function PurchaseReturn(
    { identity, number, status, date, supplier, invoiceNumber, reason, total, scale, currency },
    ref,
  ) {
    return (
      <PrintShell ref={ref} size="a4-portrait">
        <PrintHeader identity={identity} title="سند مرتجع مشتريات" number={number} status={status} date={date} />
        <PrintMetaGrid
          items={[
            { label: 'المورد', value: supplier },
            { label: 'فاتورة المورد', value: <bdi dir="ltr">{invoiceNumber}</bdi> },
            { label: 'السبب', value: reason },
          ]}
        />
        <PrintSummary
          rows={[{ label: 'قيمة المرتجع', value: printMoney(total, scale, currency), total: true }]}
        />
        <PrintFooter identity={identity} />
      </PrintShell>
    );
  },
);
