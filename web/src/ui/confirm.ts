export type ConfirmActionOptions = {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /**
   * `warning` keeps the action reversible-looking (the shared orange tone) for
   * decisions such as accepting short-dated goods. Both tones start on cancel.
   */
  tone?: 'danger' | 'warning';
};

let sequence = 0;

/**
 * Promise-based in-app confirmation built on the native dialog element.
 * It keeps focus management and Escape behaviour without browser-native prompts.
 */
export function confirmAction(
  message: string,
  options: ConfirmActionOptions = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className =
      'ui-dialog ui-confirm-dialog' + (options.tone === 'warning' ? ' ui-confirm-warning' : '');
    // Warnings and destructive steps both interrupt, so both are alert dialogs.
    if (options.destructive || options.tone === 'warning')
      dialog.setAttribute('role', 'alertdialog');

    const heading = document.createElement('h2');
    heading.textContent = options.title ?? 'تأكيد الإجراء';
    heading.id = 'ui-confirm-title-' + ++sequence;
    dialog.setAttribute('aria-labelledby', heading.id);
    const titleRow = document.createElement('div');
    titleRow.className = 'ui-title';
    titleRow.append(heading);

    const body = document.createElement('p');
    body.className = 'ui-dialog-body';
    body.textContent = message;
    body.id = heading.id + '-message';
    dialog.setAttribute('aria-describedby', body.id);

    const actions = document.createElement('div');
    actions.className = 'ui-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ui-button quiet';
    cancel.textContent = options.cancelLabel ?? 'إلغاء';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = options.destructive ? 'ui-button negative' : 'ui-button';
    confirm.textContent = options.confirmLabel ?? 'متابعة';
    // Confirm first (rightmost in RTL), then cancel.
    actions.append(confirm, cancel);
    dialog.append(titleRow, body, actions);
    document.body.append(dialog);

    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(accepted);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };

    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) finish(false);
    });

    dialog.showModal();
    // An accidental Enter must never accept a destructive step or a warning.
    (options.destructive || options.tone === 'warning' ? cancel : confirm).focus();
  });
}
