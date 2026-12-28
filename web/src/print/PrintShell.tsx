import { forwardRef, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { armPrintRoot, disarmPrintRoot } from './printDocument';
import type { PrintSize } from './types';
import './print.css';

type Props = {
  size: PrintSize;
  draft?: boolean | undefined;
  children: ReactNode;
};

export const PrintShell = forwardRef<HTMLDivElement, Props>(function PrintShell(
  { size, draft, children },
  forwarded,
) {
  const inner = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = inner.current;
    if (!node) return;
    armPrintRoot(node);
    return () => disarmPrintRoot(node);
  }, []);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={(node) => {
        inner.current = node;
        if (typeof forwarded === 'function') forwarded(node);
        else if (forwarded) forwarded.current = node;
      }}
      className="print-root"
      data-print-size={size}
      data-print-draft={draft ? 'true' : undefined}
      hidden
      aria-hidden="true"
      dir="rtl"
    >
      {draft ? (
        <div className="print-watermark" aria-hidden="true">
          مسودة غير مرحّلة
        </div>
      ) : null}
      {children}
    </div>,
    document.body,
  );
});
