import { useRef, useState } from 'react';
import { logout } from '../dashboard';
import { Button, Icon, Notice } from '../ui/controls';

export function PatientMenu({ name }: { name: string }) {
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
        className="care-menu-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={showMenu}
      >
        <Icon name="menu" />
        القائمة
      </button>
      <dialog
        ref={dialog}
        className="ui-dialog care-account-dialog"
        aria-labelledby="care-account-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          setOpen(false);
          setConfirming(false);
          setError('');
        }}
      >
        <div className="ui-title">
          <h2 id="care-account-title">{confirming ? 'تأكيد تسجيل الخروج' : 'حسابي'}</h2>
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
            <a className="care-account-link" href="/app/store">
              <Icon name="store" />
              العودة إلى المتجر
            </a>
            <a className="care-account-link" href="/app/care#treatment">
              <Icon name="chat" />
              العلاج والاستشارات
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
