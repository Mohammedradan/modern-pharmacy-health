import { Icon } from './controls';
import './customer-dock.css';
import { PatientMenu } from '../care/PatientMenu';
export const destinations: [string, string, string][] = [
  ['shop', 'store', 'المتجر'], ['offers', 'gift', 'العروض'], ['cart', 'cart', 'السلة'],
  ['orders', 'orders', 'طلباتي'], ['profile', 'user', 'حسابي'],
];
export function CustomerDock() {
  return <nav className="patient-dock" aria-label="التنقل الرئيسي للعميل">
    {destinations.map(([hash, icon, label]) => hash === 'profile' ? <PatientMenu key={hash} name="حساب العميل" triggerLabel="حسابي" triggerClass="patient-dock-account" /> : <a href={'/app/store#' + hash} key={hash}><Icon name={icon} />{label}</a>)}
  </nav>;
}
