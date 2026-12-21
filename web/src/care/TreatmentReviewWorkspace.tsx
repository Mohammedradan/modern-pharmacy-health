import { useEffect, useRef, useState } from 'react';
import { api, type Workspace } from '../dashboard';
import type { PlatformRequestOptions } from '../lib/api-client';
import { Notice } from '../ui/controls';
import { createTreatmentReviewBoard } from '../../../server/public/treatment-review.js';
import '../../../server/public/treatment-request.css';
import './treatment-review-workspace.css';

type Props = { staff: Workspace };

/**
 * Reuse the already-proven quote, alternative, protected attachment and chat
 * workflow while hosting it inside the React /app shell. The adapter pins every
 * request to the viewer and active branch rendered by the parent workspace.
 */
export function TreatmentReviewWorkspace({ staff }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const branchId = staff.activeBranchId;
  const viewerId = staff.viewerId;
  const canReview = staff.permissions?.includes('treatment_requests.review') === true;

  useEffect(() => {
    const host = root.current;
    if (!host || !branchId || !viewerId) return;
    let live = true;
    setError('');
    setNotice('');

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
      notify(message: string, failed = false) {
        if (!live) return;
        if (failed) {
          setError(message);
          setNotice('');
        } else {
          setNotice(message);
          setError('');
        }
      },
    });

    void board.start().catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : 'تعذر تحميل طابور طلبات العلاج.');
    });

    return () => {
      live = false;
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
      <p className="treatment-review-limit">
        تعرض القائمة حتى 100 نتيجة لكل استعلام. أعداد شرائح التصفية تخص النتائج المحمّلة وليست إجمالي سجلات الفرع.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}
      <div ref={root} className="treatment-review-board" />
    </section>
  );
}
