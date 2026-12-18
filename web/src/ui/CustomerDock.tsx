import { useEffect, useState } from 'react';
import { api } from '../dashboard';
import { sessionUser, staffPortalAvailable } from '../lib/session';
import { Icon } from './controls';
import './customer-dock.css';
import { PatientMenu } from '../care/PatientMenu';
export const destinations: [string, string, string][] = [
  ['shop', 'store', 'المتجر'], ['offers', 'gift', 'العروض'], ['cart', 'cart', 'السلة'],
  ['orders', 'orders', 'طلباتي'], ['profile', 'user', 'حسابي'],
];
export function CustomerDock() {
  const [staffPortal, setStaffPortal] = useState(false);
  useEffect(() => {
    let live = true;
    sessionUser(api).then((user) => {
      if (live) setStaffPortal(Boolean(user && staffPortalAvailable(user)));
    }).catch(() => {
      // The customer destinations remain usable; the staff link stays hidden on an unreadable session.
    });
    return () => { live = false; };
  }, []);
  return <nav className="patient-dock" aria-label="التنقل الرئيسي للعميل">
    {staffPortal && <a className="patient-dock-staff" href="/app/dashboard"><Icon name="dashboard" />بوابة الموظفين</a>}
    {destinations.map(([hash, icon, label]) => hash === 'profile' ? <PatientMenu key={hash} name="حساب العميل" triggerLabel="حسابي" triggerClass="patient-dock-account" /> : <a href={'/app/store#' + hash} key={hash}><Icon name={icon} />{label}</a>)}
  </nav>;
}
