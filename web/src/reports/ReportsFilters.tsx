import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import {
  activeRangeKey,
  filterKeys,
  isoDay,
  orderStatusLabels,
  quickRanges,
  type FilterOptions,
  type Option,
  type ReportFilters,
} from './reports-model';

/**
 * One filter bar for every report type: period shortcuts, a validated custom
 * range, and the narrowing dimensions the server supports. Applying is explicit
 * so typing a date never fires a request per keystroke.
 */
export function ReportsFilters({
  branches,
  draft,
  applied,
  options,
  problem,
  busy,
  onChange,
  onApply,
  onReset,
}: {
  branches: { id: string; name: string }[];
  draft: ReportFilters;
  applied: ReportFilters;
  options: FilterOptions;
  problem: string;
  busy: boolean;
  onChange: (next: ReportFilters) => void;
  onApply: () => void;
  onReset: () => void;
}) {
  const today = isoDay();
  const range = activeRangeKey(draft, today);
  const dirty = filterKeys.some((key) => draft[key] !== applied[key]) ||
    draft.from !== applied.from || draft.to !== applied.to || draft.branchId !== applied.branchId;
  const disabled = Boolean(problem) || busy;
  const set = <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) =>
    onChange({ ...draft, [key]: value });
  const withOptions = (list: Option[], all: string) => [
    { value: '', label: all },
    ...list.map((item) => ({ value: item.id, label: item.code ? item.code + ' · ' + item.name : item.name })),
  ];

  return (
    <section className="reports-filters panel" aria-label="فلاتر التقارير">
      <div className="reports-filter-row">
        <div className="reports-quick" role="group" aria-label="اختصارات الفترة">
          {quickRanges(today).map((preset) => (
            <button
              key={preset.key}
              type="button"
              aria-pressed={range === preset.key}
              onClick={() => onChange({ ...draft, from: preset.from, to: preset.to })}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <label className="reports-date">
          <span>
            <Icon name="calendar" />
            من
          </span>
          <input
            type="date"
            required
            max={today}
            value={draft.from}
            onChange={(event) => set('from', event.target.value)}
          />
        </label>
        <label className="reports-date">
          <span>
            <Icon name="calendar" />
            إلى
          </span>
          <input
            type="date"
            required
            min={draft.from}
            max={today}
            value={draft.to}
            onChange={(event) => set('to', event.target.value)}
          />
        </label>
      </div>

      <div className="reports-filter-row reports-filter-dims">
        {branches.length > 1 && (
          <SelectField
            label="الفرع"
            value={draft.branchId}
            onChange={(value) => set('branchId', value)}
            options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
          />
        )}
        <SelectField
          label="الموظف / الصيدلي"
          value={draft.employeeId}
          onChange={(value) => set('employeeId', value)}
          options={withOptions(options.employees, 'كل الموظفين')}
        />
        <SelectField
          label="المورد"
          value={draft.supplierId}
          onChange={(value) => set('supplierId', value)}
          options={withOptions(options.suppliers, 'كل الموردين')}
        />
        <SelectField
          label="التصنيف"
          value={draft.categoryId}
          onChange={(value) => set('categoryId', value)}
          options={withOptions(options.categories, 'كل التصنيفات')}
        />
        <SelectField
          label="طريقة الدفع"
          value={draft.paymentMethodId}
          onChange={(value) => set('paymentMethodId', value)}
          options={withOptions(options.paymentMethods, 'كل الطرق')}
        />
        <SearchField
          label="بحث نصي في الأصناف والموردين"
          placeholder="بحث بالصنف أو الرمز أو المورد…"
          value={draft.search ?? ''}
          onChange={(value) => set('search', value)}
        />
        <SelectField
          label="حالة الطلب"
          value={draft.orderStatus}
          onChange={(value) => set('orderStatus', value)}
          options={[
            { value: '', label: 'كل الحالات' },
            ...options.orderStatuses.map((status) => ({
              value: status,
              label: orderStatusLabels[status] ?? status,
            })),
          ]}
        />
      </div>

      {problem ? (
        <Notice kind="error">{problem}</Notice>
      ) : (
        dirty && <p className="reports-hint">لديك فلاتر غير مطبّقة بعد؛ اضغط «تطبيق الفلاتر» لعرض النتائج.</p>
      )}
      {options.orderStatuses.length === 0 && (
        <p className="reports-hint reports-hint-quiet">تُحدَّث قوائم الفلاتر بعد تحميل التقرير لأول مرة.</p>
      )}

      <div className="reports-filter-actions">
        <Button icon="refresh" type="button" onClick={onApply} disabled={disabled}>
          تطبيق الفلاتر
        </Button>
        <Button className="quiet" icon="close" type="button" onClick={onReset} disabled={busy}>
          إعادة التعيين
        </Button>
      </div>
    </section>
  );
}
