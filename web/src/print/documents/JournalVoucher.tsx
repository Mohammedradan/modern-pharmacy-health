import { forwardRef } from 'react';
import { PrintFooter } from '../PrintFooter';
import { PrintHeader } from '../PrintHeader';
import { PrintMetaGrid } from '../PrintMetaGrid';
import { PrintShell } from '../PrintShell';
import { PrintSignatures } from '../PrintSignatures';
import { PrintTable } from '../PrintTable';
import type { PrintIdentity } from '../types';

export type JournalLine = {
  accountCode: string;
  accountName: string;
  memo?: string | null | undefined;
  debit: string;
  credit: string;
};

export type JournalVoucherProps = {
  identity: PrintIdentity;
  number: string;
  status: string;
  date: string;
  description?: string | undefined;
  source?: string | undefined;
  draft?: boolean | undefined;
  lines: JournalLine[];
  debitTotal: string;
  creditTotal: string;
};

export const JournalVoucher = forwardRef<HTMLDivElement, JournalVoucherProps>(function JournalVoucher(
  { identity, number, status, date, description, source, draft, lines, debitTotal, creditTotal },
  ref,
) {
  return (
    <PrintShell ref={ref} size="a4-portrait" draft={draft}>
      <PrintHeader
        identity={identity}
        title="قيد يومية"
        number={number}
        status={status}
        date={date}
        draft={draft}
      />
      <PrintMetaGrid
        items={[
          { label: 'البيان', value: description },
          { label: 'المصدر', value: source },
        ]}
      />
      <PrintTable
        caption="سطور القيد مدين ودائن"
        columns={[
          { header: 'الحساب والبيان' },
          { header: 'مدين', numeric: true },
          { header: 'دائن', numeric: true },
        ]}
        rows={lines.map((line) => [
          <>
            <bdi dir="ltr">{line.accountCode}</bdi> · {line.accountName}
            {line.memo ? <small>{line.memo}</small> : null}
          </>,
          line.debit,
          line.credit,
        ])}
        foot={['الإجمالي', debitTotal, creditTotal]}
      />
      <PrintSignatures labels={['المُعدّ', 'المراجع', 'المعتمد']} />
      <PrintFooter identity={identity} />
    </PrintShell>
  );
});
