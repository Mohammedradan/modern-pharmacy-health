import { useRef, type ReactNode } from 'react';
import { Icon } from './controls';

type Link = { path: string; label: string; icon: string };
type StaffProps = {
  navigation: ReactNode;
  toolbar: ReactNode;
  home: Link;
  shortcuts: Link[];
  children: ReactNode;
};
export function StaffLayout({ navigation, toolbar, home, shortcuts, children }: StaffProps) {
  const drawer = useRef<HTMLDialogElement>(null);
  const open = () => drawer.current?.showModal();
  return (
    <div className="staff-layout">
      <aside>{navigation}</aside>
      <dialog
        className="drawer"
        ref={drawer}
        aria-label="أقسام المنصة"
        onClick={(e) => {
          if (e.target === drawer.current || (e.target as Element).closest('a')) drawer.current?.close();
        }}
      >
        <button aria-label="إغلاق القائمة" onClick={() => drawer.current?.close()}>
          <Icon name="close" />
        </button>
        {navigation}
      </dialog>
      <header>
        <button className="menu" aria-label="القائمة" aria-haspopup="dialog" onClick={open}>
          <Icon name="menu" />
        </button>
        {toolbar}
      </header>
      <main>{children}</main>
      <div className="dock" role="navigation" aria-label="الوصول السريع">
        {[home, ...shortcuts].map((p) => (
          <a key={p.path} href={p.path} aria-current={location.pathname === p.path ? 'page' : undefined}>
            <Icon name={p.icon} />
            {p.label}
          </a>
        ))}
        <button aria-haspopup="dialog" onClick={open}>
          <Icon name="menu" />
          المزيد
        </button>
      </div>
    </div>
  );
}

// Composition slots only: the host screen owns permissions, data and commands.
export function CheckoutLayout({ catalog, basket }: { catalog: ReactNode; basket: ReactNode }) {
  return (
    <div className="checkout-layout">
      <section aria-label="الأصناف">{catalog}</section>
      <section aria-label="سلة البيع">{basket}</section>
    </div>
  );
}
export function CustomerLayout({
  products,
  navigation,
}: {
  products: ReactNode;
  navigation: ReactNode;
}) {
  return (
    <div className="customer-layout">
      <section aria-label="المنتجات">{products}</section>
      <div role="navigation" aria-label="خدمات العميل">
        {navigation}
      </div>
    </div>
  );
}
