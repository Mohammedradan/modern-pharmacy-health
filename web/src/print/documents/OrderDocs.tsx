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

export type OrderPrintLine = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  quantity: string;
  unitPrice?: string | null | undefined;
  currency: string;
};

export type OrderPrintProps = {
  identity: PrintIdentity;
  number: string;
  status: string;
  date: string;
  method: string;
  customer: string;
  phone?: string | null | undefined;
  address?: string | null | undefined;
  deliveryNotes?: string | null | undefined;
  courier?: string | null | undefined;
  lines: OrderPrintLine[];
  scale: number;
  collect?: string | null | undefined;
  collectCurrency?: string | undefined;
};

export const OrderSummary = forwardRef<HTMLDivElement, OrderPrintProps>(function OrderSummary(
  { identity, number, status, date, method, customer, phone, address, lines, scale, collect, collectCurrency },
  ref,
) {
  return (
    <PrintShell ref={ref} size="a4-portrait">
      <PrintHeader identity={identity} title="أمر طلب" number={number} status={status} date={date} />
      <PrintMetaGrid
        items={[
          { label: 'العميل', value: customer },
          { label: 'الهاتف', value: phone ? <bdi dir="ltr">{phone}</bdi> : null },
          { label: 'طريقة الاستلام', value: method },
          { label: 'العنوان', value: address },
        ]}
      />
      {lines.length ? (
      <PrintTable
        caption="أصناف الطلب"
        columns={[
          { header: 'الصنف' },
          { header: 'الكمية والوحدة' },
          { header: 'سعر الوحدة', numeric: true },
        ]}
        rows={lines.map((line) => [
          <>
            {line.name}
            <small>
              <bdi dir="ltr">{line.sku}</bdi>
            </small>
          </>,
          <>
            <bdi dir="ltr">{line.quantity}</bdi> {line.unit}
          </>,
          line.unitPrice != null ? printMoney(line.unitPrice, scale, line.currency) : '—',
        ])}
      />
      ) : null}
      {collect && collectCurrency ? (
        <PrintSummary
          rows={[{ label: 'المبلغ المطلوب تحصيله', value: printMoney(collect, scale, collectCurrency), total: true }]}
        />
      ) : null}
      <PrintFooter identity={identity} />
    </PrintShell>
  );
});

export const CourierWaybill = forwardRef<HTMLDivElement, OrderPrintProps>(function CourierWaybill(
  {
    identity,
    number,
    status,
    date,
    method,
    customer,
    phone,
    address,
    deliveryNotes,
    courier,
    lines,
    scale,
    collect,
    collectCurrency,
  },
  ref,
) {
  return (
    <PrintShell ref={ref} size="a4-portrait">
      <PrintHeader identity={identity} title="بوليصة تسليم" number={number} status={status} date={date} />
      <PrintMetaGrid
        items={[
          { label: 'العميل', value: customer },
          { label: 'الهاتف', value: phone ? <bdi dir="ltr">{phone}</bdi> : null },
          { label: 'العنوان', value: address },
          { label: 'ملاحظات التوصيل', value: deliveryNotes },
          { label: 'المندوب', value: courier },
          { label: 'طريقة التسليم', value: method },
        ]}
      />
      {lines.length ? (
      <PrintTable
        caption="أصناف التسليم"
        columns={[
          { header: 'الصنف' },
          { header: 'الكمية والوحدة' },
        ]}
        rows={lines.map((line) => [
          <>
            {line.name}
            <small>
              <bdi dir="ltr">{line.sku}</bdi>
            </small>
          </>,
          <>
            <bdi dir="ltr">{line.quantity}</bdi> {line.unit}
          </>,
        ])}
      />
      ) : null}
      {collect && collectCurrency ? (
        <PrintSummary
          rows={[{ label: 'المبلغ المطلوب تحصيله', value: printMoney(collect, scale, collectCurrency), total: true }]}
        />
      ) : null}
      <PrintSignatures labels={['توقيع المستلم', 'توقيع المندوب']} />
      <PrintFooter identity={identity} />
    </PrintShell>
  );
});
