import { useEffect, useState } from 'react';
import { Button, Dialog, Notice, SearchField, SelectField } from '../ui/controls';
import { DataTable, Metric, Panel } from '../ui/data';

type Example = { id: string; name: string; status: string };
const sample: Example[] = [
  { id: 'ORD-000012', name: 'مثال توضيحي', status: 'جاهز' },
  { id: 'ORD-000013', name: 'اسم تجريبي طويل لاختبار التفاف النص على الشاشة الصغيرة', status: 'قيد المراجعة' },
];
const colors = [
  ['العلامة', '--brand'], ['خلفية الصفحة', '--page'], ['سطح البطاقة', '--surface'],
  ['النص', '--ink'], ['نص ثانوي', '--muted'], ['نجاح', '--success'],
  ['تنبيه', '--warning'], ['خطر', '--danger'],
];

export function Showcase() {
  const [dark, setDark] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  useEffect(() => {
    const previous = document.documentElement.getAttribute('data-theme');
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    return () => {
      if (previous === null) delete document.documentElement.dataset.theme;
      else document.documentElement.setAttribute('data-theme', previous);
    };
  }, [dark]);
  return (
    <div className="ds-page" dir="rtl" lang="ar">
      <div className="ds-top">
        <div><span className="ds-kicker">الصيدلية الحديثة · بيئة التطوير</span><h1>دليل المكونات</h1><p>مرجع حي للمكونات المشتركة، ببيانات تجريبية فقط.</p></div>
        <Button className="quiet" aria-pressed={dark} onClick={() => setDark(!dark)}>{dark ? 'الوضع الفاتح' : 'الوضع الداكن'}</Button>
      </div>
      <div className="ds-content">
        <section className="ds-section" aria-labelledby="ds-colors">
          <div><h2 id="ds-colors">الألوان الدلالية</h2><p>تتغير العينات مع السمة؛ يجب اختبار التباين في سياق الاستخدام الفعلي.</p></div>
          <div className="ds-swatches">{colors.map(([label, token]) => <div className="ds-swatch" key={token}><span style={{ background: `var(${token})` }} aria-hidden="true" /><strong>{label}</strong><code dir="ltr">{token}</code></div>)}</div>
        </section>
        <section className="ds-section" aria-labelledby="ds-actions">
          <div><h2 id="ds-actions">الأزرار والحقول</h2><p>جرّب التركيز بلوحة المفاتيح وحالات التعطيل.</p></div>
          <div className="ds-row"><Button icon="check">إجراء رئيسي</Button><Button className="quiet">إجراء ثانوي</Button><Button className="negative">إجراء حساس</Button><Button disabled>غير متاح</Button><Button className="quiet" disabled>إجراء ثانوي معطل</Button><Button icon="refresh" aria-label="تحديث تجريبي" /></div>
          <div className="ds-fields"><SearchField label="بحث تجريبي" value={search} onChange={setSearch} /><SelectField label="تصفية تجريبية" value={filter} onChange={setFilter} options={[{value: 'all', label: 'كل الحالات'}, {value: 'ready', label: 'جاهز'}]} /></div>
        </section>
        <section className="ds-section" aria-labelledby="ds-notices">
          <div><h2 id="ds-notices">التنبيهات والحالات</h2><p>المعنى لا يعتمد على اللون وحده.</p></div>
          <div className="ds-notices"><Notice kind="loading">جارٍ تحميل البيانات التجريبية…</Notice><Notice kind="success">تم حفظ المثال بنجاح.</Notice><Notice kind="error">تعذّر حفظ المثال؛ حاول مجددًا.</Notice><Notice kind="empty">لا توجد نتائج في هذا المثال.</Notice></div>
        </section>
        <section className="ds-section" aria-labelledby="ds-status">
          <div><h2 id="ds-status">حالات الخدمة (هوية الموبايل)</h2><p>رموز الحالة المحايدة من design-tokens.css: متاح، مشغول، تنظيف، صيانة.</p></div>
          <div className="ds-row">
            {([
              ['متاح', '--status-available', '--status-available-bg'],
              ['مشغول', '--status-occupied', '--status-occupied-bg'],
              ['تنظيف', '--status-cleaning', '--status-cleaning-bg'],
              ['صيانة', '--status-maintenance', '--status-maintenance-bg'],
            ] as const).map(([label, foreground, background]) => (
              <span
                key={label}
                className="ds-status"
                style={{ background: `var(${background})`, color: `var(${foreground})` }}
              >{label}</span>
            ))}
          </div>
        </section>
        <section className="ds-section" aria-labelledby="ds-data">
          <div><h2 id="ds-data">البطاقات والجداول</h2><p>بيانات تجريبية لقياس عرض الأرقام والنصوص الطويلة.</p></div>
          <div className="metrics ds-metrics"><Metric title="مبيعات تجريبية" value={<bdi>123,456.00 ر.ي</bdi>} path="#ds-data" tone="green" icon="reports" /><Metric title="طلبات تجريبية" value="12" path="#ds-data" tone="blue" icon="orders" /></div>
          <Panel title="طلبات تجريبية" icon="orders"><DataTable label="الطلبات التجريبية" rows={sample} rowKey={(row) => row.id} empty="لا توجد طلبات." columns={[{label: 'رقم الطلب', cell: (row) => <bdi>{row.id}</bdi>}, {label: 'العميل', cell: (row) => row.name}, {label: 'الحالة', cell: (row) => row.status}]} /></Panel>
          <Panel title="حالة فارغة" icon="inbox"><DataTable<Example> label="مثال فارغ" rows={[]} rowKey={(row) => row.id} empty="لا توجد نتائج تجريبية." columns={[]} /></Panel>
        </section>
        <section className="ds-section" aria-labelledby="ds-dialog">
          <div><h2 id="ds-dialog">النوافذ</h2><p>نافذة أصلية للتجربة دون حفظ أو إرسال بيانات.</p></div>
          <Dialog title="مثال على نافذة" trigger="فتح النافذة" confirm={{ label: 'تأكيد تجريبي', action: () => {} }}><p>هذا المثال لا ينفذ أي عملية. جرّب الإغلاق والعودة إلى موضع التركيز.</p></Dialog>
        </section>
      </div>
    </div>
  );
}
