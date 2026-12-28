/**
 * Unified CSV/Excel export engine for the entire pharmacy application.
 *
 * Safety guarantees:
 * - UTF-8 BOM (\uFEFF) always prepended so Arabic opens correctly in Excel.
 * - Arabic column headers (never raw code keys).
 * - Pure numbers (including negative balances) stay unquoted numbers.
 * - Formula-injection guard: cells starting with = + - @ \t \r are neutralised
 *   with a leading apostrophe, matching the server-side toCsv pattern.
 * - File naming: `<report-type>_<branch>_<YYYY-MM-DD>.csv` with invalid chars cleaned.
 * - Optional metadata rows (header info) and trailing totals.
 */

const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const FORMULA_LEAD = /^[\s]*[=+@-]|^[\t\r\n]/;

/** Neutralise a single cell value for safe CSV embedding. */
export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const guarded = !NUMERIC.test(text) && FORMULA_LEAD.test(text) ? "'" + text : text;
  return /[",\n\r]|^\s|\s$/.test(guarded) || guarded.startsWith("'")
    ? '"' + guarded.replaceAll('"', '""') + '"'
    : guarded;
}

export type ExportMetadataRow = { label: string; value: string | number };

export type CsvExportOptions = {
  /** Arabic column headers. */
  columns: string[];
  /** Data rows. Each row must have the same length as columns. */
  rows: (string | number)[][];
  /** Optional metadata rows rendered before the header (e.g. filters, period). */
  metadata?: ExportMetadataRow[];
  /** Optional total rows rendered after data. */
  totals?: ExportMetadataRow[];
  /** Optional title row at the very top. */
  title?: string;
};

/**
 * Builds a matrix from the export options. Metadata rows come first
 * (2 columns: label + value), then the header, then data, then totals.
 */
export function buildMatrix(options: CsvExportOptions): (string | number)[][] {
  const matrix: (string | number)[][] = [];

  if (options.title) {
    matrix.push([options.title]);
  }

  if (options.metadata?.length) {
    for (const row of options.metadata) {
      matrix.push([row.label, row.value]);
    }
    matrix.push([]);
  }

  matrix.push(options.columns);

  for (const row of options.rows) {
    matrix.push(row);
  }

  if (options.totals?.length) {
    matrix.push([]);
    for (const row of options.totals) {
      matrix.push([row.label, row.value]);
    }
  }

  return matrix;
}

/** Converts a matrix to a CSV string with BOM. */
export function toCsv(matrix: (string | number)[][]): string {
  if (matrix.length === 0) return '\uFEFF';
  return '\uFEFF' + matrix.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * Build a safe filename: `<reportType>_<branch>_<YYYY-MM-DD>.csv`
 * Strips invalid filesystem characters and collapses whitespace.
 */
export function exportFilename(
  reportType: string,
  branchName: string,
  date: string = new Date().toISOString().slice(0, 10),
): string {
  const clean = (part: string) =>
    part
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/[\u0000-\u001f]+/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');

  const parts = [clean(reportType), clean(branchName), clean(date)].filter(Boolean);
  return (parts.join('_') || 'export') + '.csv';
}

/** Browser-only download side effect. */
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

/**
 * High-level helper: builds matrix, converts to CSV, triggers download.
 */
export function exportToCsv(
  options: CsvExportOptions,
  reportType: string,
  branchName: string,
  date?: string,
  doc?: Document,
): void {
  const matrix = buildMatrix(options);
  const csv = toCsv(matrix);
  const fileName = exportFilename(reportType, branchName, date);
  saveCsv(csv, fileName, doc);
}
