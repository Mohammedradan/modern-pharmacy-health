import { Icon } from '../ui/controls';
import { DEFAULT_PHARMACY_NAME, type PrintIdentity } from './types';

export function PrintHeader({
  identity,
  title,
  number,
  status,
  date,
  draft,
}: {
  identity: PrintIdentity;
  title: string;
  number?: string | undefined;
  status?: string | undefined;
  date?: string | undefined;
  draft?: boolean | undefined;
}) {
  const pharmacy = identity.pharmacyName?.trim() || DEFAULT_PHARMACY_NAME;
  const contact = [identity.address, identity.phone].filter((value) => value?.trim());
  return (
    <header className="print-head">
      <div className="print-brand">
        <Icon name="store" />
        <div>
          <strong>{pharmacy}</strong>
          {identity.branchName ? <small>{identity.branchName}</small> : null}
          {contact.map((line) => (
            <small key={line}>{line}</small>
          ))}
        </div>
      </div>
      <div className="print-doc">
        <h2>
          {title}
          {number ? (
            <>
              {' '}
              <bdi dir="ltr">{number}</bdi>
            </>
          ) : null}
        </h2>
        {(date || status) && (
          <small>
            {[date, status].filter(Boolean).join(' · ')}
          </small>
        )}
        {draft ? <span className="print-badge">مسودة غير مرحّلة</span> : null}
      </div>
    </header>
  );
}
