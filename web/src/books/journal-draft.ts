// Pure helpers for manual journal drafts. Amounts are typed in major units and sent as
// base-currency minor units, so the UI never rounds or uses floating point for money.

export type DraftLine = { key: string; accountId: string; debit: string; credit: string; memo: string };

export type DraftCheck = {
  debit: bigint;
  credit: bigint;
  difference: bigint;
  errors: string[];
  balanced: boolean;
};

export type DraftPayload = {
  postingDate: string;
  description: string;
  lines: { accountId: string; debitBaseMinor: string; creditBaseMinor: string; memo?: string }[];
};

/** Parse a major-unit amount into minor units at `scale` decimals. Empty input counts as zero. */
export function toMinor(input: string, scale: number): bigint | null {
  const value = input.trim();
  if (!value) return 0n;
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) return null;
  const pattern = scale > 0 ? new RegExp(`^\\d+(\\.\\d{1,${scale}})?$`) : /^\d+$/;
  if (!pattern.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  const padded = (fraction + '0'.repeat(scale)).slice(0, scale);
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt(padded || '0');
}

/** A row counts only when the user has typed something into it. */
export function isFilled(line: DraftLine): boolean {
  return Boolean(line.accountId || line.debit.trim() || line.credit.trim() || line.memo.trim());
}

export function checkDraft(lines: DraftLine[], scale: number): DraftCheck {
  const errors: string[] = [];
  let debit = 0n;
  let credit = 0n;
  const filled = lines.filter(isFilled);
  if (filled.length < 2) errors.push('أضف سطرين على الأقل.');
  for (const line of filled) {
    if (!line.accountId) errors.push('اختر حسابًا لكل سطر.');
    const d = toMinor(line.debit, scale);
    const c = toMinor(line.credit, scale);
    if (d === null || c === null) {
      errors.push('أدخل مبالغ صحيحة بعدد المنازل العشرية للعملة.');
      continue;
    }
    if ((d > 0n) === (c > 0n)) errors.push('كل سطر يحتاج مبلغًا في المدين أو في الدائن وليس كليهما.');
    debit += d;
    credit += c;
  }
  const difference = debit - credit;
  const balanced = debit === credit && debit > 0n;
  if (filled.length >= 2 && !balanced && !errors.length) errors.push('القيد غير متوازن: يجب أن يتساوى المدين والدائن.');
  return { debit, credit, difference, errors, balanced: balanced && errors.length === 0 };
}

export function buildDraftPayload(
  input: { postingDate: string; description: string; lines: DraftLine[] },
  scale: number,
): DraftPayload {
  const description = input.description.trim();
  return {
    postingDate: input.postingDate,
    description,
    lines: input.lines.filter(isFilled).map((line) => {
      const debit = toMinor(line.debit, scale) ?? 0n;
      const credit = toMinor(line.credit, scale) ?? 0n;
      const memo = line.memo.trim();
      return {
        accountId: line.accountId,
        debitBaseMinor: debit.toString(),
        creditBaseMinor: credit.toString(),
        ...(memo ? { memo } : {}),
      };
    }),
  };
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Date-range guard for ledger and journal filters: the end date may not precede the start. */
export function rangeError(from: string, to: string): string {
  if (!isIsoDate(from) || !isIsoDate(to)) return 'حدد تاريخ البداية وتاريخ النهاية.';
  if (to < from) return 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية أو مساويًا له.';
  return '';
}

export function reverseReason(reason: string): string {
  const value = reason.trim();
  if (!value) return 'اكتب سبب العكس.';
  if (value.length > 500) return 'سبب العكس أطول من 500 حرف.';
  return '';
}

export function newLine(seed: Partial<DraftLine> = {}): DraftLine {
  return {
    key: Math.random().toString(36).slice(2, 10),
    accountId: '',
    debit: '',
    credit: '',
    memo: '',
    ...seed,
  };
}

/** Convert a stored minor-unit string back into the major-unit text shown in an amount field. */
export function minorToInput(minor: string, scale: number): string {
  if (/^0*$/.test(minor)) return '';
  if (scale === 0) return minor.replace(/^0+(?=\d)/, '');
  const padded = minor.padStart(scale + 1, '0');
  return padded.slice(0, -scale) + '.' + padded.slice(-scale);
}

/** Visual state of a journal: a posted journal that has a posted reversal shows as reversed. */
export function journalState(status: string, reversed: boolean): 'draft' | 'posted' | 'reversed' {
  if (status === 'draft') return 'draft';
  return reversed ? 'reversed' : 'posted';
}
