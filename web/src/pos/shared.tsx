import { useEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { Button } from '../ui/controls';
import { writer, type Change } from '../command';
import { isRecord } from '../lib/errors';
import { message } from './model';
export function Modal({
  title,
  busy,
  close,
  children,
}: {
  title: string;
  busy?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="ui-dialog till-modal"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="till-head">
        <h2>{title}</h2>
        <Button disabled={busy} className="quiet" icon="close" aria-label="إغلاق" onClick={close} />
      </div>
      {children}
    </dialog>
  );
}
export function useCommand(branch: string) {
  const [write] = useState(() => writer(branch)),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const pending = useRef(false);
  async function send(build: () => Change, key: string, done: (id: string) => void, failed?: () => void) {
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
      failed?.();
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  return { send, busy, error, fail };
}
