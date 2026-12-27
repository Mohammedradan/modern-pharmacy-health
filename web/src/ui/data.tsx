import { type ReactNode } from 'react';
import { Button, Icon, Notice } from './controls';

export function Metric({
  title,
  value,
  icon,
  path,
  tone,
}: {
  title: string;
  value: ReactNode;
  icon: string;
  path: string;
  tone: string;
}) {
  return (
    <a href={path} className={'metric-' + tone}>
      <span className={tone}>
        <Icon name={icon} />
      </span>
      <div>
        {title}
        <strong>{value}</strong>
      </div>
    </a>
  );
}
export function Panel({
  id,
  title,
  icon,
  link,
  children,
}: {
  id?: string;
  title: string;
  icon: string;
  link?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section className="panel" id={id}>
      <div className="heading">
        <h2>
          <Icon name={icon} />
          {title}
        </h2>
        {link && (
          <a href={link.href}>
            {link.label}
            <Icon name="arrow" />
          </a>
        )}
      </div>
      {children}
    </section>
  );
}

export type Column<T> = { label: string; cell: (row: T) => ReactNode };
export function DataTable<T>({
  label,
  rows,
  columns,
  rowKey,
  rowClassName,
  empty,
}: {
  label: string;
  rows: readonly T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  rowClassName?: (row: T) => string | undefined;
  empty: string;
}) {
  if (!rows.length) return <Notice kind="empty">{empty}</Notice>;
  return (
    <div className="ui-table-viewport" role="region" aria-label={`جدول ${label}`} tabIndex={0}>
      <table className="ui-table" aria-label={label}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th scope="col" key={column.label}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className={rowClassName?.(row)}>
              {columns.map((column) => (
                <td key={column.label}>
                  <span className="cell-label">{column.label}</span>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({
  page,
  pages,
  onChange,
}: {
  page: number;
  pages: number;
  onChange: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="ui-pages" role="group" aria-label="صفحات النتائج">
      <Button className="quiet" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        السابق
      </Button>
      <span aria-live="polite">
        صفحة {page} من {pages}
      </span>
      <Button className="quiet" disabled={page >= pages} onClick={() => onChange(page + 1)}>
        التالي
      </Button>
    </div>
  );
}
