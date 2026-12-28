import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { preparePage } from '../../server/public/platform-session.js';
import { BootScreen } from './ui/boot';
import { onClientNavigation } from './lib/navigation';
import { pageTitleForPath } from './lib/page-titles';
// Shared primitives stay in the entry: design tokens, the Cairo font faces, the
// reset and the design-system components every screen reuses.
import './style.css';
import './ui/components.css';
import './boot.css';
import './print/print.css';

/**
 * Route roots are resolved lazily so the access screen never downloads the
 * staff shell, the POS, the tables or the management modules.
 */
const Access = lazy(() => import('./access/Access'));
const App = lazy(() => import('./app/App').then((module) => ({ default: module.App })));
const Store = lazy(() => import('./store/Store'));
const Care = lazy(() => import('./care/Care'));
const Support = lazy(() => import('./support/Support'));
const CustomerDock = lazy(() => import('./ui/CustomerDock').then((m) => ({ default: m.CustomerDock })));
const EntityPortal = lazy(() => import('./management/EntityPortal').then((m) => ({ default: m.EntityPortal })));

type Screen = 'login' | 'enroll' | 'register' | 'entity' | 'store' | 'care' | 'help' | 'staff';

function screenFor(pathname: string): Screen {
  if (pathname === '/app/login') return 'login';
  if (pathname === '/app/enroll') return 'enroll';
  if (pathname === '/app/register') return 'register';
  if (pathname === '/app/entity') return 'entity';
  if (pathname === '/app/store') return 'store';
  if (pathname === '/app/care') return 'care';
  if (pathname === '/app/help') return 'help';
  return 'staff';
}

const initialPath = location.pathname;
const initialScreen = screenFor(initialPath);

// Session bootstrap for the access and entity screens (frame-free in-app layout hint).
if (initialScreen === 'login' || initialScreen === 'enroll' || initialScreen === 'register' || initialScreen === 'entity') {
  preparePage();
}

try {
  document.documentElement.dataset.theme = localStorage.getItem('pharmacy-theme') === 'dark' ? 'dark' : 'light';
} catch {
  document.documentElement.dataset.theme = 'light';
}

if (initialScreen === 'help' || initialScreen === 'care' || initialScreen === 'store' || initialScreen === 'entity') {
  document.title = pageTitleForPath(initialPath);
}

/**
 * Single root for every screen. `login()` in dashboard.ts switches to the access
 * screen through the client-side navigator instead of a full page reload, so the
 * session bootstrap, the font and the icon sprite are never re-fetched.
 */
function Root() {
  const [pathname, setPathname] = useState(initialPath);
  useEffect(
    () => onClientNavigation((url) => setPathname(new URL(url, location.href).pathname)),
    [],
  );
  const screen = screenFor(pathname);
  if (screen === 'login' || screen === 'enroll' || screen === 'register') {
    return (
      <Suspense fallback={<BootScreen label="تحميل خدمات الحساب…" />}>
        <Access mode={screen} />
      </Suspense>
    );
  }
  if (screen === 'entity') {
    return (
      <Suspense fallback={<BootScreen label="تحميل بوابة الجهة…" />}>
        <EntityPortal />
      </Suspense>
    );
  }
  if (screen === 'help') {
    return (
      <Suspense fallback={<BootScreen label="تحميل الدعم…" />}>
        <div className="patient-shell">
          <Support />
          <CustomerDock />
        </div>
      </Suspense>
    );
  }
  if (screen === 'care') {
    return (
      <Suspense fallback={<BootScreen label="تحميل خدماتك…" />}>
        <div className="patient-shell">
          <Care />
          <CustomerDock />
        </div>
      </Suspense>
    );
  }
  if (screen === 'store') {
    return (
      <Suspense fallback={<BootScreen label="تحميل المتجر…" />}>
        <Store />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<BootScreen />}>
      <App />
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
