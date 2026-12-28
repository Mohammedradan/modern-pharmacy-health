import type { ReactNode } from 'react';
import type { PrintColumn } from './types';

export function PrintTable({
  columns,
  rows,
  foot,
  caption,
}: {
  columns: PrintColumn[];
  rows: ReactNode[][];
  foot?: ReactNode[] | undefined;
  caption?: string | undefined;
}) {
  return (
    <table className="print-table">
      {caption ? <caption className="sr-only">{caption}</caption> : null}
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.header} scope="col" className={column.numeric ? 'print-num' : undefined}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((cells, index) => (
          <tr key={index}>
            {cells.map((cell, cellIndex) => {
              const column = columns[cellIndex];
              const numeric = column?.numeric;
              const Tag = cellIndex === 0 ? 'th' : 'td';
              return (
                <Tag
                  key={column?.header ?? cellIndex}
                  scope={cellIndex === 0 ? 'row' : undefined}
                  className={numeric ? 'print-num' : undefined}
                >
                  {cell}
                </Tag>
              );
            })}
          </tr>
        ))}
      </tbody>
      {foot ? (
        <tfoot>
          <tr>
            {foot.map((cell, index) => {
              const Tag = index === 0 ? 'th' : 'td';
              return (
                <Tag
                  key={columns[index]?.header ?? index}
                  scope={index === 0 ? 'row' : undefined}
                  className={columns[index]?.numeric ? 'print-num' : undefined}
                >
                  {cell}
                </Tag>
              );
            })}
          </tr>
        </tfoot>
      ) : null}
    </table>
  );
}
