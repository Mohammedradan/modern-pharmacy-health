import { DEFAULT_PHARMACY_NAME, type PrintIdentity } from './types';

export function PrintFooter({ identity, note }: { identity: PrintIdentity; note?: string | undefined }) {
  const pharmacy = identity.pharmacyName?.trim() || DEFAULT_PHARMACY_NAME;
  const line = [pharmacy, identity.branchName].filter(Boolean).join(' · ');
  return (
    <footer className="print-foot">
      <small>
        {line}
        {note ? ` — ${note}` : ''}
      </small>
    </footer>
  );
}
