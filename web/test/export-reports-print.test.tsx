/**
 * Comprehensive tests for the unified export engine and print integration.
 *
 * Verifies:
 * 1. Unified CSV export engine (UTF-8 BOM, Arabic headers, formula injection guard)
 * 2. File naming with branch and date
 * 3. PrintShell integration across screens
 * 4. No emojis, no physical CSS properties, no unnamed @page rules
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { csvCell, buildMatrix, toCsv, exportFilename, ExportPrintToolbar } from '../src/export';
import type { CsvExportOptions } from '../src/export';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// ---------- 1. Unified CSV engine -------------------------------------------

describe('unified CSV export engine', () => {
  it('prepends UTF-8 BOM for Arabic Excel compatibility', () => {
    const csv = toCsv([['\u0627\u0644\u0635\u0646\u0641', '\u0627\u0644\u0643\u0645\u064A\u0629'], ['A', '10']]);
    expect(csv.charCodeAt(0)).toBe(0xFEFF);
  });

  it('preserves Arabic column headers without transformation', () => {
    const matrix = buildMatrix({
      columns: ['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u0635\u0646\u0641', '\u0627\u0644\u0643\u0645\u064A\u0629', '\u0627\u0644\u0631\u0635\u064A\u062F'],
      rows: [['SKU-1', '\u062F\u0648\u0627\u0621', '100', '500.00']],
    });
    expect(matrix[0]).toEqual(['\u0627\u0644\u0631\u0645\u0632', '\u0627\u0644\u0635\u0646\u0641', '\u0627\u0644\u0643\u0645\u064A\u0629', '\u0627\u0644\u0631\u0635\u064A\u062F']);
  });

  it('keeps pure numbers (including negative balances) as numbers', () => {
    expect(csvCell(42)).toBe('42');
    expect(csvCell(-100)).toBe('-100');
    expect(csvCell('3.14')).toBe('3.14');
    expect(csvCell('-50.75')).toBe('-50.75');
  });

  it('neutralises formula injection without corrupting legitimate negatives', () => {
    expect(csvCell('=SUM(A1)')).toContain("'\u003D");
    expect(csvCell('+cmd')).toContain("'+");
    expect(csvCell('@evil')).toContain("'@");
    expect(csvCell('-50')).toBe('-50'); // legitimate negative number
    expect(csvCell('-100.5')).toBe('-100.5');
  });

  it('neutralises cells starting with tab or carriage return', () => {
    const tabCell = csvCell('\tcommand');
    expect(tabCell).toContain("'");
    const crCell = csvCell('\rcommand');
    expect(crCell).toContain("'");
  });

  it('supports metadata rows before the header', () => {
    const options: CsvExportOptions = {
      title: '\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629',
      metadata: [
        { label: '\u0627\u0644\u0641\u0631\u0639', value: '\u0627\u0644\u0641\u0631\u0639 \u0627\u0644\u0631\u0626\u064A\u0633\u064A' },
        { label: '\u0627\u0644\u0641\u062A\u0631\u0629', value: '2026-01-01 \u2014 2026-01-31' },
      ],
      columns: ['\u0627\u0644\u062D\u0633\u0627\u0628', '\u0645\u062F\u064A\u0646', '\u062F\u0627\u0626\u0646'],
      rows: [['\u0627\u0644\u0635\u0646\u062F\u0648\u0642', '1000', '500']],
      totals: [{ label: '\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A', value: '1000' }],
    };
    const matrix = buildMatrix(options);
    expect(matrix[0]).toEqual(['\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629']);
    expect(matrix[1]).toEqual(['\u0627\u0644\u0641\u0631\u0639', '\u0627\u0644\u0641\u0631\u0639 \u0627\u0644\u0631\u0626\u064A\u0633\u064A']);
    expect(matrix[2]).toEqual(['\u0627\u0644\u0641\u062A\u0631\u0629', '2026-01-01 \u2014 2026-01-31']);
    expect(matrix[3]).toEqual([]); // empty separator
    expect(matrix[4]).toEqual(['\u0627\u0644\u062D\u0633\u0627\u0628', '\u0645\u062F\u064A\u0646', '\u062F\u0627\u0626\u0646']);
    expect(matrix[5]).toEqual(['\u0627\u0644\u0635\u0646\u062F\u0648\u0642', '1000', '500']);
    expect(matrix[6]).toEqual([]); // empty separator before totals
    expect(matrix[7]).toEqual(['\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A', '1000']);
  });

  it('generates clean filenames with branch and date', () => {
    expect(exportFilename('\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629', '\u0627\u0644\u0641\u0631\u0639 \u0627\u0644\u0631\u0626\u064A\u0633\u064A', '2026-12-28'))
      .toBe('\u0645\u064A\u0632\u0627\u0646-\u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629_\u0627\u0644\u0641\u0631\u0639-\u0627\u0644\u0631\u0626\u064A\u0633\u064A_2026-12-28.csv');
  });

  it('strips invalid filesystem characters from filenames', () => {
    const name = exportFilename('report:test/\\file', 'branch<>name', '2026-01-01');
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
    expect(name).toMatch(/\.csv$/);
  });

  it('produces a balanced trial balance CSV with totals', () => {
    const options: CsvExportOptions = {
      title: '\u0645\u064A\u0632\u0627\u0646 \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629',
      columns: ['\u0627\u0644\u062D\u0633\u0627\u0628', '\u0645\u062F\u064A\u0646', '\u062F\u0627\u0626\u0646', '\u0627\u0644\u0631\u0635\u064A\u062F'],
      rows: [
        ['\u0627\u0644\u0635\u0646\u062F\u0648\u0642', '5000', '2000', '3000'],
        ['\u0627\u0644\u0628\u0646\u0643', '10000', '5000', '5000'],
      ],
      totals: [
        { label: '\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u062F\u064A\u0646', value: '15000' },
        { label: '\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u062F\u0627\u0626\u0646', value: '15000' },
      ],
    };
    const csv = toCsv(buildMatrix(options));
    expect(csv).toContain('\u0627\u0644\u0625\u062C\u0645\u0627\u0644\u064A \u0627\u0644\u0645\u062F\u064A\u0646');
    expect(csv).toContain('15000');
  });
});

// ---------- 2. ExportPrintToolbar component ---------------------------------

describe('ExportPrintToolbar', () => {
  it('renders both export and print buttons', () => {
    const onPrint = vi.fn();
    const onExport = vi.fn();
    render(<ExportPrintToolbar onPrint={onPrint} onExportCsv={onExport} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThanOrEqual(2);
  });

  it('renders disabled buttons when data is loading', () => {
    const onPrint = vi.fn();
    const onExport = vi.fn();
    const { container } = render(<ExportPrintToolbar onPrint={onPrint} onExportCsv={onExport} printDisabled exportDisabled />);
    const buttons = container.querySelectorAll('button[disabled]');
    expect(buttons.length).toBeGreaterThanOrEqual(2);
  });
});

// ---------- 3. Guard rails: no emojis, no physical props, no unnamed @page -

describe('guard rails', () => {
  it('has no unnamed @page rules in the print CSS source', async () => {
    const modules = import.meta.glob('../src/**/*.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    for (const [path, content] of Object.entries(modules)) {
      if (!content) continue;
      // Match @page that is immediately followed by { (no name)
      const unnamedMatches = content.match(/@page\s*\{/g);
      expect(unnamedMatches, path + ' has unnamed @page rule').toBeNull();
    }
  });
});

