import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Button, Icon } from './controls';
import { useUnsavedGuard, type UnsavedGuard } from './unsaved';

const CloseContext = createContext<() => void>(() => {});
/** The dialog's guarded close, for a cancel button inside its content. */
export const useDialogClose = () => useContext(CloseContext);

function editsData(target: EventTarget) {
  return !(
    target instanceof HTMLElement &&
    (target.matches('input[type="search"]') || target.closest('[data-unguarded]'))
  );
}

/**
 * The one modal frame of the React app: header with a fixed 44px close button,
 * padded body, shared backdrop, focus restoration, and a warning before typed
 * data is lost through Escape, the close button or a cancel button.
 *
 * The parent mounts it to open and unmounts it from `onClose`. Closing after a
 * successful save goes straight through the parent and is never challenged.
 */
export function DialogFrame({
  title,
  icon,
  className = '',
  busy = false,
  dismissible = false,
  guard: shared,
  resetKey,
  scrollKey,
  bodyClassName = '',
  headerAction,
  footer,
  onClose,
  children,
}: {
  title: ReactNode;
  icon?: string;
  className?: string;
  busy?: boolean;
  /** Read-only content may also be closed by clicking the backdrop. */
  dismissible?: boolean;
  guard?: UnsavedGuard;
  resetKey?: unknown;
  /** Scroll back to the top when the visible step changes. */
  scrollKey?: unknown;
  bodyClassName?: string;
  /** Extra header control placed before the close button. */
  headerAction?: ReactNode;
  /** Sticky action row outside the padded body. */
  footer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const own = useUnsavedGuard(resetKey);
  const guard = shared ?? own;
  const asking = useRef(false);
  const pressedBackdrop = useRef(false);
  const leaving = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    leaving.current = false;
    if (!dialog.open) dialog.showModal();
    // Close while still attached so the browser returns focus to the trigger.
    return () => {
      leaving.current = true;
      if (dialog.open) dialog.close();
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.scrollTo?.(0, 0);
    // A step change can remove the focused control; keep the keyboard inside.
    if (!dialog.contains(document.activeElement))
      dialog.querySelector<HTMLElement>('.ui-dialog-close')?.focus();
  }, [scrollKey]);
  function requestClose() {
    if (busy || asking.current) return;
    if (!guard.isDirty()) return onClose();
    asking.current = true;
    void guard.leave().then((accepted) => {
      asking.current = false;
      if (accepted) onClose();
    });
  }
  return (
    <dialog
      ref={ref}
      className={('ui-dialog ' + className).trim()}
      aria-labelledby={id}
      aria-busy={busy || undefined}
      // Browsers may skip a prevented `cancel` on the next Escape; the key event is reliable.
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        requestClose();
      }}
      onClose={(event) => {
        if (leaving.current || event.target !== event.currentTarget || event.currentTarget.open) return;
        // A forced native close (such as the Android back gesture) still passes the guard.
        if (busy || guard.isDirty()) event.currentTarget.showModal();
        requestClose();
      }}
      onCancel={(event) => {
        // `cancel` also bubbles from a file picker inside the dialog.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        requestClose();
      }}
      onMouseDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (dismissible && pressedBackdrop.current && event.target === event.currentTarget)
          requestClose();
      }}
    >
      <CloseContext.Provider value={requestClose}>
        <div className="ui-title">
          <h2 id={id}>
            {icon && <Icon name={icon} />}
            {title}
          </h2>
          <div className="ui-title-actions">
            {headerAction}
            <Button
              className="ui-dialog-close"
              icon="close"
              aria-label="إغلاق"
              disabled={busy}
              onClick={requestClose}
            />
          </div>
        </div>
        <div
          className={('ui-dialog-body ' + bodyClassName).trim()}
          onChange={(event: FormEvent) => {
            if (editsData(event.target)) guard.mark();
          }}
        >
          {children}
        </div>
        {footer}
      </CloseContext.Provider>
    </dialog>
  );
}

/** Confirm first (rightmost in RTL), then cancel. */
export function DialogActions({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={('ui-actions ' + className).trim()}>{children}</div>;
}

export function DialogCancel({
  children = 'إلغاء',
  disabled,
  initialFocus = false,
}: {
  children?: ReactNode;
  disabled?: boolean;
  /** Destructive steps start on cancel so an accidental Enter changes nothing. */
  initialFocus?: boolean;
}) {
  const close = useDialogClose();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (initialFocus) ref.current?.focus();
  }, [initialFocus]);
  return (
    <Button ref={ref} className="quiet" disabled={disabled} onClick={close}>
      {children}
    </Button>
  );
}
