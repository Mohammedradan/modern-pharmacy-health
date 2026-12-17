import { useId, useRef, useState } from 'react';
import { logout } from '../dashboard';
import { Button, Icon, Notice } from '../ui/controls';
import './care.css';

export function PatientMenu({ name, triggerLabel = 'القائمة', triggerClass = 'care-menu-trigger' }: { name: string; triggerLabel?: string; triggerClass?: string }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function showMenu() {
    if (dialog.current?.open) return;
    setError('');
    setConfirming(false);
    setOpen(true);
    dialog.current?.showModal();
  }

  async function confirmLogout() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await logout();
      location.replace('/app/login');
    } catch {
      setError('تعذّر تأكيد تسجيل الخروج. تحقق من الاتصال وحاول مجددًا.');
      setBusy(false);
    }
  }

  return (
    <>
      <button
        className={triggerClass}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={showMenu}
      >
        <Icon name={triggerLabel === 'حسابي' ? 'user' : 'menu'} />
        {triggerLabel}
      </button>
      <dialog
        role="dialog"
        aria-modal="true"
        ref={dialog}
        className="ui-dialog care-account-dialog"
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClick={(event) => { if ((event.target as Element).closest('a')) dialog.current?.close(); }}
        onClose={() => {
          setOpen(false);
          setConfirming(false);
          setError('');
        }}
      >
        <div className="ui-title">
          <h2 id={titleId}>{confirming ? 'تأكيد تسجيل الخروج' : 'حسابي'}</h2>
          <Button
            aria-label="إغلاق"
            icon="close"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          />
        </div>
        {confirming ? (
          <>
            <p>هل تريد تسجيل الخروج من هذا الجهاز؟</p>
            {error && <Notice kind="error">{error}</Notice>}
            <div className="ui-actions">
              <Button
                className="quiet"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  setError('');
                }}
              >
                إلغاء
              </Button>
              <Button disabled={busy} onClick={() => void confirmLogout()}>
                {busy ? 'جارٍ تسجيل الخروج…' : 'تأكيد تسجيل الخروج'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="care-account-identity">
              <Icon name="user" />
              <div>
                <strong>{name}</strong>
                <small>حساب العميل</small>
              </div>
            </div>
            <a className="care-account-link" href="/app/store#orders"><Icon name="orders" />طلباتي</a>
            <a className="care-account-link" href="/app/help"><Icon name="support" />الدعم والمحادثات</a>
            <a className="care-account-link" href="/app/store#profile"><Icon name="user" />بياناتي وعناوين التوصيل</a>
            <a className="care-account-link" href="/app/store">
              <Icon name="store" />
              العودة إلى المتجر
            </a>
            <a className="care-account-link" href="/app/care#treatment">
              <Icon name="chat" />
              رعايتي الصحية (الوصفات والعلاج)
            </a>
            <button
              className="care-account-logout"
              type="button"
              onClick={() => {
                setError('');
                setConfirming(true);
              }}
            >
              <Icon name="logout" />
              تسجيل الخروج
            </button>
          </>
        )}
      </dialog>
    </>
  );
}
