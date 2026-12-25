import { useEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { DialogFrame } from '../ui/dialog';
import { writer, type Change } from '../command';
import { isApiError, isRecord } from '../lib/errors';
import { message } from './model';

/**
 * The till keeps at most one of its own dialogs open: a dialog that opens
 * while another is mounted closes the previous one, so `dialog[open]` can
 * never stack on any path (document conflicts, alerts, choosers alike).
 */
let activeModal: { close: () => void } | null = null;

export function Modal({
  title,
  busy,
  dismissible,
  resetKey,
  close,
  footer,
  children,
}: {
  title: string;
  busy?: boolean;
  dismissible?: boolean;
  resetKey?: unknown;
  close: () => void;
  /** Sticky action row outside the padded body, per DialogFrame. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const holder = useRef({ close });
  holder.current.close = close;
  useEffect(() => {
    const self = holder.current,
      previous = activeModal;
    activeModal = self;
    if (previous && previous !== self) previous.close();
    return () => {
      if (activeModal === self) activeModal = null;
    };
  }, []);
  return (
    <DialogFrame
      title={title}
      className="till-modal"
      busy={busy === true}
      dismissible={dismissible === true}
      resetKey={resetKey}
      footer={footer}
      onClose={close}
    >
      {children}
    </DialogFrame>
  );
}
export function useCommand(branch: string) {
  const [write] = useState(() => writer(branch)),
    [busy, wait] = useState(false),
    [error, say] = useState(''),
    [shortage, short] = useState(false);
  function fail(text: string) {
    short(false);
    say(text);
  }
  const pending = useRef(false);
  async function send(
    build: () => Change,
    key: string,
    done: (id: string) => void,
    /** The caller decides whether the failure is definite or leaves an uncertain result. */
    failed?: (error: unknown) => void,
  ) {
    if (pending.current) return;
    pending.current = true;
    wait(true);
    fail('');
    try {
      const result = await write(build(), (v) =>
        z.object({ [key]: z.object({ id: z.string().min(1) }) }).parse(v),
      );
      const entry = isRecord(result) && isRecord(result[key]) ? result[key] : {};
      done(z.string().min(1).parse(entry.id));
    } catch (e) {
      fail(message(e));
      short(isApiError(e) && e.code === 'INSUFFICIENT_STOCK');
      failed?.(e);
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  return { send, busy, error, fail, /** The last failure was a stock conflict. */ shortage };
}
