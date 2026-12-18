import { Component, useRef, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './controls';

type Link = { path: string; label: string; icon: string };
type StaffProps = {
  navigation: ReactNode;
  toolbar: ReactNode;
  home: Link;
  shortcuts: Link[];
  children: ReactNode;
  onNavigate?: (target: URL, source: HTMLAnchorElement) => boolean;
  routeKey?: string;
  drawerFooter?: ReactNode;
};
export class RouteErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page rendering failed:', location.pathname, error, info.componentStack);
  }
  override render() {
    if (this.state.failed) return <section className="panel" role="alert"><h1>تعذّر عرض الصفحة</h1><p>حاول مجددًا، أو انتقل إلى قسم آخر.</p><button className="ui-button" onClick={() => this.setState({ failed: false })}>إعادة المحاولة</button></section>;
    return this.props.children;
  }
}

export function mobileDockLinks(home: Link, shortcuts: Link[], pathname: string): Link[] {
  const available = shortcuts.filter((page) => page.path !== home.path);
  const priority = [pathname, '/app/courier', '/app/orders', '/app/pos', '/app/inventory'];
  const ordered = [...available].sort((a, b) => {
    const ai = priority.indexOf(a.path);
    const bi = priority.indexOf(b.path);
    return (ai < 0 ? priority.length : ai) - (bi < 0 ? priority.length : bi);
  });
  return [home, ...ordered.slice(0, 3)];
}

const dockLabels: Record<string, string> = {
  'الطلبات والعمليات': 'الطلبات',
  'المبيعات والكاشير': 'المبيعات',
};

export function StaffLayout({ navigation, toolbar, home, shortcuts, children, onNavigate, routeKey, drawerFooter }: StaffProps) {
  const drawer = useRef<HTMLDialogElement>(null);
  const open = () => drawer.current?.showModal();
  return (
    <div className="staff-layout" onClick={(event) => {
      if (!onNavigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement) || target.target || target.hasAttribute('download')) return;
      const url = new URL(target.href, location.href);
      if (url.origin !== location.origin || (!target.dataset.searchTerm && url.pathname === location.pathname && url.search === location.search)) return;
      if (onNavigate(url, target)) event.preventDefault();
    }}>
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
        <div className="drawer-navigation">{navigation}</div>
        {drawerFooter}
      </dialog>
      <header>
        <button className="menu" aria-label="القائمة" aria-haspopup="dialog" onClick={open}>
          <Icon name="menu" />
        </button>
        {toolbar}
      </header>
      <main><RouteErrorBoundary key={routeKey}>{children}</RouteErrorBoundary></main>
      <div className="dock" role="navigation" aria-label="الوصول السريع">
        {mobileDockLinks(home, shortcuts, location.pathname).map((p) => (
          <a key={p.path} href={p.path} aria-label={p.label} aria-current={location.pathname === p.path ? 'page' : undefined}>
            <Icon name={p.icon} /><span>{dockLabels[p.label] ?? p.label}</span>
          </a>
        ))}
        <button aria-haspopup="dialog" onClick={open}>
          <Icon name="menu" />
          <span>المزيد</span>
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
      <div role="navigation" aria-label="التنقل الرئيسي للعميل">
        {navigation}
      </div>
    </div>
  );
}
