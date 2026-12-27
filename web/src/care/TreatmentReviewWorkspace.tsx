import { useEffect, useRef, useState } from 'react';
import { api, type Workspace } from '../dashboard';
import type { PlatformRequestOptions } from '../lib/api-client';
import { confirmAction } from '../ui/confirm';
import { Icon, Notice } from '../ui/controls';
import { createTreatmentReviewBoard } from '../../../server/public/treatment-review.js';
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
  setFilter?: (key: string) => unknown;
  state?: { filter?: string };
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
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [summary, setSummary] = useState<QueueSummary>(null);
  const [activeFilter, setActiveFilter] = useState(initialFilterFromLocation);
  const branchId = staff.activeBranchId;
  const viewerId = staff.viewerId;
  const canReview = staff.permissions?.includes('treatment_requests.review') === true;
  const canRoutePartner = staff.permissions?.includes('partner_requests.route') === true;

  useEffect(() => {
    const host = root.current;
    if (!host || !branchId || !viewerId) return;
    let live = true;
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

    const board = createTreatmentReviewBoard({
      api: scopedApi,
      root: host,
      canReview,
      canRoutePartner,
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
      board.destroy();
      host.replaceChildren();
    };
  }, [branchId, viewerId, canReview, canRoutePartner]);

  if (!branchId) {
    return <Notice kind="empty">اختر فرعاً نشطاً لعرض طلبات العلاج.</Notice>;
  }

  return (
    <section className="treatment-review-workspace" aria-labelledby="treatment-review-title">
      <div className="treatment-review-heading">
        <div className="treatment-review-heading-main">
          <h2 id="treatment-review-title">طلبات العلاج والمحادثة</h2>
          <span className="treatment-review-branch">{staff.branches.find((item) => item.id === branchId)?.name ?? 'الفرع النشط'}</span>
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
      <div ref={root} className="treatment-review-board" />
      <p className="treatment-review-limit">
        تعرض القائمة حتى 100 نتيجة لكل استعلام؛ أعداد البطاقات للفرع كاملًا، بينما أعداد شرائح التصفية تخص النتائج المحمّلة.
      </p>
    </section>
  );
}
