import { useEffect, useRef, useState } from 'react';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { confirmDiscard, useUnsavedChanges } from '../ui/unsaved';
import { Button, Icon, Notice } from '../ui/controls';
import { formatDateTime } from '../lib/formatters';
import {
  orderApprovalPolicies,
  orderPlanWindowOptions,
  planEdits,
  planProblem,
  type OrderPlan as Plan,
  type PlanChange,
  type PlanState,
  type PlanTrack,
  type Service,
} from './model';

/**
 * Guard against empty or invalid approval timestamps. The seeded baseline plan
 * (version #1, «الخطة الأساسية») never had a manual approval: depending on the
 * data path it arrives as `null`, `''`, or the epoch sentinel
 * `1970-01-01T00:00:00.000Z` (the migration column is NOT NULL, so it stores
 * the epoch instead). Formatting any of those would read as «01/01/1970» —
 * reject null / undefined / '' / unparseable / pre-1970-01-02 explicitly.
 */
function isFilledDate(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  if (text === '') return false;
  const time = new Date(text).getTime();
  // Anything at or before the end of the epoch day is a "never approved"
  // sentinel, not a real approval instant (real approvals postdate 1970).
  return Number.isFinite(time) && time >= Date.UTC(1970, 0, 2);
}

// Empty dates belong to the seeded baseline before any manual approval. Show a
// clear Arabic note instead of a 1970 fallback. Approved versions (#2+) keep
// their real timestamp.
const when = (value: string | null, emptyLabel = 'الافتراضي (قبل أول اعتماد)') =>
  isFilledDate(value)
    ? formatDateTime(value as string, { dateStyle: 'medium', timeStyle: 'short' }, 'Asia/Aden')
    : emptyLabel;

const windowKeys = ['partnerResponseWindowHours', 'exchangeWindowHours', 'reservationTtlHours'] as const;
const windowLabel: Record<(typeof windowKeys)[number], string> = {
  partnerResponseWindowHours: 'مهلة رد الشريك',
  exchangeWindowHours: 'مهلة التبادل بين الصيدليتين',
  reservationTtlHours: 'مدة حجز المخزون',
};

function Track({ track }: { track: PlanTrack }) {
  return (
    <li className="plan-track">
      <div className="plan-track-head">
        <h4>{track.title}</h4>
        <small>{track.audience}</small>
      </div>
      <p>{track.note}</p>
      <ol className="plan-steps">
        {track.steps.map((step, index) => (
          <li key={step.title + index}>
            <div className="plan-step-head">
              <strong>{step.title}</strong>
              <code>{step.status}</code>
            </div>
            <dl>
              <div>
                <dt>المسؤول</dt>
                <dd>{step.role}</dd>
              </div>
              <div>
                <dt>الصلاحية</dt>
                <dd>{step.permission}</dd>
              </div>
              <div>
                <dt>القرار</dt>
                <dd>{step.decision}</dd>
              </div>
              {step.constraint && (
                <div>
                  <dt>القيد</dt>
                  <dd>{step.constraint}</dd>
                </div>
              )}
            </dl>
          </li>
        ))}
      </ol>
    </li>
  );
}

