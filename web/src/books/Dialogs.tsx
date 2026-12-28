import { useEffect, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { writer, type Change } from '../command';
import { confirmAction } from '../ui/confirm';
import { Button, Icon, Notice } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { useUnsavedGuard } from '../ui/unsaved';
import { isApiError } from '../lib/errors';
import {
  chart,
  currencyLabel,
  details,
  formatter,
  localizeJournalDescription,
  problem,
  types,
  type Account,
  type JournalDetail,
  type Period,
} from './model';
import {
  buildDraftPayload,
  checkDraft,
  isIsoDate,
  journalState,
  minorToInput,
  newLine,
  reverseReason,
  type DraftLine,
} from './journal-draft';
import { JournalVoucher, printFilename, usePrintJob } from '../print';

const rules: Record<string, string> = {
  JOURNAL_UNBALANCED: 'القيد غير متوازن: يجب أن يتساوى المدين والدائن.',
  PERIOD_NOT_OPEN: 'لا توجد فترة مفتوحة تغطي تاريخ القيد.',
  ACCOUNT_UNAVAILABLE: 'أحد الحسابات غير نشط أو لا يتبع هذا الفرع.',
  JOURNAL_NOT_DRAFT: 'هذا القيد لم يعد مسودة ولا يمكن تعديله.',
  JOURNAL_NOT_FOUND: 'القيد غير موجود في هذا الفرع.',
  JOURNAL_NOT_REVERSIBLE: 'لا يمكن عكس هذا القيد.',
  ACCOUNTING_CONFLICT: 'تعارض مع حالة محاسبية حالية. حدّث البيانات وأعد المحاولة.',
};

export function journalProblem(error: unknown): string {
  const code = isApiError(error) ? error.code : undefined;
  return (code && rules[code]) || problem(error);
}

const created = z.object({
  journal: z.object({ id: z.string().min(1), status: z.literal('draft'), journalNumber: z.string() }),
});
const posted = z.object({
  journal: z.object({ id: z.string().min(1), status: z.literal('posted'), journalNumber: z.string() }),
});
const saved = z.object({ journal: z.object({ id: z.string().min(1), status: z.literal('draft') }) });
const discarded = z.object({ result: z.object({ id: z.string().min(1), discarded: z.literal(true) }) });
const reversed = z.object({
  reversal: z.object({ journalId: z.string().min(1), reversalJournalId: z.string().min(1) }),
});
const accountSaved = z.object({ account: z.object({ id: z.string().min(1) }) });

export function StatusBadge({ state }: { state: string }) {
  const label =
    state === 'draft' ? 'مسودة' : state === 'reversed' ? 'معكوس' : state === 'posted' ? 'مرحّل' : state;
  const tone = state === 'draft' ? 'draft' : state === 'reversed' ? 'reversed' : 'posted';
  return (
    <span className={'books-badge books-badge-' + tone}>
      <bdi>{label}</bdi>
    </span>
  );
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// ---- Journal details ----------------------------------------------------------------
export function Journal({
  branch,
  branchName,
  id,
  permissions,
  close,
  changed,
  edit,
  reverse,
  open,
}: {
  branch: string;
  branchName: string;
  id: string;
  permissions: string[];
  close: () => void;
  changed: (message: string) => void;
  edit: (id: string) => void;
  reverse: (journal: { id: string; journal_number: string }) => void;
  open: (id: string) => void;
}) {
  const [data, set] = useState<Awaited<ReturnType<typeof details>>>(),
    [error, fail] = useState(''),
    [hidden, hide] = useState(false),
    [busy, wait] = useState(false),
    [copied, copy] = useState(false),
    [write] = useState(() => writer(branch));
  const journalPrint = usePrintJob();
  useEffect(() => {
    let live = true;
    details(branch, id).then(
      (d) => {
        if (live) set(d);
      },
      (e) => {
        if (live) fail(journalProblem(e));
      },
    );
    return () => {
      live = false;
    };
  }, [branch, id]);
  const j: JournalDetail | undefined = data?.journal;
  const fmt = data ? formatter(data.base) : (v: string) => v;
  const state = j ? journalState(j.status, Boolean(j.reversedBy)) : 'posted';
  const totalDebit = j ? j.lines.reduce((sum, l) => sum + BigInt(l.debit_base_minor), 0n) : 0n;
  const totalCredit = j ? j.lines.reduce((sum, l) => sum + BigInt(l.credit_base_minor), 0n) : 0n;
  const canReverse = Boolean(j && j.status === 'posted' && !j.reversedBy && permissions.includes('accounting.journal.reverse'));
  const canEdit = Boolean(j && j.status === 'draft' && permissions.includes('accounting.journal.draft'));
  const canPost = Boolean(j && j.status === 'draft' && permissions.includes('accounting.journal.post'));

  // Each confirmation hides this dialog so that at most one dialog is open at a time.
  async function confirmThen(message: string, options: Parameters<typeof confirmAction>[1], run: () => Promise<void>) {
    hide(true);
    const accepted = await confirmAction(message, options);
    hide(false);
    if (!accepted) return;
    wait(true);
    fail('');
    try {
      await run();
    } catch (e) {
      fail(journalProblem(e));
      wait(false);
    }
  }
  const postDraft = () =>
    confirmThen(
      'بعد الترحيل يصبح القيد نهائيًا ولا يمكن تعديله أو حذفه، ولا يُصحح إلا بقيد عكسي.',
      { title: 'ترحيل المسودة', confirmLabel: 'ترحيل القيد' },
      async () => {
        await write(
          { path: `/accounting/journals/${encodeURIComponent(id)}/post`, method: 'POST', body: {} },
          (v) => posted.parse(v),
        );
        changed('تم ترحيل القيد.');
      },
    );
  const discardDraft = () =>
    confirmThen(
      'سيُحذف هذا المسودة نهائيًا. القيد المحذوف لم يُرحَّل ولا يؤثر في أي تقرير.',
      { title: 'حذف المسودة', confirmLabel: 'حذف المسودة', destructive: true },
      async () => {
        await write(
          { path: `/accounting/journals/${encodeURIComponent(id)}/discard`, method: 'POST', body: {} },
          (v) => discarded.parse(v),
        );
        changed('تم حذف المسودة.');
      },
    );
  const sourceText = j ? `${j.source_type} · ${j.source_id}` : '';
  return (
    <DialogFrame
      className="books-dialog books-journal-dialog"
      title="تفاصيل القيد"
      dismissible
      onClose={close}
      footer={
        j && !hidden ? (
          <DialogActions>
            {canEdit && (
              <Button icon="edit" disabled={busy} onClick={() => edit(id)}>
                تعديل المسودة
              </Button>
            )}
            {canPost && (
              <Button icon="check" disabled={busy} onClick={postDraft}>
                ترحيل القيد
              </Button>
            )}
            {canEdit && (
              <Button className="danger quiet" icon="close" disabled={busy} onClick={discardDraft}>
                حذف المسودة
              </Button>
            )}
            {canReverse && (
              <Button className="danger quiet" icon="refresh" disabled={busy} onClick={() => reverse({ id, journal_number: j.journal_number })}>
                عكس القيد
              </Button>
            )}
            <Button
              className="quiet"
              icon="print"
              disabled={busy}
              onClick={() => journalPrint.print(printFilename('قيد', j.journal_number, branchName))}
            >
              طباعة القيد
            </Button>
            <DialogCancel disabled={busy}>إغلاق</DialogCancel>
          </DialogActions>
        ) : undefined
      }
    >
      {hidden ? null : error ? (
        <Notice kind="error">{error}</Notice>
      ) : data && j ? (
        <>
          {!!error && <Notice kind="error">{error}</Notice>}
          <div className="books-journal-meta">
            <span>
              رقم القيد: <bdi dir="ltr" className="tabular-nums">{j.journal_number}</bdi>
            </span>
            <span>
              التاريخ: <bdi dir="ltr" className="tabular-nums">{j.posting_date}</bdi>
            </span>
            <span>
              الحالة: <StatusBadge state={state} />
            </span>
            <span>
              العملة: <strong>{currencyLabel(data.base.code)}</strong>
            </span>
          </div>
          <p className="books-journal-desc">{localizeJournalDescription(j.description)}</p>
          <dl className="books-journal-facts">
            <div>
              <dt>أُنشئ بواسطة</dt>
              <dd>{j.created_by_name ?? '—'} · <bdi dir="ltr" className="tabular-nums">{j.created_at}</bdi></dd>
            </div>
            <div>
              <dt>رُحّل بواسطة</dt>
              <dd>{j.posted_by_name ?? '—'} · <bdi dir="ltr" className="tabular-nums">{j.posted_at ?? '—'}</bdi></dd>
            </div>
            <div>
              <dt>المصدر</dt>
              <dd>
                <bdi dir="ltr" className="books-source">{sourceText}</bdi>
                <button
                  type="button"
                  className="ui-trigger"
                  onClick={() => {
                    void navigator.clipboard?.writeText(j.source_id);
                    copy(true);
                  }}
                >
                  {copied ? 'تم النسخ' : 'نسخ المعرف'}
                </button>
              </dd>
            </div>
            {j.reversedBy && (
              <div>
                <dt>معكوس بقيد</dt>
                <dd>
                  <bdi dir="ltr" className="tabular-nums">{j.reversedBy.journalNumber}</bdi>
                  <button type="button" className="ui-trigger" onClick={() => open(j.reversedBy!.id)}>
                    فتح القيد
                  </button>
                </dd>
              </div>
            )}
            {j.reversalOf && (
              <div>
                <dt>عكس قيد</dt>
                <dd>
                  <bdi dir="ltr" className="tabular-nums">{j.reversalOf.journalNumber}</bdi>
                  <button type="button" className="ui-trigger" onClick={() => open(j.reversalOf!.id)}>
                    فتح القيد
                  </button>
                </dd>
              </div>
            )}
          </dl>
          <div className="books-journal-table-wrap">
            <table className="books-journal-table">
              <caption className="sr-only">سطور القيد المحاسبي مدين ودائن</caption>
              <thead>
                <tr>
                  <th scope="col">الحساب والبيان</th>
                  <th scope="col" className="num-col">مدين</th>
                  <th scope="col" className="num-col">دائن</th>
                </tr>
              </thead>
              <tbody>
                {j.lines.map((l, i) => (
                  <tr key={i}>
                    <td>
                      <strong>
                        <bdi dir="ltr" className="tabular-nums">{l.account_code}</bdi> · {l.account_name}
                      </strong>
                      {l.memo && <small>{localizeJournalDescription(l.memo)}</small>}
                    </td>
                    <td className="num-col">
                      {l.debit_base_minor !== '0' ? (
                        <bdi dir="ltr" className="tabular-nums">{fmt(l.debit_base_minor)}</bdi>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="num-col">
                      {l.credit_base_minor !== '0' ? (
                        <bdi dir="ltr" className="tabular-nums">{fmt(l.credit_base_minor)}</bdi>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="books-journal-totals">
                  <th scope="row">الإجمالي</th>
                  <td className="num-col">
                    <bdi dir="ltr" className="tabular-nums">{fmt(String(totalDebit))}</bdi>
                  </td>
                  <td className="num-col">
                    <bdi dir="ltr" className="tabular-nums">{fmt(String(totalCredit))}</bdi>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          {j ? (
            <JournalVoucher
              ref={journalPrint.ref}
              identity={{ branchName }}
              number={j.journal_number}
              status={state === 'draft' ? 'مسودة' : state === 'reversed' ? 'معكوس' : 'مرحّل'}
              date={j.posting_date}
              description={localizeJournalDescription(j.description)}
              source={sourceText}
              draft={state === 'draft'}
              lines={j.lines.map((l) => ({
                accountCode: l.account_code,
                accountName: l.account_name,
                memo: l.memo ? localizeJournalDescription(l.memo) : undefined,
                debit: l.debit_base_minor !== '0' ? fmt(l.debit_base_minor) : '—',
                credit: l.credit_base_minor !== '0' ? fmt(l.credit_base_minor) : '—',
              }))}
              debitTotal={fmt(String(totalDebit))}
              creditTotal={fmt(String(totalCredit))}
            />
          ) : null}
          <div className="books-journal-cards">
            {j.lines.map((l, i) => (
              <div className="books-journal-card" key={i}>
                <strong>
                  <bdi dir="ltr" className="tabular-nums">{l.account_code}</bdi> · {l.account_name}
                </strong>
                <span>
                  مدين: <bdi dir="ltr" className="tabular-nums">{l.debit_base_minor !== '0' ? fmt(l.debit_base_minor) : '—'}</bdi>
                </span>
                <span>
                  دائن: <bdi dir="ltr" className="tabular-nums">{l.credit_base_minor !== '0' ? fmt(l.credit_base_minor) : '—'}</bdi>
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <Notice kind="loading">تحميل القيد…</Notice>
      )}
    </DialogFrame>
  );
}

// ---- Manual journal editor (create, edit draft, post) --------------------------------
export function JournalEditor({
  branch,
  base,
  journalId,
  permissions,
  close,
  done,
}: {
  branch: string;
  base: { code: string; scale: number };
  journalId?: string | undefined;
  permissions: string[];
  close: () => void;
  done: (message: string) => void;
}) {
  const scale = base.scale;
  const [accounts, setAccounts] = useState<Account[]>([]),
    [id, setId] = useState<string | undefined>(journalId),
    [postingDate, setDate] = useState(today()),
    [description, setDescription] = useState(''),
    [lines, setLines] = useState<DraftLine[]>([newLine(), newLine()]),
    [hidden, hide] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [loading, load] = useState(Boolean(journalId)),
    [write] = useState(() => writer(branch));
  const guard = useUnsavedGuard();
  const formId = 'manual-journal-form';
  useEffect(() => {
    let live = true;
    chart(branch).then(
      (list) => {
        if (live) setAccounts(list);
      },
      (e) => {
        if (live) fail(journalProblem(e));
      },
    );
    if (journalId) {
      details(branch, journalId).then(
        ({ journal }) => {
          if (!live) return;
          setDate(journal.posting_date);
          setDescription(journal.description ?? '');
          setLines(
            journal.lines.map((l) =>
              newLine({
                accountId: l.account_id,
                debit: minorToInput(l.debit_base_minor, scale),
                credit: minorToInput(l.credit_base_minor, scale),
                memo: l.memo ?? '',
              }),
            ),
          );
          load(false);
        },
        (e) => {
          if (live) {
            fail(journalProblem(e));
            load(false);
          }
        },
      );
    }
    return () => {
      live = false;
    };
  }, [branch, journalId, scale]);
  const check = checkDraft(lines, scale);
  const diffText = formatter({ code: base.code, scale })(String(check.difference < 0n ? -check.difference : check.difference));
  const dateValid = isIsoDate(postingDate);

  function update(key: string, patch: Partial<DraftLine>) {
    setLines((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }
  function validatedPayload() {
    if (!dateValid) throw new Error('date');
    if (!description.trim()) throw new Error('description');
    if (!check.balanced) throw new Error('balance');
    return buildDraftPayload({ postingDate, description, lines }, scale);
  }
  function validationMessage(e: unknown) {
    const reason = e instanceof Error ? e.message : '';
    if (reason === 'date') return 'حدد تاريخ القيد.';
    if (reason === 'description') return 'اكتب بيان القيد.';
    if (reason === 'balance') return 'لا يمكن الترحيل أو الحفظ قبل تساوي المدين والدائن.';
    return check.errors[0] ?? 'راجع الحقول.';
  }
  // Save the draft, creating it first when this is a new journal. Returns the draft id.
  async function saveDraft(payload: ReturnType<typeof buildDraftPayload>): Promise<string> {
    if (id) {
      await write(
        { path: `/accounting/journals/${encodeURIComponent(id)}`, method: 'PATCH', body: payload } as Change,
        (v) => saved.parse(v),
      );
      return id;
    }
    const response = created.parse(
      await write({ path: '/accounting/journals', method: 'POST', body: payload }),
    );
    setId(response.journal.id);
    return response.journal.id;
  }
  async function saveOnly() {
    fail('');
    let payload;
    try {
      payload = validatedPayload();
    } catch (e) {
      fail(validationMessage(e));
      return;
    }
    wait(true);
    try {
      await saveDraft(payload);
      guard.reset();
      done('تم حفظ المسودة.');
    } catch (e) {
      fail(journalProblem(e));
    } finally {
      wait(false);
    }
  }
  async function postNow() {
    fail('');
    let payload;
    try {
      payload = validatedPayload();
    } catch (e) {
      fail(validationMessage(e));
      return;
    }
    // Confirm first; the editor steps aside so only one dialog is open.
    hide(true);
    const accepted = await confirmAction(
      'بعد الترحيل يصبح القيد نهائيًا. أي تصحيح لاحق يكون بقيد عكسي.',
      { title: 'ترحيل القيد', confirmLabel: 'ترحيل القيد' },
    );
    hide(false);
    if (!accepted) return;
    wait(true);
    try {
      const draftId = await saveDraft(payload);
      await write(
        { path: `/accounting/journals/${encodeURIComponent(draftId)}/post`, method: 'POST', body: {} },
        (v) => posted.parse(v),
      );
      guard.reset();
      done('تم ترحيل القيد.');
    } catch (e) {
      fail(
        id
          ? 'تم حفظ المسودة لكن تعذّر الترحيل: ' + journalProblem(e)
          : journalProblem(e),
      );
    } finally {
      wait(false);
    }
  }
  const title = id ? 'تعديل المسودة' : 'قيد يدوي جديد';
  const canPost = permissions.includes('accounting.journal.post');
  return (
    <DialogFrame
      className="books-dialog books-editor-dialog"
      title={title}
      busy={busy}
      guard={guard}
      onClose={close}
      footer={
        hidden ? undefined : (
          <DialogActions>
            <Button type="submit" form={formId} disabled={busy || loading}>
              حفظ المسودة
            </Button>
            {canPost && (
              <Button className="quiet" icon="check" disabled={busy || loading || !check.balanced || !dateValid} onClick={postNow}>
                ترحيل القيد
              </Button>
            )}
            <DialogCancel disabled={busy}>إلغاء</DialogCancel>
          </DialogActions>
        )
      }
    >
      {hidden ? null : loading ? (
        <Notice kind="loading">تحميل المسودة…</Notice>
      ) : (
        <form
          id={formId}
          className="books-editor"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void saveOnly();
          }}
        >
          <div className="books-editor-head">
            <label>
              تاريخ القيد
              <input type="date" required value={postingDate} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="books-editor-wide">
              بيان القيد
              <input required maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </div>
          <div className="books-editor-lines">
            {lines.map((line, index) => (
              <div className="books-editor-row" key={line.key}>
                <label>
                  الحساب {index + 1}
                  <select value={line.accountId} onChange={(e) => update(line.key, { accountId: e.target.value })}>
                    <option value="">اختر حسابًا</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.account_code + ' · ' + a.account_name + (a.is_active ? '' : ' (غير نشط)')}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  مدين
                  <input
                    inputMode="decimal"
                    className="tabular-nums"
                    dir="ltr"
                    value={line.debit}
                    onChange={(e) => update(line.key, { debit: e.target.value, credit: e.target.value ? '' : line.credit })}
                  />
                </label>
                <label>
                  دائن
                  <input
                    inputMode="decimal"
                    className="tabular-nums"
                    dir="ltr"
                    value={line.credit}
                    onChange={(e) => update(line.key, { credit: e.target.value, debit: e.target.value ? '' : line.debit })}
                  />
                </label>
                <label className="books-editor-wide">
                  بيان السطر
                  <input maxLength={300} value={line.memo} onChange={(e) => update(line.key, { memo: e.target.value })} />
                </label>
                <Button
                  className="quiet"
                  icon="close"
                  aria-label={'حذف السطر ' + (index + 1)}
                  disabled={lines.length <= 2}
                  onClick={() => setLines((rows) => rows.filter((row) => row.key !== line.key))}
                />
              </div>
            ))}
          </div>
          <Button className="quiet" icon="plus" onClick={() => setLines((rows) => [...rows, newLine()])}>
            إضافة سطر
          </Button>
          <div className="books-editor-balance" role="status" aria-live="polite">
            <span>
              المدين: <bdi dir="ltr" className="tabular-nums">{formatter({ code: base.code, scale })(String(check.debit))}</bdi>
            </span>
            <span>
              الدائن: <bdi dir="ltr" className="tabular-nums">{formatter({ code: base.code, scale })(String(check.credit))}</bdi>
            </span>
            <span>
              الفرق: <bdi dir="ltr" className="tabular-nums">{check.difference < 0n ? '-' : ''}{diffText}</bdi>
            </span>
            <StatusBadge state={check.balanced ? 'posted' : 'draft'} />
            <span className="books-badge-text">{check.balanced ? 'متوازن' : 'غير متوازن'}</span>
          </div>
          {error && <Notice kind="error">{error}</Notice>}
          {!check.balanced && check.errors.length > 0 && <p className="books-editor-hint">{check.errors[0]}</p>}
          <p className="books-editor-hint">
            العملة الأساسية: {currencyLabel(base.code)}. الترحيل يكون في فترة مفتوحة تغطي التاريخ.
          </p>
        </form>
      )}
    </DialogFrame>
  );
}

// ---- Reversal: confirm, then a reversal journal is posted ---------------------------
export function ReverseJournal({
  branch,
  journal,
  close,
  done,
}: {
  branch: string;
  journal: { id: string; journal_number: string };
  close: () => void;
  done: (message: string) => void;
}) {
  const [postingDate, setDate] = useState(today()),
    [reason, setReason] = useState(''),
    [hidden, hide] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch));
  const guard = useUnsavedGuard();
  const reasonProblem = reverseReason(reason);
  const dateProblem = isIsoDate(postingDate) ? '' : 'حدد تاريخ القيد العكسي.';
  async function submit(e: FormEvent) {
    e.preventDefault();
    fail('');
    if (reasonProblem || dateProblem) return fail(reasonProblem || dateProblem);
    // The reversal dialog steps aside while the confirmation is open; state stays in place.
    hide(true);
    const accepted = await confirmAction(
      'سيُنشأ قيد عكسي مرحّل يلغي أثر القيد الأصلي، ولا يُحذف القيد الأصلي. السبب: ' + reason.trim(),
      { title: 'عكس القيد ' + journal.journal_number, confirmLabel: 'عكس القيد', destructive: true },
    );
    hide(false);
    if (!accepted) return;
    wait(true);
    try {
      await write(
        {
          path: `/accounting/journals/${encodeURIComponent(journal.id)}/reverse`,
          method: 'POST',
          body: { postingDate, reason: reason.trim() },
        },
        (v) => reversed.parse(v),
      );
      guard.reset();
      done('تم عكس القيد وتوثيق السبب في سجل التدقيق.');
    } catch (err) {
      fail(journalProblem(err));
      wait(false);
    }
  }
  return (
    <DialogFrame
      className="books-dialog"
      title="عكس القيد"
      busy={busy}
      guard={guard}
      onClose={close}
      footer={
        hidden ? undefined : (
          <DialogActions>
            <Button type="submit" form="reverse-journal-form" className="danger" disabled={busy}>
              مراجعة وعكس
            </Button>
            <DialogCancel disabled={busy}>إلغاء</DialogCancel>
          </DialogActions>
        )
      }
    >
      {hidden ? null : (
        <form id="reverse-journal-form" onSubmit={submit}>
          <p>
            القيد <bdi dir="ltr" className="tabular-nums">{journal.journal_number}</bdi> مرحّل ولا يمكن تعديله. العكس ينشئ قيدًا جديدًا بالمبالغ المعاكسة.
          </p>
          <label>
            تاريخ القيد العكسي
            <input type="date" required value={postingDate} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            سبب العكس
            <textarea required maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {error && <Notice kind="error">{error}</Notice>}
        </form>
      )}
    </DialogFrame>
  );
}

// ---- Chart of accounts: create and edit -----------------------------------------------
const normalFor: Record<string, 'debit' | 'credit'> = {
  asset: 'debit',
  expense: 'debit',
  contra_income: 'debit',
  liability: 'credit',
  equity: 'credit',
  income: 'credit',
  contra_asset: 'credit',
};

export function AccountEditor({
  branch,
  account,
  close,
  done,
}: {
  branch: string;
  account?: Account | undefined;
  close: () => void;
  done: (message: string) => void;
}) {
  const [code, setCode] = useState(''),
    [name, setName] = useState(account?.account_name ?? ''),
    [type, setType] = useState(account?.account_type ?? 'expense'),
    [normal, setNormal] = useState<'debit' | 'credit'>(
      (account?.normal_balance as 'debit' | 'credit' | undefined) ?? 'debit',
    ),
    [active, setActive] = useState(account ? account.is_active === 1 : true),
    [reason, setReason] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch));
  const guard = useUnsavedGuard();
  const editing = Boolean(account);
  const title = editing ? 'تعديل حساب' : 'حساب جديد';
  async function submit(e: FormEvent) {
    e.preventDefault();
    fail('');
    if (!name.trim()) return fail('اكتب اسم الحساب.');
    if (!editing && !code.trim()) return fail('اكتب رمز الحساب.');
    if (editing && !reason.trim()) return fail('اكتب سبب التعديل.');
    wait(true);
    try {
      if (account) {
        // Only name and activation are editable here; the server keeps the rest of the identity.
        await write(
          {
            path: `/accounting/accounts/${encodeURIComponent(account.id)}`,
            method: 'PATCH',
            body: {
              expectedVersion: account.version_no,
              accountName: name.trim(),
              isActive: active,
              reason: reason.trim(),
            },
          },
          (v) => accountSaved.parse(v),
        );
        guard.reset();
        done('تم تعديل الحساب.');
      } else {
        await write(
          {
            path: '/accounting/accounts',
            method: 'POST',
            body: { accountCode: code.trim(), accountName: name.trim(), accountType: type, normalBalance: normal },
          },
          (v) => accountSaved.parse(v),
        );
        guard.reset();
        done('تم إنشاء الحساب.');
      }
    } catch (err) {
      fail(journalProblem(err));
      wait(false);
    }
  }
  return (
    <DialogFrame
      className="books-dialog"
      title={title}
      busy={busy}
      guard={guard}
      onClose={close}
      footer={
        <DialogActions>
          <Button type="submit" form="account-form" disabled={busy}>
            {editing ? 'حفظ التعديل' : 'إنشاء الحساب'}
          </Button>
          <DialogCancel disabled={busy}>إلغاء</DialogCancel>
        </DialogActions>
      }
    >
      <form id="account-form" onSubmit={submit}>
        {editing && account ? (
          <p>
            <bdi dir="ltr" className="tabular-nums">{account.account_code}</bdi> · {types[account.account_type] ?? account.account_type}
            {account.is_system === 1 && ' · حساب نظامي: الرمز والنوع والربط محميّة'}
          </p>
        ) : (
          <label>
            رمز الحساب
            <input dir="ltr" className="tabular-nums" required maxLength={32} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
        )}
        <label>
          اسم الحساب
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!editing && (
          <>
            <label>
              نوع الحساب
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value);
                  setNormal(normalFor[e.target.value] ?? 'debit');
                }}
              >
                {Object.entries(types).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              الطبيعة
              <select value={normal} onChange={(e) => setNormal(e.target.value as 'debit' | 'credit')}>
                <option value="debit">مدين</option>
                <option value="credit">دائن</option>
              </select>
            </label>
          </>
        )}
        {editing && (
          <>
            <label className="books-check">
              <input type="checkbox" checked={active} disabled={account?.is_system === 1} onChange={(e) => setActive(e.target.checked)} />
              حساب نشط
            </label>
            <label>
              سبب التعديل
              <input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <p className="books-editor-hint">
          <Icon name="info" /> تُسجَّل كل تعديل في سجل التدقيق. الحساب الذي له حركات مرحّلة لا يتغير نوعه أو طبيعته.
        </p>
      </form>
    </DialogFrame>
  );
}

// ---- Accounting periods (unchanged contract) ------------------------------------------
export function periodCommand(
  p: Period | null,
  code: string,
  start: string,
  end: string,
  reason: string,
): Change {
  if (!p) {
    if (!code.trim() || !isIsoDate(start) || !isIsoDate(end) || start > end) throw Error();
    return {
      path: '/accounting/periods',
      method: 'POST',
      body: { periodCode: code.trim(), startsOn: start, endsOn: end },
    };
  }
  if (!reason.trim()) throw Error();
  return {
    path: `/accounting/periods/${encodeURIComponent(p.id)}/${p.status === 'open' ? 'close' : 'reopen'}`,
    method: 'POST',
    body: { reason: reason.trim(), expectedUpdatedAt: p.updated_at },
  };
}

export function ChangePeriod({
  branch,
  name,
  period: p,
  close,
  done,
}: {
  branch: string;
  name: string;
  period: Period | null;
  close: () => void;
  done: () => void;
}) {
  const [code, setCode] = useState(''),
    [start, setStart] = useState(''),
    [end, setEnd] = useState(''),
    [reason, setReason] = useState(''),
    [review, setReview] = useState<Change>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch));
  const title = !p ? 'إنشاء فترة' : p.status === 'open' ? 'إقفال الفترة' : 'إعادة فتح الفترة';
  async function confirm() {
    if (!review || busy) return;
    wait(true);
    fail('');
    try {
      await write(review, (v) => {
        if (p)
          z.object({
            result: z.object({
              periodId: z.literal(p.id),
              status: z.literal(p.status === 'open' ? 'closed' : 'open'),
            }),
          }).parse(v);
        else
          z.object({
            period: z.object({
              id: z.string().min(1),
              startsOn: z.literal(start),
              endsOn: z.literal(end),
              status: z.literal('open'),
            }),
          }).parse(v);
      });
      done();
    } catch (e) {
      fail(journalProblem(e));
      wait(false);
    }
  }
  return (
    <DialogFrame
      className="books-dialog"
      title={title}
      busy={busy}
      onClose={close}
      footer={
        review ? (
          <DialogActions>
            <Button disabled={busy} onClick={confirm}>
              تأكيد {title}
            </Button>
            <Button
              className="quiet"
              disabled={busy}
              onClick={() => {
                setReview(undefined);
                fail('');
              }}
            >
              تعديل
            </Button>
          </DialogActions>
        ) : (
          <DialogActions>
            <Button type="submit" form="period-form">
              {p ? 'مراجعة العملية' : 'مراجعة العملية'}
            </Button>
            <DialogCancel />
          </DialogActions>
        )
      }
    >
      <p>{name}</p>
      {p && (
        <>
          <strong>
            <bdi dir="ltr" className="tabular-nums">{p.period_code}</bdi> · <bdi dir="ltr" className="tabular-nums">{p.starts_on} — {p.ends_on}</bdi>
          </strong>
          <p>
            {p.status === 'open'
              ? 'يمنع الإقفال الترحيل داخل الفترة. يتحقق الخادم من المطابقة ومن عدم وجود قيود مسودة.'
              : 'ستصبح الفترة متاحة للترحيل مجددًا.'}
          </p>
        </>
      )}
      {review ? (
        <>
          <p>{p ? reason : code + ' · ' + start + ' — ' + end}</p>
          {error && <Notice kind="error">{error}</Notice>}
        </>
      ) : (
        <form
          id="period-form"
          onSubmit={(e) => {
            e.preventDefault();
            fail('');
            try {
              setReview(periodCommand(p, code, start, end, reason));
            } catch {
              fail('تحقق من الحقول وترتيب التاريخين.');
            }
          }}
        >
          {p ? (
            <label>
              سبب العملية
              <input value={reason} maxLength={500} required onChange={(e) => setReason(e.target.value)} />
            </label>
          ) : (
            <>
              <label>
                رمز الفترة
                <input value={code} required maxLength={32} onChange={(e) => setCode(e.target.value)} />
              </label>
              <label>
                بداية الفترة
                <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
              <label>
                نهاية الفترة
                <input type="date" required min={start} value={end} onChange={(e) => setEnd(e.target.value)} />
              </label>
            </>
          )}
          {error && <Notice kind="error">{error}</Notice>}
        </form>
      )}
    </DialogFrame>
  );
}