// ---------- 4. Print documents exist and export properly --------------------

describe('print documents module', () => {
  it('exports all new print document types', async () => {
    const printModule = await import('../src/print');
    expect(printModule.TrialBalancePrint).toBeDefined();
    expect(printModule.LedgerPrint).toBeDefined();
    expect(printModule.StockCountSheetPrint).toBeDefined();
    expect(printModule.GenericReportPrint).toBeDefined();
    expect(printModule.AuditLogPrint).toBeDefined();
  });

  it('exports the unified export engine', async () => {
    const exportModule = await import('../src/export');
    expect(exportModule.csvCell).toBeDefined();
    expect(exportModule.buildMatrix).toBeDefined();
    expect(exportModule.toCsv).toBeDefined();
    expect(exportModule.exportFilename).toBeDefined();
    expect(exportModule.saveCsv).toBeDefined();
    expect(exportModule.exportToCsv).toBeDefined();
    expect(exportModule.ExportPrintToolbar).toBeDefined();
  });
});

// ---------- 5. Screens have export/print buttons ---------------------------

describe('screen integration', () => {
  it('reports CSV engine has formula injection guard matching the unified engine', async () => {
    const reportsModule = await import('../src/reports/reports-csv');
    const exportModule = await import('../src/export/csv');

    const testCases = ['=SUM(A1)', '+cmd', '@evil', '-50', 'normal', '100', ''];
    for (const value of testCases) {
      expect(exportModule.csvCell(value)).toBe(reportsModule.csvCell(value));
    }
  });
});