function DiffTable({ changes }: { changes: PlanChange[] }) {
  return (
    <table className="plan-diff">
      <caption>الفروق التي ستُعتمد وتُسجّل في سجل الرقابة</caption>
      <thead>
        <tr>
          <th scope="col">الحقل</th>
          <th scope="col">قبل</th>
          <th scope="col">بعد</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((change) => (
          <tr key={change.key}>
            <th scope="row">{change.label}</th>
            <td className="plan-before">{change.beforeLabel}</td>
            <td className="plan-after">{change.afterLabel}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function OrderPlanPanel({ service }: { service: Service }) {
  const [state, setState] = useState<PlanState>();
  const [draft, setDraft] = useState<Plan>();
  const [changes, setChanges] = useState<PlanChange[]>([]);
  const [tracks, setTracks] = useState<PlanTrack[]>([]);
  const [error, fail] = useState('');
  const [notice, say] = useState('');
  const [busy, wait] = useState(false);
  const [previewing, spin] = useState(false);
  const [confirming, ask] = useState(false);
  const [reload, bump] = useState(0);
  const seq = useRef(0);

  const edits = state && draft ? planEdits(state.plan, draft) : {};
  const dirty = Object.keys(edits).length > 0;
  useUnsavedChanges(dirty);

  useEffect(() => {
    let live = true;
    setState(undefined);
    setDraft(undefined);
    fail('');
    service
      .plan()
      .then((next) => {
        if (!live) return;
        setState(next);
        setDraft(next.plan);
        setTracks(next.tracks);
        setChanges([]);
      })
      .catch((e) => live && fail(planProblem(e)));
    return () => {
      live = false;
    };
  }, [service, reload]);

  // The preview is the server's own function, so what the owner reviews here is
  // exactly what activation will audit — nothing is stored as a draft.
  useEffect(() => {
    if (!draft || !dirty) {
      setChanges([]);
      setTracks(state?.tracks ?? []);
      return;
    }
    const current = ++seq.current;
    spin(true);
    service
      .previewPlan(draft)
      .then((next) => {
        if (current !== seq.current) return;
        setChanges(next.changes);
        setTracks(next.tracks);
        fail('');
      })
      .catch((e) => current === seq.current && fail(planProblem(e)))
      .finally(() => current === seq.current && spin(false));
    // `state` is intentionally excluded: it only supplies the untouched tracks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty, service]);

  function change<K extends keyof Plan>(key: K, value: Plan[K]) {
    say('');
    fail('');
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  }

  function discard() {
    if (!state) return;
    setDraft(state.plan);
    setChanges([]);
    setTracks(state.tracks);
    say('أُعيدت القيم إلى الخطة المعتمدة.');
    fail('');
  }

  async function activate() {
    if (!state || !draft || busy) return;
    wait(true);
    fail('');
    try {
      const result = await service.activatePlan(draft, state.version);
      setState(result.state);
      setDraft(result.state.plan);
      setTracks(result.state.tracks);
      setChanges([]);
      ask(false);
      say(`اعتُمدت الخطة كالنسخة ${result.result.version} وسُجّلت في سجل الرقابة.`);
    } catch (e) {
      fail(planProblem(e));
    } finally {
      wait(false);
    }
  }

  if (!state || !draft) {
    return (
      <div className="plan-stack">
      <section className="pref-card plan-card" aria-busy={!error || undefined}>
        <div className="pref-top">
          <h2>خطة الطلبات</h2>
          <span>جميع الفروع</span>
        </div>
        {error ? <Notice kind="error">{error}</Notice> : <Notice kind="loading">تحميل خطة الطلبات…</Notice>}
      </section>
      </div>
    );
  }

  // The server decides who may approve; the screen never guesses from the menu.
  const canApprove = state.canApprove;
  return (
    <div className="plan-stack">
      <section className="pref-card plan-card">
        <div className="pref-top">
          <h2>خطة الطلبات</h2>
          <span>جميع الفروع</span>
          <span className="plan-version">النسخة المعتمدة #{state.version}</span>
          <Button
            className="quiet refresh-control"
            icon="refresh"
            disabled={busy}
            onClick={async () => {
              if (dirty && !(await confirmDiscard())) return;
              say('');
              fail('');
              bump((value) => value + 1);
            }}
          >
            تحديث البيانات
          </Button>
        </div>
        <p>
          وثيقة واحدة تحدد كيف يمرّ الطلب من الإرسال إلى الإغلاق. تُحفظ كل نسخة معتمدة بلا تعديل، ويبقى الطلب المفتوح على
          النسخة التي قررته.
        </p>
        <dl className="plan-meta">
          <div>
            <dt>آخر اعتماد</dt>
            <dd>{when(state.approvedAt)}</dd>
          </div>
          <div>
            <dt>الجهة</dt>
            <dd>{state.history[0]?.approvedByName ?? '—'}</dd>
          </div>
          <div>
            <dt>الاعتماد</dt>
            <dd>{canApprove ? 'من صلاحية المالك' : 'للعرض فقط · الاعتماد بيد المالك'}</dd>
          </div>
        </dl>
        {!canApprove && (
          <p className="plan-note">يمكنك مراجعة الخطة ومعاينتها، لكن الاعتماد مقصور على مالك الصيدلية.</p>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}

        <form
          className="plan-form"
          autoComplete="off"
          onChange={() => say('')}
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && changes.length) ask(true);
          }}
        >
          <fieldset disabled={busy || !canApprove} className="pref-fields">
            <fieldset className="pref-radio-group">
              <legend>موافقة الإدارة على الطلبات العادية</legend>
              {orderApprovalPolicies.map((option) => (
                <label key={option.value} className="pref-radio-option">
                  <input
                    type="radio"
                    name="orderApprovalPolicy"
                    value={option.value}
                    checked={draft.orderApprovalPolicy === option.value}
                    onChange={() => change('orderApprovalPolicy', option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="pref-toggle">
              <input
                type="checkbox"
                name="partnerRoutingEnabled"
                checked={draft.partnerRoutingEnabled}
                onChange={(e) => change('partnerRoutingEnabled', e.currentTarget.checked)}
              />
              توجيه الطلبات إلى الصيدلي الشريك
            </label>
            <small>عند الإيقاف يرفض الخادم أي تحويل ويبقى الطلب في الطابور الداخلي.</small>
            {windowKeys.map((key) => (
              <label key={key}>
                {windowLabel[key]}
                <select
                  name={key}
                  value={draft[key]}
                  onChange={(e) => change(key, Number(e.currentTarget.value) as Plan[typeof key])}
                >
                  {orderPlanWindowOptions[key].map((value) => (
                    <option key={value} value={value}>
                      {value} ساعة
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
          <div className="pref-actions">
            <Button type="submit" icon="check" disabled={busy || !canApprove || !dirty || !changes.length}>
              مراجعة واعتماد الخطة
            </Button>
            <Button className="quiet" disabled={busy || !dirty} onClick={discard}>
              تجاهل التعديلات
            </Button>
            {previewing && <span className="plan-previewing">جارٍ تحديث المعاينة…</span>}
          </div>
        </form>
      </section>

      {dirty && changes.length > 0 && (
        <section className="pref-card plan-card">
          <div className="pref-top">
            <h2>ما سيتغير</h2>
            <span>
              النسخة التالية #{state.version + 1}
            </span>
          </div>
          <DiffTable changes={changes} />
        </section>
      )}

      <section className="pref-card plan-card">
        <div className="pref-top">
          <h2>معاينة المسارات</h2>
          <span>معاينة حيّة من الخادم</span>
        </div>
        <p>هذه هي الخطوات الفعلية لكل نوع طلب بعد اعتماد القيم أعلاه.</p>
        <ul className="plan-tracks">
          {tracks.map((track) => (
            <Track key={track.key} track={track} />
          ))}
        </ul>
      </section>

      <section className="pref-card plan-card">
        <div className="pref-top">
          <h2>قواعد أمان ثابتة</h2>
          <span>غير قابلة للتعديل</span>
        </div>
        <ul className="plan-rules">
          {state.fixedRules.map((rule) => (
            <li key={rule.key}>
              <Icon name="lock" />
              <div>
                <strong>{rule.label}</strong>
                <small>{rule.detail}</small>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="pref-card plan-card">
        <div className="pref-top">
          <h2>النسخ المعتمدة مؤخرًا</h2>
          <span>{state.history.length} نسخة</span>
        </div>
        <ol className="plan-history">
          {state.history.map((entry) => (
            <li key={entry.version}>
              <span className="plan-history-version">#{entry.version}</span>
              <div>
                <strong>{entry.approvedByName}</strong>
                <p>{entry.summary}</p>
              </div>
              <time dateTime={entry.approvedAt ?? undefined}>
                {when(entry.approvedAt, 'غير معتمد يدويًا بعد')}
              </time>
            </li>
          ))}
        </ol>
      </section>

      {confirming && (
        <DialogFrame title="اعتماد خطة الطلبات" busy={busy} onClose={() => ask(false)}>
          <p>
            سيُعتمد ما بالجدول كالنسخة <strong>#{state.version + 1}</strong> من خطة الطلبات، ويُسجَّل الاعتماد باسمك في سجل
            الرقابة. لا يمكن تعديل النسخة بعد اعتمادها.
          </p>
          <DiffTable changes={changes} />
          <p className="plan-note">الطلبات المفتوحة تبقى على نسختها الحالية؛ التغيير يسري على الطلبات الجديدة والإجراءات التالية.</p>
          {error && <Notice kind="error">{error}</Notice>}
          <DialogActions>
            <Button disabled={busy} onClick={activate}>
              {busy ? 'جارٍ الاعتماد…' : `اعتماد النسخة #${state.version + 1}`}
            </Button>
            <DialogCancel disabled={busy} />
          </DialogActions>
        </DialogFrame>
      )}
    </div>
  );
}
