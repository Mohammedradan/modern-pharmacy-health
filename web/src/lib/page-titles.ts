const titles: Record<string, string> = {
  '/app/dashboard': 'لوحة الإدارة',
  '/app/orders': 'الطلبات والعمليات',
  '/app/courier': 'مهام التوصيل',
  '/app/review': 'المراجعات',
  '/app/support': 'الدعم الفني',
  '/app/audit': 'سجل الرقابة',
  '/app/accounting': 'المحاسبة',
  '/app/reports': 'التقارير والتحليلات',
  '/app/categories': 'الفئات والجهات',
  '/app/publishing': 'العروض والنشر',
  '/app/entities': 'طلبات الجهات',
  '/app/pos': 'نقطة البيع',
  '/app/purchasing': 'المشتريات',
  '/app/receiving': 'استلام البضائع',
  '/app/customers': 'حسابات العملاء',
  '/app/suppliers': 'دليل الموردين',
  '/app/staff': 'الموظفون والصلاحيات',
  '/app/branches': 'إدارة الفروع',
  '/app/inventory': 'المخزون والدفعات',
  '/app/catalog': 'دليل الأصناف',
  '/app/settings': 'الإعدادات',
  '/app/care': 'الوصفات وطلبات العلاج',
  '/app/help': 'الدعم والمحادثات',
  '/app/store': 'متجر الصيدلية الحديثة',
  '/app/entity': 'بوابة الجهة',
  '/app/guide': 'دليل الاستخدام',
};

export function pageTitleForPath(pathname: string) {
  const title = titles[pathname];
  if (!title) return 'الصيدلية الحديثة';
  return pathname === '/app/store' ? title : title + ' | الصيدلية الحديثة';
}
