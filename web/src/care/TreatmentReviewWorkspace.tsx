import { useEffect, useRef, useState } from 'react';
import { api, type Workspace } from '../dashboard';
import type { PlatformRequestOptions } from '../lib/api-client';
import { confirmAction } from '../ui/confirm';
import { Button, Icon, Notice } from '../ui/controls';
import { createTreatmentReviewBoard } from '../../../server/public/treatment-review.js';
import { treatmentReviewStages } from '../../../server/public/treatment-stages.js';
import { ages, date, statuses, types } from './model';
import { printFilename, TreatmentQuote, usePrintJob } from '../print';
import '../../../server/public/treatment-request.css';
import './treatment-review-workspace.css';

type Props = { staff: Workspace };

type QueueSummary = {
  total?: number;
  new?: number;
  unread?: number;
  awaitingPatient?: number;
  needsInfo?: number;
  completed?: number;
} | null;

type BoardHandle = {
  start: () => Promise<unknown>;
  destroy: () => void;
  refresh?: () => unknown;
  reloadDetail?: () => Promise<unknown>;
  setFilter?: (key: string) => unknown;
  state?: { filter?: string };
};

type QuoteLine = {
  name: string;
  quantityNumerator: string;
  quantityDenominator: string;
  isAlternative?: boolean | undefined;
  requiresPrescription?: boolean | undefined;
  dosageNote?: string | null | undefined;
  lineTotalMinor: string;
  scale?: number | undefined;
};

/** Board `onDetail` payload: stepper fields plus customer-facing quote paper. */
type StageDetail = {
  id: string;
  status: string;
  quotedAt?: string | null;
  reviewedBy?: string | null;
  history?: { eventType?: string }[] | null;
  requestType?: string | undefined;
  createdAt?: string | null | undefined;
  branchName?: string | null | undefined;
  customer?: { name?: string | null | undefined } | null | undefined;
  customerName?: string | null | undefined;
  medicineName?: string | null | undefined;
  dosageQuantity?: string | null | undefined;
  symptomsDescription?: string | null | undefined;
  symptomDuration?: string | null | undefined;
  ageGroup?: keyof typeof ages | null | undefined;
  allergies?: string | null | undefined;
  chronicConditions?: string | null | undefined;
  patientNote?: string | null | undefined;
  usageInstructions?: string | null | undefined;
  quotedTotalMinor?: string | null | undefined;
  currencyCode?: string | null | undefined;
  items?: QuoteLine[] | null | undefined;
};

const KPI_CARDS = [
  { filter: 'new', summaryKey: 'new', label: 'طلبات جديدة', icon: 'inbox', tone: 'warn' },
  { filter: 'unread', summaryKey: 'unread', label: 'رسائل غير مقروءة', icon: 'bell', tone: 'danger' },
  { filter: 'awaiting_patient', summaryKey: 'awaitingPatient', label: 'بانتظار موافقة المريض', icon: 'clipboard', tone: 'neutral' },
  { filter: 'needs_info', summaryKey: 'needsInfo', label: 'يحتاج توضيحًا', icon: 'chat', tone: 'info' },
] as const;

function initialFilterFromLocation(): string {
  if (typeof window === 'undefined') return 'all';
  const params = new URLSearchParams(window.location.search);
  return params.get('unread') === 'true' ? 'unread' : params.get('filter') || 'all';
}

const filterLabels: Record<string, string> = {
  all: 'كل الطلبات', new: 'طلبات جديدة', unread: 'رسائل غير مقروءة',
  awaiting_patient: 'بانتظار موافقة المريض', needs_info: 'يحتاج توضيحًا', completed: 'المكتملة',
};

function writeFilterToLocation(filter: string) {
  const url = new URL(window.location.href);
  url.searchParams.delete('unread');
  url.searchParams.delete('filter');
  if (filter === 'unread') url.searchParams.set('unread', 'true');
  else if (filter !== 'all') url.searchParams.set('filter', filter);
  history.replaceState(history.state, '', url);
}

/**
 * Reuse the already-proven quote, alternative, protected attachment and chat
 * workflow while hosting it inside the React /app shell. The adapter pins every
 * request to the viewer and active branch rendered by the parent workspace.
 */
