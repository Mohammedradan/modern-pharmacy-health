import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { Button, Icon } from '../ui/controls';
import type { ReportBlock } from './reports-model';

/**
 * Column customisation. Actions live in the dialog footer only — never inside the
 * padded body — and the dialog is dismissible because nothing is being edited.
 */
export function ColumnsDialog({
  blocks,
  hidden,
  onToggle,
  onShowAll,
  onClose,
}: {
  blocks: { title: string; rows: number }[];
  hidden: string[];
  onToggle: (title: string) => void;
  onShowAll: () => void;
  onClose: () => void;
}) {
  return (
    <DialogFrame
      title="تخصيص أقسام التقرير"
      icon="settings"
      className="reports-dialog"
      dismissible
      onClose={onClose}
      footer={
        <DialogActions>
          <Button className="quiet" icon="refresh" onClick={onShowAll} disabled={hidden.length === 0}>
            إظهار كل الأقسام
          </Button>
          <DialogCancel>إغلاق</DialogCancel>
        </DialogActions>
      }
    >
      <p className="reports-hint">الأقسام المخفيّة تُستثنى من العرض والطباعة وتصدير CSV.</p>
      <ul className="reports-column-list">
        {blocks.map((block) => (
          <li key={block.title}>
            <label>
              <input
                type="checkbox"
                checked={!hidden.includes(block.title)}
                onChange={() => onToggle(block.title)}
              />
              <span>{block.title}</span>
              <small>{block.rows} صفًا</small>
            </label>
          </li>
        ))}
      </ul>
    </DialogFrame>
  );
}

/** Read-only preview of one section, for a manager checking the detail before export. */
export function DetailsDialog({ block, onClose }: { block: ReportBlock; onClose: () => void }) {
  return (
    <DialogFrame
      title={block.title}
      icon="reports"
      className="reports-dialog reports-dialog-wide"
      dismissible
      onClose={onClose}
      footer={
        <DialogActions>
          <DialogCancel>إغلاق</DialogCancel>
        </DialogActions>
      }
    >
      <div className="ui-table-viewport" role="region" aria-label={`تفاصيل ${block.title}`} tabIndex={0}>
        <table className="ui-table" aria-label={block.title}>
          <thead>
            <tr>
              {block.headers.map((header) => (
                <th scope="col" key={header}>
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>
                    <span className="cell-label">{block.headers[cellIndex]}</span>
                    <bdi dir={cell.isCode ? 'ltr' : undefined}>{cell.text}</bdi>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="reports-hint">
        <Icon name="info" />
        معاينة للقراءة فقط؛ لإخراجها استخدم التصدير أو الطباعة.
      </p>
    </DialogFrame>
  );
}
