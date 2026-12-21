import { useEffect, useRef, useState } from 'react';
import { api, type Workspace } from '../dashboard';
import type { PlatformRequestOptions } from '../lib/api-client';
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
  { filter: 'needs_info', summaryKey: 'needsInfo', label: 'يحتاج توضيحًا', icon: 'chat', tone: 'warn' },
] as const;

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
  const branchId = staff.activeBranchId;
  const viewerId = staff.viewerId;
  const canReview = staff.permissions?.includes('treatment_requests.review') === true;

  useEffect(() => {
    const host = root.current;
    if (!host || !branchId || !viewerId) return;
    let live = true;
    setError('');
    setNotice('');
    setSummary(null);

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
      onCounts: (counts: QueueSummary) => {
        if (live) setSummary(counts);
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

    void board.start().catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : 'تعذر تحميل طابور طلبات العلاج.');
    });

    return () => {
      live = false;
      boardRef.current = null;
      board.destroy();
      host.replaceChildren();
    };
  }, [branchId, viewerId, canReview]);

  if (!branchId) {
    return <Notice kind="empty">اختر فرعاً نشطاً لعرض طلبات العلاج.</Notice>;
  }

  return (
    <section className="treatment-review-workspace" aria-labelledby="treatment-review-title">
      <header className="treatment-review-heading">
        <div>
          <h2 id="treatment-review-title">طلبات العلاج والمحادثة</h2>
          <p>مراجعة الطلب والمرفق، إعداد التسعيرة والبدائل، والتواصل مع المريض ضمن الفرع النشط.</p>
        </div>
        <span className="treatment-review-branch">{staff.branches.find((item) => item.id === branchId)?.name ?? 'الفرع النشط'}</span>
      </header>
      {!!summary && (
        <section className="tr-kpis" aria-label="مؤشرات طابور طلبات العلاج">
          {KPI_CARDS.map((card) => {
            const count = summary[card.summaryKey] ?? 0;
            const active = boardRef.current?.state?.filter === card.filter;
            return (
              <button
                key={card.filter}
                type="button"
                className={'tr-kpi ' + card.tone}
                aria-pressed={active}
                onClick={() => void boardRef.current?.setFilter?.(card.filter)}
              >
                <span className="tr-kpi-icon"><Icon name={card.icon} /></span>
                <span className="tr-kpi-text">
                  <strong>{count}</strong>
                  <small>{card.label}</small>
                </span>
              </button>
            );
          })}
        </section>
      )}
      <p className="treatment-review-limit">
        تعرض القائمة حتى 100 نتيجة لكل استعلام. أعداد بطاقات المؤشرات تخص الفرع كاملًا، بينما أعداد شرائح التصفية تخص النتائج المحمّلة.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}
      <div ref={root} className="treatment-review-board" />
    </section>
  );
}
