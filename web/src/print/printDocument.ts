const armed = new Set<HTMLElement>();

function restore(root: HTMLElement, previousTitle: string, onDone?: () => void) {
  root.removeAttribute('data-print-active');
  document.title = previousTitle;
  onDone?.();
}

/**
 * Marks one paper sheet, sets a descriptive PDF title, then restores both
 * after the browser print dialog closes.
 */
export function printDocument(
  root: HTMLElement | null | undefined,
  filename: string,
  onDone?: () => void,
) {
  if (!root) return;
  const previousTitle = document.title;
  document.querySelectorAll('.print-root[data-print-active]').forEach((node) => {
    node.removeAttribute('data-print-active');
  });
  root.setAttribute('data-print-active', '');
  document.title = filename;
  const done = () => {
    window.removeEventListener('afterprint', done);
    restore(root, previousTitle, onDone);
  };
  window.addEventListener('afterprint', done);
  window.print();
}

export function armPrintRoot(root: HTMLElement) {
  armed.add(root);
}

export function disarmPrintRoot(root: HTMLElement) {
  armed.delete(root);
  root.removeAttribute('data-print-active');
}

function onBeforePrint() {
  if (document.querySelector('.print-root[data-print-active]')) return;
  if (armed.size !== 1) return;
  const [only] = armed;
  only?.setAttribute('data-print-active', '');
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', onBeforePrint);
}
