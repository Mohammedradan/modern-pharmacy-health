import { useId, useRef, type ComponentPropsWithRef, type ReactNode } from 'react';

export function Icon({ name }: { name: string }) {
  return (
    <svg aria-hidden="true">
      <use href={'/icons.svg#' + name} />
    </svg>
  );
}

export function Button({
  icon,
  children,
  className = '',
  type = 'button',
  ...props
}: ComponentPropsWithRef<'button'> & { icon?: string }) {
  const normalizedClass = className
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => (token === 'danger' ? 'negative' : token))
    .join(' ');
  return (
    <button {...props} type={type} className={('ui-button ' + normalizedClass).trim()}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

type Field = { label: string; value: string; onChange: (value: string) => void };
export function SearchField({ label, value, onChange, placeholder }: Field & { placeholder?: string }) {
  return (
    <label className="ui-search">
      <Icon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder ?? label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !value) return;
          // The first Escape clears the search; the next one reaches the dialog.
          e.preventDefault();
          onChange('');
        }}
      />
    </label>
  );
}
export function SelectField({
  label,
  value,
  onChange,
  options,
}: Field & { options: { value: string; label: string }[] }) {
  return (
    <select
      className="ui-select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function Notice({
  kind,
  children,
}: {
  kind: 'loading' | 'error' | 'empty' | 'success';
  children: ReactNode;
}) {
  return (
    <div className={'ui-notice ' + kind} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon name={{ loading: 'refresh', error: 'warning', empty: 'inbox', success: 'check' }[kind]} />
      {children}
    </div>
  );
}

// Keep the trigger mounted: native dialog returns focus to it on close and Escape.
export function Dialog({
  title,
  trigger,
  children,
  confirm,
}: {
  title: string;
  trigger: ReactNode;
  children: ReactNode;
  confirm?: { label: string; action: () => void };
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className="ui-trigger"
        aria-haspopup="dialog"
        onClick={() => ref.current?.showModal()}
      >
        {trigger}
      </button>
      <dialog className="ui-dialog" ref={ref} aria-labelledby={id}>
        <div className="ui-title">
          <h2 id={id}>{title}</h2>
          <Button className="ui-dialog-close" aria-label="إغلاق" icon="close" onClick={() => ref.current?.close()} />
        </div>
        <div className="ui-dialog-body">{children}</div>
        {confirm && (
          <div className="ui-actions">
            <Button
              onClick={() => {
                ref.current?.close();
                confirm.action();
              }}
            >
              {confirm.label}
            </Button>
            <Button className="quiet" onClick={() => ref.current?.close()}>
              إلغاء
            </Button>
          </div>
        )}
      </dialog>
    </>
  );
}
