import type { ReportFilters, ReportSheet } from './reports-model';

/**
 * Self-contained CSV writer for the reports screen. It deliberately does not
 * import the directory helper: the reports module owns its export format so a
 * change in another screen can never alter a financial export.
 *
 * Rules (frozen by `web/test/reports.test.tsx`):
 *  - the first line is the header row, never a title or a comment;
 *  - the file starts with a UTF-8 BOM so Arabic opens correctly in Excel;
 *  - pure numbers (including negative balances) stay numbers;
 *  - any other value starting with = + - @ or control whitespace is neutralised
 *    with a leading apostrophe, matching the server-side `toCsv` guard.
 */
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const FORMULA_LEAD = /^[\s]*[=+@-]|^[\t\r\n]/;

export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const guarded = !NUMERIC.test(text) && FORMULA_LEAD.test(text) ? "'" + text : text;
  return /[",\n\r]|^\s|\s$/.test(guarded) || guarded.startsWith("'")
    ? '"' + guarded.replaceAll('"', '""') + '"'
    : guarded;
}

export type CsvOptions = { includeStats: boolean };

/**
 * Flattens one sheet into a matrix: an optional metrics section, then one row per
 * block row under a union of every visible column so Excel can sort and filter.
 */
export function csvMatrix(sheet: ReportSheet, { includeStats }: CsvOptions): (string | number)[][] {
  const lead = includeStats ? ['القسم', 'البيان', 'القيمة'] : ['القسم'];
  const columns = [...lead];
  for (const block of sheet.blocks) {
    for (const header of block.headers) if (!columns.includes(header)) columns.push(header);
  }
  const rows: (string | number)[][] = [];
  if (includeStats) {
    for (const stat of sheet.stats) rows.push(['المؤشرات', stat.label, stat.value.raw ?? stat.value.text]);
  }
  for (const block of sheet.blocks) {
    for (const row of block.rows) {
      const cells: (string | number)[] = new Array(columns.length).fill('');
      cells[0] = block.title;
      block.headers.forEach((header, index) => {
        const target = columns.indexOf(header);
        const cell = row[index];
        if (target >= 1 && cell) cells[target] = cell.raw ?? cell.text;
      });
      rows.push(cells);
    }
  }
  return [columns, ...rows];
}

export function toCsv(matrix: (string | number)[][]): string {
  if (matrix.length === 0) return '\uFEFF';
  return '\uFEFF' + matrix.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** `<report type>-<from>_<to>.csv`, with the period in the name, never in the file. */
export function reportFileName(label: string, filters: ReportFilters): string {
  const slug = label.trim().replace(/\s+/g, '-').replace(/[\\/:*?"<>|]/g, '');
  return `${slug}-${filters.from}_${filters.to}.csv`;
}

/** Browser-only side effect, kept out of the rendering path for testability. */
export function saveCsv(csv: string, fileName: string, doc: Document = document): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = doc.createElement('a');
  link.href = url;
  link.download = fileName;
  doc.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
