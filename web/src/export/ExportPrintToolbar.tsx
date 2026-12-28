import { Button } from '../ui/controls';

/**
 * Shared toolbar with Print/PDF and Export Excel/CSV buttons.
 * Consistent disabled states and accessible labels.
 */
export function ExportPrintToolbar({
  onPrint,
  onExportCsv,
  printLabel = '\u0637\u0628\u0627\u0639\u0629 / PDF',
  exportLabel = '\u062A\u0635\u062F\u064A\u0631 Excel / CSV',
  printDisabled = false,
  exportDisabled = false,
}: {
  onPrint: () => void;
  onExportCsv: () => void;
  printLabel?: string;
  exportLabel?: string;
  printDisabled?: boolean;
  exportDisabled?: boolean;
}) {
  return (
    <div className="export-print-toolbar">
      <Button
        className="quiet"
        icon="download"
        onClick={onExportCsv}
        disabled={exportDisabled}
      >
        {exportLabel}
      </Button>
      <Button
        className="quiet"
        icon="print"
        onClick={onPrint}
        disabled={printDisabled}
      >
        {printLabel}
      </Button>
    </div>
  );
}
