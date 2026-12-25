import { formatDate, formatTime } from '../lib/formatters';
import { Icon } from '../ui/controls';

/**
 * The official print header. It exists in the DOM at all times but the screen
 * stylesheet hides it, so only `@media print` shows it — no client-side branch
 * is needed and the printed sheet keeps a stable structure.
 */
export function ReportsPrintHeader({
  pharmacyName,
  branchName,
  reportTitle,
  filterLabels,
  extractedAt,
}: {
  pharmacyName: string;
  branchName: string;
  reportTitle: string;
  filterLabels: string[];
  extractedAt: string;
}) {
  return (
    <header className="reports-print-head">
      <div className="reports-print-brand">
        <Icon name="reports" />
        <strong>{pharmacyName || 'الصيدلية الحديثة'}</strong>
      </div>
      <h1>{reportTitle}</h1>
      <dl className="reports-print-meta">
        <div>
          <dt>الفرع</dt>
          <dd>{branchName}</dd>
        </div>
        <div>
          <dt>الفترة</dt>
          <dd>
            <bdi dir="ltr">{filterLabels[0]?.replace('من ', '').replace(' إلى ', ' — ') ?? '—'}</bdi>
          </dd>
        </div>
        <div>
          <dt>الفلاتر المطبّقة</dt>
          <dd>{filterLabels.slice(1).join(' · ') || 'كل البيانات'}</dd>
        </div>
        <div>
          <dt>وقت الاستخراج</dt>
          <dd>
            <bdi dir="ltr">{formatDate(extractedAt)}</bdi> · <bdi dir="ltr">{formatTime(extractedAt)}</bdi>
          </dd>
        </div>
      </dl>
    </header>
  );
}
