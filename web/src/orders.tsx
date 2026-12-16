import { useState } from 'react';
import type { Summary } from './dashboard';
import { Button, Dialog, SearchField, SelectField } from './ui/controls';
import { DataTable, Panel, Pagination, type Column } from './ui/data';
export const statuses: Record<string, string> = {
  submitted: 'جديد',
  under_review: 'قيد المراجعة',
  accepted: 'مقبول',
  preparing: 'قيد التجهيز',
  ready: 'جاهز',
  dispatched: 'خرج للتوصيل',
  delivered: 'تم التسليم',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
  delivery_failed: 'تعذر التسليم',
  needs_revalidation: 'يتطلب إعادة تحقق',
};
export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit' });
type Order = NonNullable<Summary['recentOrders']>[number];
export const statusLabel = (status: string) => statuses[status] ?? status;
const columns: Column<Order>[] = [
  { label: 'العميل', cell: (row) => row.name || '—' },
  {
    label: 'الحالة',
    cell: (row) => <span className={'status ' + row.status}>{statusLabel(row.status)}</span>,
  },
  { label: 'الوقت', cell: (row) => <time dateTime={row.submittedAt}>{time(row.submittedAt)}</time> },
  { label: 'المبلغ', cell: () => <span title="لا تتوفر العملة ومقياس الوحدة الصغرى في ملخص الطلب">غير متاح</span> },
];
const tableColumns: Column<Order>[] = [
  {
    label: 'رقم الطلب',
    cell: (row) => (
      <Dialog title="ملخص الطلب" trigger={<bdi>{row.orderNumber}</bdi>}>
        <dl>
          <div>
            <dt>رقم الطلب</dt>
            <dd>
              <bdi>{row.orderNumber}</bdi>
            </dd>
          </div>
          {columns.map((column) => (
            <div key={column.label}>
              <dt>{column.label}</dt>
              <dd>{column.cell(row)}</dd>
            </div>
          ))}
        </dl>
      </Dialog>
    ),
  },
  ...columns,
];
const pageSize = 3;
export function Orders({ rows }: { rows: Order[] }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const term = query.trim().toLowerCase();
  const filtered = rows.filter(
    (row) =>
      (!status || status === row.status) &&
      [row.orderNumber, row.name].some((v) => v?.toLowerCase().includes(term)),
  );
  const options = [
    { label: 'كل الحالات', value: '' },
    ...Array.from(new Set(rows.map((row) => row.status)), (value) => ({
      label: statusLabel(value),
      value,
    })),
  ];
  return (
    <Panel title="أحدث الطلبات" icon="orders" link={{ href: '/app/orders', label: 'كل الطلبات' }}>
      {!!rows.length && (
        <div className="ui-filters">
          <SearchField
            label="بحث في أحدث الطلبات"
            placeholder="رقم الطلب أو اسم العميل"
            value={query}
            onChange={(v) => {
              setQuery(v);
              setPage(1);
            }}
          />
          <SelectField
            label="حالة الطلب"
            value={status}
            options={options}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
          />
        </div>
      )}
      <DataTable
        label="أحدث الطلبات"
        columns={tableColumns}
        rows={filtered.slice((page - 1) * pageSize, page * pageSize)}
        rowKey={(row) => row.orderNumber}
        empty={rows.length ? 'لا توجد طلبات مطابقة.' : 'لا توجد طلبات حديثة.'}
      />
      {!filtered.length && (term || status) && (
        <div className="ui-pages">
          <span>لا توجد نتائج بهذه التصفية.</span>
          <Button className="quiet" onClick={() => { setQuery(''); setStatus(''); setPage(1); }}>
            إعادة ضبط التصفية
          </Button>
        </div>
      )}
      <Pagination page={page} pages={Math.ceil(filtered.length / pageSize)} onChange={setPage} />
    </Panel>
  );
}
