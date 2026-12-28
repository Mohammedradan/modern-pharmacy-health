import { forwardRef } from 'react';
import { PrintFooter } from '../PrintFooter';
import { PrintHeader } from '../PrintHeader';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintShell } from '../PrintShell';
import { PrintSummary } from '../PrintSummary';
import { PrintTable } from '../PrintTable';
import { printMoney } from '../money';
import type { PrintIdentity } from '../types';

export type TreatmentQuoteLine = {
  name: string;
  quantity: string;
  alternative?: boolean | undefined;
  prescription?: boolean | undefined;
  dosage?: string | null | undefined;
  lineTotal: string;
  scale?: number | undefined;
};

function quoteMoney(minor: string, scale: number | undefined, currency: string) {
  const unit = scale ?? -1;
  if (!Number.isInteger(unit) || unit < 0 || unit > 6) return '—';
  return printMoney(minor, unit, currency);
}

export type TreatmentQuoteProps = {
  identity: PrintIdentity;
  title: string;
  status: string;
  date: string;
  customer?: string | undefined;
  medicine?: string | null | undefined;
  dosageQuantity?: string | null | undefined;
  symptoms?: string | null | undefined;
  duration?: string | null | undefined;
  age?: string | null | undefined;
  allergies?: string | null | undefined;
  chronic?: string | null | undefined;
  patientNote?: string | null | undefined;
  usage?: string | null | undefined;
  lines?: TreatmentQuoteLine[] | undefined;
  total?: string | null | undefined;
  currency?: string | null | undefined;
};

export const TreatmentQuote = forwardRef<HTMLDivElement, TreatmentQuoteProps>(function TreatmentQuote(
  {
    identity,
    title,
    status,
    date,
    customer,
    medicine,
    dosageQuantity,
    symptoms,
    duration,
    age,
    allergies,
    chronic,
    patientNote,
    usage,
    lines,
    total,
    currency,
  },
  ref,
) {
  return (
    <PrintShell ref={ref} size="a4-portrait">
      <PrintHeader identity={identity} title="ملخص تسعيرة علاج" status={status} date={date} />
      <PrintMetaGrid
        items={[
          { label: 'نوع الطلب', value: title },
          { label: 'العميل', value: customer },
          { label: 'الدواء', value: medicine },
          { label: 'الكمية', value: dosageQuantity },
          { label: 'الأعراض', value: symptoms },
          { label: 'المدة', value: duration },
          { label: 'العمر', value: age },
          { label: 'الحساسية', value: allergies },
          { label: 'الأمراض المزمنة', value: chronic },
          { label: 'ملاحظات العميل', value: patientNote },
          { label: 'تعليمات الاستخدام', value: usage },
        ]}
      />
      {lines?.length && currency ? (
        <PrintTable
          caption="تسعيرة الأصناف"
          columns={[
            { header: 'الصنف' },
            { header: 'الكمية' },
            { header: 'الإجمالي', numeric: true },
          ]}
          rows={lines.map((line) => [
            <>
              {line.name}
              {line.alternative ? <small>بديل</small> : null}
              {line.prescription ? <small>بوصفة</small> : null}
              {line.dosage ? <small>{line.dosage}</small> : null}
            </>,
            <bdi dir="ltr">{line.quantity}</bdi>,
            quoteMoney(line.lineTotal, line.scale, currency),
          ])}
        />
      ) : null}
      {total && currency && lines?.[0] ? (
        <PrintSummary
          rows={[
            {
              label: 'إجمالي التسعيرة قبل الرسوم والضريبة',
              value: quoteMoney(total, lines[0].scale, currency),
              total: true,
            },
          ]}
        />
      ) : null}
      <PrintFooter identity={identity} />
    </PrintShell>
  );
});