export function TreatmentReviewWorkspace({ staff }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const boardRef = useRef<BoardHandle | null>(null);
  const scopedRequestRef = useRef<typeof api.request | null>(null);
  const [detail, setDetail] = useState<StageDetail | null>(null);
  const [reminding, setReminding] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [summary, setSummary] = useState<QueueSummary>(null);
  const [activeFilter, setActiveFilter] = useState(initialFilterFromLocation);
  const branchId = staff.activeBranchId;
  const viewerId = staff.viewerId;
  const canReview = staff.permissions?.includes('treatment_requests.review') === true;
  const canRoutePartner = staff.permissions?.includes('partner_requests.route') === true;
  const quotePrint = usePrintJob();
  const branchLabel = staff.branches.find((item) => item.id === branchId)?.name ?? 'الفرع النشط';

  useEffect(() => {
    const host = root.current;
    if (!host || !branchId || !viewerId) return;
    let live = true;
    setDetail(null);
    setError('');
    setNotice('');
    setSummary(null);
    setActiveFilter(initialFilterFromLocation());

    const scopedApi = {
      request(path: string, options: PlatformRequestOptions = {}) {
        return api.request(path, {
          ...options,
          expectedViewer: viewerId,
          expectedBranch: branchId,
        });
      },
    };

    scopedRequestRef.current = scopedApi.request;
    const board = createTreatmentReviewBoard({
      api: scopedApi,
      root: host,
      canReview,
      canRoutePartner,
      // The shell renders the five-step stepper itself (see below); the board
      // still owns pricing, stock availability, alternatives and chat.
      hostStages: true,
      onDetail: (request: StageDetail | null) => {
        if (live) setDetail(request);
      },
      // The host's dialog: the board's own fallback is styled only on the legacy pages.
      confirm: confirmAction,
      onCounts: (counts: QueueSummary) => {
        if (!live) return;
        setSummary(counts);
        const current = (board as BoardHandle).state?.filter;
        if (current) setActiveFilter(current);
      },
      notify(message = '', failed = false) {
        if (!live) return;
        if (failed) {
          setError(message);
          setNotice('');
        } else {
          setNotice(message);
          setError('');
        }
      },
    }) as BoardHandle;
    boardRef.current = board;

    // Chip clicks inside the imperative board bubble after applyFilter updates
    // board.state.filter, so mirror it onto the KPI quick-filter cards too.
    const onHostClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const chip = target?.closest<HTMLButtonElement>('.tr-chip[data-filter]');
      if (!chip || chip.disabled) return;
      const next = board.state?.filter || chip.dataset.filter || 'all';
      setActiveFilter(next);
      writeFilterToLocation(next);
    };
    host.addEventListener('click', onHostClick);

    void board.start().catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : 'تعذر تحميل طابور طلبات العلاج.');
    });

    return () => {
      live = false;
      host.removeEventListener('click', onHostClick);
      boardRef.current = null;
      scopedRequestRef.current = null;
      board.destroy();
      host.replaceChildren();
    };
  }, [branchId, viewerId, canReview, canRoutePartner]);

  if (!branchId) {
    return <Notice kind="empty">اختر فرعاً نشطاً لعرض طلبات العلاج.</Notice>;
  }

  const remindPatient = async () => {
    const send = scopedRequestRef.current;
    if (!detail || !send || reminding) return;
    setReminding(true);
    try {
      await send('/treatment-requests/' + encodeURIComponent(detail.id) + '/remind', { method: 'POST', body: {} });
      setNotice('تم إرسال تذكير للمريض بانتظار اعتماد التسعيرة.');
      setError('');
      await boardRef.current?.reloadDetail?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذر إرسال التذكير.');
      setNotice('');
    } finally {
      setReminding(false);
    }
  };

  return (
    <section className="treatment-review-workspace" aria-labelledby="treatment-review-title">
      <div className="treatment-review-heading">
        <div className="treatment-review-heading-main">
          <h2 id="treatment-review-title">طلبات العلاج والمحادثة</h2>
          <span className="treatment-review-branch">{branchLabel}</span>
        </div>
        <p>مراجعة الوصفة والتسعير والتواصل مع المريض.</p>
      </div>
      {!!summary && (
        <section className="tr-kpis" aria-label="مؤشرات طابور طلبات العلاج">
          {KPI_CARDS.map((card) => {
            const count = summary[card.summaryKey] ?? 0;
            const active = activeFilter === card.filter;
            return (
              <button
                key={card.filter}
                type="button"
                className={'tr-kpi ' + card.tone}
                aria-pressed={active}
                onClick={() => {
                  setActiveFilter(card.filter);
                  writeFilterToLocation(card.filter);
                  void boardRef.current?.setFilter?.(card.filter);
                }}
              >
                <span className="tr-kpi-icon" aria-hidden="true"><Icon name={card.icon} /></span>
                <span className="tr-kpi-text">
                  <strong>{count}</strong>
                  <small>{card.label}</small>
                </span>
              </button>
            );
          })}
        </section>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}
      <div className="tr-filter-status" role="status" aria-live="polite">
        <span>الفلتر النشط: <strong>{filterLabels[activeFilter] ?? activeFilter}</strong></span>
        {activeFilter !== 'all' && (
          <button type="button" onClick={() => {
            setActiveFilter('all');
            writeFilterToLocation('all');
            void boardRef.current?.setFilter?.('all');
          }}>عرض الكل / إعادة تعيين المرشحات</button>
        )}
      </div>
      {detail && (
        <section className="tr-stages-wrap" aria-label="مراحل معالجة طلب العلاج">
          <ol className="tr-stages">
            {treatmentReviewStages(detail).map((stage: { key: string; label: string; hint?: string; state: string }, index: number) => (
              <li
                key={stage.key}
                className="tr-stage"
                data-state={stage.state}
                data-stage={stage.key}
                aria-current={stage.state === 'current' ? 'step' : undefined}
              >
                <span className="tr-stage-dot" aria-hidden="true">
                  {stage.state === 'done' ? <Icon name="check" /> : index + 1}
                </span>
                <span className="tr-stage-text">
                  <strong>{stage.label}</strong>
                  {stage.hint ? <small>{stage.hint}</small> : null}
                </span>
              </li>
            ))}
          </ol>
          <div className="tr-remind-row">
            <Button
              className="quiet"
              icon="print"
              onClick={() =>
                quotePrint.print(
                  printFilename(
                    'تسعيرة-علاج',
                    detail.customer?.name ?? detail.customerName ?? detail.branchName ?? branchLabel,
                    detail.id,
                  ),
                )
              }
            >
              طباعة ملخص التسعيرة
            </Button>
            {detail.status === 'quoted' && canReview ? (
              <button type="button" className="secondary tr-remind-btn" disabled={reminding} onClick={() => void remindPatient()}>
                <Icon name="send" />
                {reminding ? 'جارٍ إرسال التذكير…' : 'إرسال تذكير للمريض'}
              </button>
            ) : null}
            {detail.status === 'quoted' && canReview && detail.quotedAt ? (
              <small className="tr-remind-hint">
                بانتظار الموافقة منذ {new Date(detail.quotedAt).toLocaleDateString('ar-YE', { dateStyle: 'medium' })}
              </small>
            ) : null}
          </div>
          <TreatmentQuote
            ref={quotePrint.ref}
            identity={{ branchName: detail.branchName || branchLabel }}
            title={
              detail.requestType && detail.requestType in types
                ? types[detail.requestType as keyof typeof types]
                : 'طلب علاج'
            }
            status={statuses[detail.status] ?? detail.status}
            date={detail.createdAt || detail.quotedAt ? date(detail.createdAt ?? detail.quotedAt ?? '') : ''}
            customer={detail.customer?.name ?? detail.customerName ?? undefined}
            medicine={detail.medicineName}
            dosageQuantity={detail.dosageQuantity}
            symptoms={detail.symptomsDescription}
            duration={detail.symptomDuration}
            age={detail.ageGroup ? ages[detail.ageGroup] : undefined}
            allergies={detail.allergies}
            chronic={detail.chronicConditions}
            patientNote={detail.patientNote}
            usage={detail.usageInstructions}
            lines={detail.items?.map((item) => {
              const scale = item.scale ?? 2;
              return {
                name: item.name,
                quantity: `${item.quantityNumerator}/${item.quantityDenominator}`,
                alternative: item.isAlternative,
                prescription: item.requiresPrescription,
                dosage: item.dosageNote,
                lineTotal: item.lineTotalMinor,
                scale: Number.isInteger(scale) && scale >= 0 && scale <= 6 ? scale : 2,
              };
            })}
            total={detail.quotedTotalMinor}
            currency={detail.currencyCode}
          />
        </section>
      )}
      <div ref={root} className="treatment-review-board" />
      <p className="treatment-review-limit">
        تعرض القائمة حتى 100 نتيجة لكل استعلام؛ أعداد البطاقات للفرع كاملًا، بينما أعداد شرائح التصفية تخص النتائج المحمّلة.
      </p>
    </section>
  );
}
