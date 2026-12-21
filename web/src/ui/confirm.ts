export type ConfirmActionOptions = {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
};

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
    dialog.className = 'ui-dialog ui-confirm-dialog';

    const heading = document.createElement('h2');
    heading.textContent = options.title ?? 'تأكيد الإجراء';
    const titleRow = document.createElement('div');
    titleRow.className = 'ui-title';
    titleRow.append(heading);

    const body = document.createElement('p');
    body.className = 'ui-dialog-body';
    body.textContent = message;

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
    actions.append(cancel, confirm);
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
    confirm.focus();
  });
}
