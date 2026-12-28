export type GuideAccess = {
  requiresAll?: readonly string[];
  requiresAny?: readonly string[];
  branchRequired?: boolean;
};

export type GuideStep = {
  id: string;
  title: string;
  body: string;
  access?: GuideAccess;
};

export type GuideFaq = {
  id: string;
  question: string;
  answer: string;
  access?: GuideAccess;
};

export type GuideSection = {
  id: string;
  title: string;
  summary: string;
  icon: string;
  route: string | null;
  access: GuideAccess;
  steps: GuideStep[];
  faqs: GuideFaq[];
};

export type GuideGroup = {
  id: string;
  title: string;
  sections: GuideSection[];
};

const branch = { branchRequired: true } as const;

export const GUIDE_GROUPS: GuideGroup[] = [
  {
    id: 'start-group',
    title: 'البدء السريع والحساب',
    sections: [
      {
        id: 'start',
        title: 'الشريط العلوي والحساب',
        summary:
          'نقطة الانطلاق لكل موظف: البحث الشامل، اختيار الفرع، الإشعارات، وقائمة الحساب. هذا القسم متاح دائماً حتى قبل منح صلاحيات تشغيلية أو اختيار فرع.',
        icon: 'user',
        route: null,
        access: {},
        steps: [
          {
            id: 'start-search',
            title: 'البحث الشامل',
            body: 'حقل البحث في الشريط العلوي يبحث في الأصناف والطلبات وطلبات العلاج المصرّح بها لحسابك فقط، داخل الفرع النشط.',
          },
          {
            id: 'start-branch',
            title: 'تبديل الفرع النشط',
            body: 'من قائمة الحساب اختر «تبديل الفرع النشط»، حدّد الفرع ثم اضغط «تفعيل الفرع». التبديل يعيد تحميل الصفحة؛ احفظ عملك أولاً.',
          },
          {
            id: 'start-theme',
            title: 'الوضع الليلي والنهاري',
            body: 'من قائمة الحساب بدّل «الوضع الليلي» أو «الوضع النهاري». يُحفظ الاختيار على هذا الجهاز.',
          },
          {
            id: 'start-account',
            title: 'بيانات الحساب وكلمة المرور',
            body: '«بيانات حسابي» تعرض اسمك ودورك والفرع. «تغيير كلمة المرور» يطلب الحالية والجديدة وتأكيدها (12 حرفاً على الأقل) ثم يعيد تسجيل الدخول.',
          },
          {
            id: 'start-logout',
            title: 'تسجيل الخروج',
            body: 'من قائمة الحساب اختر «تسجيل الخروج» ثم أكّد. يظهر الأمر أيضاً أسفل قائمة الأقسام على الهاتف.',
          },
          {
            id: 'start-guide',
            title: 'فتح هذا الدليل',
            body: 'دليل الاستخدام من قائمة الحساب أو من أسفل القائمة الجانبية. «دليل هذه الشاشة» يفتح القسم المطابق للصفحة الحالية إن كان مسموحاً لك.',
          },
        ],
        faqs: [
          {
            id: 'start-faq-branch',
            question: 'لا تظهر الشاشات التشغيلية بعد تسجيل الدخول؟',
            answer:
              'اختر فرعاً من «تبديل الفرع النشط». إن بقي الدليل على قسم البدء السريع فقط فاطلب من مدير الصيدلية منحك الصلاحيات المناسبة.',
          },
          {
            id: 'start-faq-theme',
            question: 'اختفى الشريط أو صارت الألوان داكنة فجأة؟',
            answer: 'افتح قائمة الحساب وتأكد أن الوضع النهاري مفعّل إن كنت تفضّل المظهر الفاتح.',
          },
        ],
      },
    ],
  },
  {
    id: 'ops',
    title: 'التشغيل اليومي والصرف',
    sections: [
      {
        id: 'pos',
        title: 'نقطة البيع',
        summary:
          'شاشة المبيعات والكاشير لبيع الأصناف من الفرع: السلة، المسودة، الترحيل، الفاتورة والوردية. استخدمها عند البيع الحضوري من الصندوق.',
        icon: 'cart',
        route: '/app/pos',
        access: { requiresAny: ['sales.sale.read'], ...branch },
        steps: [
          {
            id: 'pos-tabs',
            title: 'التبويبات',
            body: 'العنوان «نقطة البيع». التبويبات: «بيع جديد» و«سجل المبيعات»، و«وردياتي» إن كانت صلاحية الورديات متاحة.',
          },
          {
            id: 'pos-sell',
            title: 'بيع جديد والبحث',
            body: 'من «بيع جديد» ابحث عن الصنف. F1 يركّز على حقل البحث، وF2 يحدّد نص البحث. اختر وحدة البيع لإضافتها إلى «سلة البيع».',
            access: { requiresAll: ['sales.sale.create', 'catalog.product.read'] },
          },
          {
            id: 'pos-stock',
            title: 'تنبيه انخفاض المخزون في السلة',
            body: 'إذا ظهر تنبيه انخفاض المخزون أو «نفد المخزون» عدّل الكمية. المتاح للبيع هو الدفعات الصالحة غير المحجوزة في مواقع البيع بهذا الفرع فقط.',
            access: { requiresAll: ['sales.sale.create', 'catalog.product.read'] },
          },
          {
            id: 'pos-save',
            title: 'حفظ المسودة (F4)',
            body: '«حفظ المسودة ومراجعتها» أو F4. الحفظ لا يخصم من المخزون؛ تُراجع الأسعار على الخادم قبل الترحيل.',
            access: { requiresAll: ['sales.sale.create', 'catalog.product.read'] },
          },
          {
            id: 'pos-post',
            title: 'ترحيل البيع',
            body: 'بعد المراجعة اضغط «ترحيل البيع وخصم المخزون» ثم «تأكيد الترحيل». لا يمكن إلغاء المسودة بعد الترحيل.',
            access: { requiresAll: ['sales.sale.post'] },
          },
          {
            id: 'pos-cancel',
            title: 'إلغاء المسودة',
            body: '«إلغاء المسودة» ثم أدخل سبب الإلغاء واضغط «تأكيد الإلغاء».',
            access: { requiresAll: ['sales.sale.create'] },
          },
          {
            id: 'pos-invoice',
            title: 'إصدار الفاتورة والتحصيل',
            body: 'من مستند البيع: «تسجيل التحصيل وإصدار الفاتورة» للنقد، أو «إصدار فاتورة آجلة» عند استحقاق الائتمان.',
            access: { requiresAny: ['finance.invoice.issue'] },
          },
          {
            id: 'pos-print',
            title: 'طباعة الفاتورة (F9)',
            body: 'على الفاتورة المفتوحة اضغط «طباعة الفاتورة» أو F9.',
          },
          {
            id: 'pos-journal',
            title: 'سجل المبيعات',
            body: 'تبويب «سجل المبيعات» للبحث برقم البيع أو الفاتورة وتصفية «حالة البيع».',
          },
          {
            id: 'pos-shift',
            title: 'الوردية النقدية',
            body: 'تبويب «وردياتي» لفتح الوردية وإغلاقها. النقد يتطلب وسيلة نقدية ووردية مفتوحة باسمك بعملة البيع.',
            access: { requiresAny: ['cash.shift.read'] },
          },
        ],
        faqs: [
          {
            id: 'pos-faq-stock',
            question: 'ظهر «لا يتوفر مخزون صالح يكفي لترحيل البيع»؟',
            answer: 'عدّل الكميات في السلة أو أزل الصنف غير المتاح ثم أعد «حفظ المسودة ومراجعتها».',
            access: { requiresAll: ['sales.sale.create', 'catalog.product.read'] },
          },
          {
            id: 'pos-faq-cart',
            question: 'ظهرت سلة محفوظة من تبويب سابق؟',
            answer: 'راجع سجل المبيعات أولاً حتى لا تكرّر عملية غير مؤكدة، ثم «راجعت السجل، بدء سلة جديدة» إن لزم.',
            access: { requiresAll: ['sales.sale.create'] },
          },
        ],
      },
      {
        id: 'orders',
        title: 'الطلبات والعمليات',
        summary: 'مراجعة طلبات الفرع وتجهيزها ورفضها وإرسالها للتوصيل أو تحويلها إلى بيع.',
        icon: 'orders',
        route: '/app/orders',
        access: { requiresAny: ['orders.read'], ...branch },
        steps: [
          {
            id: 'orders-filter',
            title: 'التصفية والبحث',
            body: 'بطاقات الحالات وشريط البحث يضيّقان القائمة. غيّر الحالة أو ابحث برقم الطلب، واستخدم ترقيم الصفحات أسفل الجدول.',
          },
          {
            id: 'orders-review',
            title: 'قبول الطلب',
            body: 'افتح الطلب ثم «قبول وحجز المخزون». إن لزم اعتماد وصفة يظهر تنبيه بذلك قبل القبول.',
            access: { requiresAny: ['orders.review'] },
          },
          {
            id: 'orders-reject',
            title: 'رفض الطلب',
            body: '«رفض الطلب» قرار حساس؛ أكّد السبب قبل التنفيذ.',
            access: { requiresAny: ['orders.approve', 'orders.review'] },
          },
          {
            id: 'orders-prepare',
            title: 'التجهيز والجاهزية',
            body: '«بدء التجهيز» ثم «تأكيد الجاهزية» عندما تصبح البنود جاهزة للاستلام أو التوصيل.',
            access: { requiresAny: ['orders.review'] },
          },
          {
            id: 'orders-dispatch',
            title: 'إطلاق التوصيل',
            body: '«إسناد المندوب» ثم «إطلاق التوصيل» للطلبات بطريقة التوصيل.',
            access: { requiresAny: ['fulfillment.dispatch'] },
          },
          {
            id: 'orders-sale',
            title: 'تحويل إلى بيع',
            body: '«تحويل إلى بيع» ينشئ عملية في نقطة البيع لصرف المخزون وإصدار التحصيل.',
            access: { requiresAny: ['sales.sale.create'] },
          },
        ],
        faqs: [
          {
            id: 'orders-faq-empty',
            question: 'لا أرى أزرار القبول أو التجهيز؟',
            answer: 'أزرار التنفيذ تظهر وفق صلاحيات المراجعة والاعتماد والإرسال، ووفق حالة الطلب الحالية فقط.',
          },
        ],
      },
      {
        id: 'review',
        title: 'المراجعات',
        summary:
          'مراجعات الفرع للوصفات وطلبات العلاج: قائمة الانتظار، التسعير، المحادثة مع المريض، والمراحل الخمس حتى التجهيز.',
        icon: 'prescription',
        route: '/app/review',
        access: { requiresAny: ['prescriptions.read', 'treatment_requests.read'], ...branch },
        steps: [
          {
            id: 'review-open',
            title: 'فتح المراجعات',
            body: 'العنوان «مراجعات الفرع». انتقل بين الوصفات وطلبات العلاج من شريط التنقل أعلى الصفحة.',
          },
          {
            id: 'review-filter',
            title: 'تصفية طابور العلاج',
            body: 'البطاقات: «طلبات جديدة»، «رسائل غير مقروءة»، «بانتظار موافقة المريض»، «يحتاج توضيحاً». «عرض الكل / إعادة تعيين المرشحات» يعيد القائمة كاملة.',
            access: { requiresAny: ['treatment_requests.read'] },
          },
          {
            id: 'review-stages',
            title: 'المراحل الخمس للطلب',
            body: 'استلام الطلب، المراجعة والتسعير، التواصل والتوضيح (اختياري)، موافقة المريض، ثم التجهيز والإغلاق.',
            access: { requiresAny: ['treatment_requests.read'] },
          },
          {
            id: 'review-price',
            title: 'التسعير والمحادثة',
            body: 'أثناء المراجعة والتسعير تُعرض التوفر والبدائل. المحادثة مع المريض في مرحلة التواصل والتوضيح.',
            access: { requiresAny: ['treatment_requests.review'] },
          },
          {
            id: 'review-remind',
            title: 'إرسال تذكير للمريض',
            body: 'عندما تكون الحالة «بانتظار اعتماد التسعيرة» يظهر «إرسال تذكير للمريض».',
            access: { requiresAny: ['treatment_requests.review'] },
          },
          {
            id: 'review-rx',
            title: 'مراجعة الوصفات',
            body: 'تبويب الوصفات لعرض الوصفات المصرّح بها ومراجعة الأصناف المقيّدة قبل قبول الطلب المرتبط.',
            access: { requiresAny: ['prescriptions.read'] },
          },
        ],
        faqs: [
          {
            id: 'review-faq-limit',
            question: 'لماذا لا تظهر كل الطلبات دفعة واحدة؟',
            answer: 'القائمة تعرض حتى 100 نتيجة لكل استعلام. أعداد البطاقات للفرع كاملًا، بينما أعداد شرائح التصفية تخص النتائج المحمّلة.',
            access: { requiresAny: ['treatment_requests.read'] },
          },
        ],
      },
      {
        id: 'courier',
        title: 'مهام التوصيل',
        summary: 'متابعة المهام المسندة إليك: في الطريق، بانتظار الإطلاق، وتأكيد التسليم أو تعذّره.',
        icon: 'courier',
        route: '/app/courier',
        access: { requiresAny: ['fulfillment.deliver.assigned'], ...branch },
        steps: [
          {
            id: 'courier-cards',
            title: 'نطاق المهام',
            body: 'البطاقات: «مهامي»، «في الطريق»، «بانتظار الإطلاق». إن كانت لديك صلاحية عرض الطلبات يمكنك توسيع النطاق إلى طابور الفرع.',
          },
          {
            id: 'courier-deliver',
            title: 'تأكيد التسليم',
            body: 'افتح المهمة ثم «تأكيد التسليم» بعد استلام العميل، أو «تأكيد استلام العميل» حسب طريقة التنفيذ.',
          },
          {
            id: 'courier-fail',
            title: 'تعذّر التسليم',
            body: '«تعذّر التسليم» قرار حسّاس؛ سجّل السبب. «إعادة للمراجعة» تعيد الطلب إلى العمليات عند الحاجة.',
          },
        ],
        faqs: [
          {
            id: 'courier-faq-scope',
            question: 'لا أرى مهام زملائي؟',
            answer: 'الشاشة تعرض المهام المسندة إليك ما لم تُمنح صلاحية عرض طلبات الفرع كاملة.',
          },
        ],
      },
    ],
  },
  {
    id: 'supply',
    title: 'سلسلة الإمداد والمخزون',
    sections: [
      {
        id: 'inventory',
        title: 'المخزون والدفعات',
        summary: 'متابعة أرصدة الفرع والدفعات والتنبيهات والحركات، مع تسوية الرصيد عند امتلاك صلاحية الترحيل.',
        icon: 'inventory',
        route: '/app/inventory',
        access: { requiresAny: ['inventory.read'], ...branch },
        steps: [
          {
            id: 'inv-tabs',
            title: 'التبويبات',
            body: '«الأرصدة»، «الدفعات»، «التنبيهات»، «الحركات». التنبيهات تميّز المخزون المنخفض والقريب من الانتهاء ونفاد المخزون.',
          },
          {
            id: 'inv-expiry',
            title: 'رادار الصلاحية',
            body: 'تجميع الدفعات خلال 30 و60 و90 يوماً. افتح الصنف من الرادار لمراجعة الدفعة.',
          },
          {
            id: 'inv-adjust',
            title: 'ترحيل تسوية مخزون',
            body: 'من الحركات أو بطاقة الصنف رحّل تسوية الكمية. التسوية تؤثّر مباشرة في الرصيد بعد التأكيد.',
            access: { requiresAny: ['inventory.adjust'] },
          },
        ],
        faqs: [
          {
            id: 'inv-faq-alert',
            question: 'ماذا يعني تنبيه قريب الانتهاء؟',
            answer: 'دفعة نشطة متاح منها رصيد وتنتهي خلال المهلة المعروضة. راجع الدفعة قبل البيع أو التسوية.',
          },
        ],
      },
      {
        id: 'catalog',
        title: 'دليل الأصناف',
        summary: 'الأصناف والتصنيفات والوحدات والأسعار المشتركة بين الفروع.',
        icon: 'catalog',
        route: '/app/catalog',
        access: { requiresAny: ['catalog.product.read'], ...branch },
        steps: [
          {
            id: 'cat-browse',
            title: 'العرض والبحث',
            body: 'ابحث بالاسم أو الرمز أو الباركود. افتح الصنف لعرض الوحدات والحالة.',
          },
          {
            id: 'cat-manage',
            title: 'إدارة بيانات الأصناف',
            body: 'أضف صنفاً أو عدّل بياناته ووحداته من محرّر الدليل.',
            access: { requiresAny: ['catalog.product.manage'] },
          },
          {
            id: 'cat-price',
            title: 'تعديل السعر الساري',
            body: 'تغيير أسعار الأصناف السارية يحتاج صلاحية تعديل السعر، ويظهر في الكاشير بعد الحفظ.',
            access: { requiresAny: ['catalog.price.change'] },
          },
        ],
        faqs: [
          {
            id: 'cat-faq-missing',
            question: 'الصنف موجود في الدليل ولا يظهر في الكاشير؟',
            answer: 'تحقق من السعر الساري ووحدة البيع وتوفّر رصيد صالح في مواقع البيع لهذا الفرع.',
          },
        ],
      },
      {
        id: 'purchasing',
        title: 'المشتريات',
        summary: 'فواتير الموردين والدفعات والمردودات المرتبطة بالاستلام.',
        icon: 'purchasing',
        route: '/app/purchasing',
        access: {
          requiresAny: ['purchasing.invoice.read', 'purchasing.payment.read', 'purchasing.return.read'],
          ...branch,
        },
        steps: [
          {
            id: 'pur-tabs',
            title: 'الأقسام الظاهرة',
            body: 'تظهر تبويبات الفواتير والدفعات والمردودات وفق صلاحية القراءة لكل نوع.',
          },
          {
            id: 'pur-invoice',
            title: 'ترحيل فاتورة المورد',
            body: 'افتح الفاتورة مقابل سند الاستلام ثم رحّلها بعد المراجعة. بنود الفاتورة موروثة من الاستلام للعرض فقط.',
            access: { requiresAny: ['purchasing.invoice.post'] },
          },
          {
            id: 'pur-pay',
            title: 'ترحيل دفعة مورد',
            body: 'من تبويب الدفعات رحّل سداد رصيد المورد بعد التحقق من المبلغ والعملة.',
            access: { requiresAny: ['purchasing.payment.post'] },
          },
          {
            id: 'pur-return',
            title: 'ترحيل مردود المورد',
            body: 'المرتجع يخرج المخزون فور الترحيل ويُسجَّل في سجل المورد.',
            access: { requiresAny: ['purchasing.return.post'] },
          },
        ],
        faqs: [
          {
            id: 'pur-faq-receipt',
            question: 'كيف أصل إلى سند الاستلام من المشتريات؟',
            answer: 'استخدم رابط «استلام البضائع» عندما تكون صلاحية الاستلام ممنوحة لحسابك.',
          },
        ],
      },
      {
        id: 'receiving',
        title: 'استلام البضائع',
        summary: 'مسودات الاستلام وترحيل السندات إلى المخزون بعد مراجعة أثر الترحيل.',
        icon: 'receiving',
        route: '/app/receiving',
        // Same gate as the receiving staff page: post + catalog read. There is
        // no inventory.receipt.read; inventory readers still get the inventory section.
        access: { requiresAll: ['inventory.receipt.post', 'catalog.product.read'], ...branch },
        steps: [
          {
            id: 'rcv-drafts',
            title: 'المسودات المعلقة',
            body: 'قسم «مسودات الاستلام المعلقة» يعرض ما لم يُرحَّل بعد. لا يتغيّر المخزون قبل الترحيل. راجع «عمر المسودة» ثم أكملها أو أغلقها.',
          },
          {
            id: 'rcv-new',
            title: 'سند استلام جديد',
            body: '«سند استلام جديد» ينشئ مسودة فقط. أضف البنود ثم راجع المستند قبل الترحيل.',
          },
          {
            id: 'rcv-impact',
            title: 'ملخص أثر الترحيل',
            body: 'قبل التأكيد يظهر «ملخص أثر الترحيل». اقرأه ثم «ترحيل السند». بعد الترحيل تُحدَّث أرصدة المخزون.',
          },
        ],
        faqs: [
          {
            id: 'rcv-faq-age',
            question: 'لماذا يُعرض عمر المسودة؟',
            answer: 'المسودة القديمة قد لا تطابق الأسعار أو الدفعات الحالية. راجع البنود قبل «ترحيل السند».',
          },
        ],
      },
      {
        id: 'suppliers',
        title: 'دليل الموردين',
        summary: 'عرض موردي الفرع وحالاتهم، مع إنشاء المورد أو تعطيله عند امتلاك صلاحية الإدارة.',
        icon: 'building',
        route: '/app/suppliers',
        access: { requiresAny: ['purchasing.supplier.read'], ...branch },
        steps: [
          {
            id: 'sup-list',
            title: 'التصفية',
            body: 'بطاقات «كل الموردين» و«نشط» و«معطّل» مع البحث في الدليل.',
          },
          {
            id: 'sup-manage',
            title: 'إدارة المورد',
            body: 'أنشئ مورداً أو عدّل بياناته. «تعطيل المورد» يمنعه من المستندات الجديدة دون حذف السجل.',
            access: { requiresAny: ['purchasing.supplier.manage'] },
          },
        ],
        faqs: [
          {
            id: 'sup-faq-inactive',
            question: 'لا يظهر المورد عند إنشاء فاتورة؟',
            answer: 'تحقق أنه «نشط» في دليل الموردين لهذا الفرع.',
            access: { requiresAny: ['purchasing.supplier.manage'] },
          },
        ],
      },
    ],
  },
  {
    id: 'crm',
    title: 'العملاء والجهات والتسويق',
    sections: [
      {
        id: 'customers',
        title: 'حسابات العملاء',
        summary: 'ربط حسابات العملاء وإصدار رموز التفعيل ومتابعة دورة الحالة: بانتظار التفعيل، نشط، موقوف.',
        icon: 'customers',
        route: '/app/customers',
        access: { requiresAny: ['customers.account.link'], ...branch },
        steps: [
          {
            id: 'cus-filter',
            title: 'تصفية الحالات',
            body: 'البطاقات: «كل العملاء»، «نشط»، «بانتظار التفعيل»، «موقوف». استخدم «موقوف» لمراجعة الحسابات المعلّقة.',
          },
          {
            id: 'cus-activate',
            title: 'إصدار رابط التفعيل لمرة واحدة',
            body: 'من بطاقة العميل «تفعيل الحساب» أو «إصدار رابط التفعيل». سلّم الرابط بعد التحقق الحضوري من الهوية؛ لن يظهر بعد إغلاق النافذة ويُبطل السابق.',
          },
          {
            id: 'cus-suspend',
            title: 'تعليق الحساب',
            body: '«تعليق الحساب» يوقف دخوله مع الإبقاء على السجل.',
            access: { requiresAny: ['users.account.manage'] },
          },
          {
            id: 'cus-resume',
            title: 'إعادة تفعيل حساب معلّق',
            body: 'للحالة موقوف يظهر «إعادة التفعيل» ثم «تأكيد التفعيل». هذا غير إصدار رابط التفعيل لحساب لم يُكمل التسجيل.',
            access: { requiresAny: ['users.account.manage'] },
          },
        ],
        faqs: [
          {
            id: 'cus-faq-pending',
            question: 'ما الفرق بين بانتظار التفعيل وموقوف؟',
            answer:
              'بانتظار التفعيل لم يُكمل العميل الدخول بعد ويحتاج رابط تفعيل لمرة واحدة. الموقوف كان نشطاً وعُلّق؛ يُعاد بالتأكيد المباشر لا برابط جديد.',
          },
        ],
      },
      {
        id: 'support',
        title: 'الدعم الفني',
        summary: 'صندوق دعم الفرع: التذاكر المفتوحة والمحادثة والرد وتغيير الحالة.',
        icon: 'support',
        route: '/app/support',
        access: { requiresAny: ['support.manage', 'prescriptions.read'], ...branch },
        steps: [
          {
            id: 'supt-list',
            title: 'قائمة التذاكر',
            body: 'العنوان «صندوق الدعم». القائمة تتحدث تلقائياً. اختر تذكرة لعرض المحادثة؛ لا تظهر الرسائل قبل الاختيار.',
          },
          {
            id: 'supt-reply',
            title: 'إرسال الرد',
            body: 'اكتب في «ردّك» ثم «إرسال الرد».',
            access: { requiresAny: ['support.reply', 'support.manage'] },
          },
          {
            id: 'supt-manage',
            title: 'إدارة الحالة',
            body: 'غيّر «حالة التذكرة» من أدوات الإدارة بعد معالجة الطلب.',
            access: { requiresAny: ['support.manage'] },
          },
        ],
        faqs: [
          {
            id: 'supt-faq-refresh',
            question: 'وصلت رسالة أثناء كتابة الرد؟',
            answer: 'إن ظهر تنبيه تحديث اختر «راجعت التحديث، متابعة كتابة الرد» حتى لا تُفقد المسودة.',
            access: { requiresAny: ['support.reply', 'support.manage'] },
          },
        ],
      },
      {
        id: 'categories',
        title: 'الفئات والجهات',
        summary: 'إدارة فئات الحسابات والجهات وحقول التسجيل من المنشئ المرئي، مع وضع JSON المتقدم عند الحاجة.',
        icon: 'branches',
        route: '/app/categories',
        access: { requiresAny: ['categories.manage'] },
        steps: [
          {
            id: 'catg-builder',
            title: 'منشئ الحقول المرئي',
            body: 'قسم «حقول التسجيل» هو المنشئ المرئي. أضف حقلاً وحرّكه بالأسهم. هذه الحقول تظهر لمن يسجّل ضمن الفئة.',
          },
          {
            id: 'catg-json',
            title: 'الوضع المتقدم JSON',
            body: '«وضع متقدم (JSON)» محرّر لنفس الحقول لا بديلاً وحيداً. عند فتحه تظهر «الصياغة صحيحة ومتزامنة مع المنشئ المرئي» أو تنبيه لتصحيح الصياغة قبل الحفظ.',
          },
        ],
        faqs: [
          {
            id: 'catg-faq-json',
            question: 'هل يجب تحرير JSON لحفظ الفئة؟',
            answer: 'لا. المنشئ المرئي هو المصدر الأساسي. JSON للضبط المتقدم ويُرفض الحفظ إذا كانت صياغته غير صحيحة وهو ظاهر.',
          },
        ],
      },
      {
        id: 'entities',
        title: 'طلبات الجهات',
        summary: 'اعتماد الجهات أو تعليقها وإدارة حالة حساباتها بعد التسجيل.',
        icon: 'customers',
        route: '/app/entities',
        access: { requiresAny: ['entities.manage'] },
        steps: [
          {
            id: 'ent-review',
            title: 'مراجعة الطلب',
            body: 'افتح طلب الجهة وراجع البيانات والحقول المطلوبة ثم اعتمد أو علّق الحساب.',
          },
        ],
        faqs: [
          {
            id: 'ent-faq-pending',
            question: 'جهة لا تستطيع الدخول؟',
            answer: 'تحقق أن الطلب معتمد وأن الحساب غير معلّق من هذه الشاشة.',
          },
        ],
      },
      {
        id: 'publishing',
        title: 'العروض والنشر',
        summary: 'اعتماد عروض الجهات أو رفضها أو إيقافها وتنظيم ظهورها على المتجر.',
        icon: 'reports',
        route: '/app/publishing',
        access: { requiresAny: ['offers.publish'] },
        steps: [
          {
            id: 'pub-review',
            title: 'اعتماد العرض',
            body: 'راجع العرض ثم اعتمده أو ارفضه أو أوقفه وميّز ظهوره حسب سياسة الفرع.',
          },
        ],
        faqs: [
          {
            id: 'pub-faq-store',
            question: 'العرض معتمد ولا يظهر في المتجر؟',
            answer: 'تحقق من تواريخ السريان وتمييز الظهور وأن واجهة المتجر منشورة للفرع.',
          },
        ],
      },
    ],
  },
  {
    id: 'gov',
    title: 'المالية والحوكمة والإعدادات',
    sections: [
      {
        id: 'accounting',
        title: 'المحاسبة',
        summary: 'دليل الحسابات والقيود وميزان المراجعة والأستاذ والفترات، مع تنبيه الأرصدة الشاذة عند المطابقة.',
        icon: 'bank',
        route: '/app/accounting',
        access: {
          requiresAny: [
            'accounting.account.read',
            'accounting.journal.read',
            'accounting.reconcile',
            'accounting.period.read',
          ],
          ...branch,
        },
        steps: [
          {
            id: 'acc-tabs',
            title: 'التبويبات حسب الصلاحية',
            body: 'تظهر «ميزان المراجعة» و«دليل الحسابات» و«القيود اليومية» و«الأستاذ العام» و«المطابقة والذمم» و«الفترات المحاسبية» وفق صلاحياتك فقط.',
          },
          {
            id: 'acc-trial',
            title: 'ميزان المراجعة والانتقال التفصيلي',
            body: 'من «ميزان المراجعة» انقر الحساب لفتح «كشف حركة الحساب» في دفتر الأستاذ. «عودة إلى ميزان المراجعة» يعيدك للقائمة.',
            access: { requiresAll: ['accounting.reconcile', 'accounting.journal.read', 'accounting.account.read'] },
          },
          {
            id: 'acc-alert',
            title: 'تنبيهات الأرصدة الشاذة',
            body: 'إن وُجد حساب برصيد عكس طبيعته تظهر «تنبيهات الأرصدة الشاذة». راجع القيود قبل الإقفال؛ الرصيد الدائن في حساب مدين بطبيعته قد يشير إلى دفعة غير ممولة أو قيداً افتتاحياً ناقصاً.',
            access: { requiresAny: ['accounting.reconcile'] },
          },
          {
            id: 'acc-post',
            title: 'ترحيل القيد',
            body: 'من القيود: «ترحيل القيد». بعد الترحيل يصبح نهائياً ولا يُصحَّح إلا بقيد عكسي. يجب تساوي المدين والدائن قبل الترحيل.',
            access: { requiresAny: ['accounting.journal.post'] },
          },
          {
            id: 'acc-reverse',
            title: 'عكس قيد مرحّل',
            body: 'عكس القيد يسجّل أثره المحاسبي ولا يحذف الأصل.',
            access: { requiresAny: ['accounting.journal.reverse'] },
          },
          {
            id: 'acc-period',
            title: 'إغلاق الفترة أو إعادة فتحها',
            body: 'الإقفال يمنع الترحيل داخل الفترة. إعادة الفتح تعيدها للترحيل بعد سبب موثّق.',
            access: { requiresAny: ['accounting.period.close', 'accounting.period.reopen', 'accounting.period.manage'] },
          },
          {
            id: 'acc-export',
            title: 'تصدير وطباعة',
            body: 'من الشريط «CSV» و«طباعة» للورقة الظاهرة بعد اكتمال التحميل.',
          },
        ],
        faqs: [
          {
            id: 'acc-faq-balance',
            question: 'لا يمكن الترحيل؟',
            answer: 'لا يُرحَّل القيد قبل تساوي المدين والدائن، ووجود فترة مفتوحة تغطي التاريخ.',
            access: { requiresAny: ['accounting.journal.post'] },
          },
        ],
      },
      {
        id: 'reports',
        title: 'التقارير والتحليلات',
        summary: 'تقارير للقراءة فقط: مؤشرات ورسوم بيانية وتصدير CSV/PDF دون تعديل في المحاسبة.',
        icon: 'reports',
        route: '/app/reports',
        access: { requiresAny: ['reports.read'], ...branch },
        steps: [
          {
            id: 'rep-kpis',
            title: 'بطاقات المؤشرات والرسوم',
            body: 'اقرأ شريط المؤشرات والرسوم (اتجاه المبيعات، التوزيع، الأكثر حركة) ثم انتقل بين تبويبات المبيعات والحركة والمخزون والمشتريات وملخص الأداء المالي.',
          },
          {
            id: 'rep-filter',
            title: 'تصفية التقرير',
            body: 'شريط المرشحات يضيّق الفترة والموظف والمورد والتصنيف وطريقة الدفع وحالة الطلب. الأقسام المخفيّة تُستثنى من العرض والطباعة وتصدير CSV.',
          },
          {
            id: 'rep-export',
            title: 'التصدير والطباعة',
            body: '«تصدير Excel / CSV» و«تصدير PDF». المعاينة للقراءة فقط؛ استخدم التصدير أو الطباعة للإخراج.',
          },
        ],
        faqs: [
          {
            id: 'rep-faq-currency',
            question: 'ظهر تنبيه عملات مختلفة؟',
            answer: 'لا تُجمع مبالغ بعملات مختلفة في رقم واحد. ضيّق المرشحات أو راجع التقرير لكل عملة.',
          },
        ],
      },
      {
        id: 'staff',
        title: 'الموظفون والصلاحيات',
        summary: 'حسابات الموظفين والأدوار ومصفوفة الصلاحيات داخل الفرع.',
        icon: 'staff',
        route: '/app/staff',
        access: { requiresAny: ['users.read', 'users.manage'], ...branch },
        steps: [
          {
            id: 'staff-list',
            title: 'قائمة الموظفين',
            body: 'العنوان «الموظفون والصلاحيات». اضغط الدور لعرض صلاحياته، أو «الصلاحيات» / «الأدوار» بجانب الموظف.',
          },
          {
            id: 'staff-matrix',
            title: 'مصفوفة الصلاحيات',
            body: '«ضبط الصلاحيات» يفتح المصفوفة. ابحث بالعربية، راجع المجموعات، ثم «حفظ الصلاحيات». التغيير على القالب قد يسري على جميع الفروع.',
            access: { requiresAny: ['roles.manage'] },
          },
          {
            id: 'staff-assign',
            title: 'إسناد الأدوار',
            body: 'أسند الأدوار أو اسحبها داخل الفرع دون تعديل القالب العام.',
            access: { requiresAny: ['roles.assign'] },
          },
          {
            id: 'staff-audit',
            title: 'الانتقال إلى سجل الرقابة',
            body: 'رابط «سجل الرقابة» يفتح العمليات الحساسة بعد حفظ الصلاحيات.',
            access: { requiresAny: ['audit.read'] },
          },
        ],
        faqs: [
          {
            id: 'staff-faq-owner',
            question: 'لا أستطيع تعديل صلاحيات المالك؟',
            answer: 'صلاحيات المالك محمية. الأدوار الأخرى تُحفظ بعد شاشة مراجعة التغييرات.',
            access: { requiresAny: ['roles.manage'] },
          },
        ],
      },
      {
        id: 'branches',
        title: 'إدارة الفروع',
        summary: 'إضافة الفروع وتعديل بياناتها وتفعيلها وتعيين الافتراضي.',
        icon: 'branches',
        route: '/app/branches',
        access: { requiresAny: ['branches.manage'] },
        steps: [
          {
            id: 'br-edit',
            title: 'حفظ بيانات الفرع',
            body: 'عدّل الاسم والرمز والحالة ثم احفظ. التغييرات تُسجَّل في سجل الرقابة عند توفره.',
          },
        ],
        faqs: [
          {
            id: 'br-faq-switch',
            question: 'عدّلت فرعاً ولا أرى بياناته في الشاشات؟',
            answer: 'فعّله من «تبديل الفرع النشط» في قائمة الحساب بعد الحفظ.',
          },
        ],
      },
      {
        id: 'audit',
        title: 'سجل الرقابة',
        summary: 'سجل الرقابة هو سجل التدقيق للعمليات الحساسة في الفرع: الممثل والوقت والتفاصيل مع التصفية والتحديث.',
        icon: 'audit',
        route: '/app/audit',
        access: { requiresAny: ['audit.read'], ...branch },
        steps: [
          {
            id: 'aud-filter',
            title: 'تصفية السجل',
            body: 'العنوان «سجل الرقابة». صفِّ بنوع السجل والكيان ثم «تحديث السجل».',
          },
        ],
        faqs: [
          {
            id: 'aud-faq-empty',
            question: 'لا تظهر العملية التي نُفّذت للتو؟',
            answer: 'اضغط «تحديث السجل» وتحقق من المرشحات. بعض الأحداث تُسجَّل بعد اكتمال الطلب على الخادم.',
          },
        ],
      },
      {
        id: 'settings',
        title: 'إعدادات النظام',
        summary: 'بيانات الصيدلية والمتجر والمخزون والتشغيل على مستوى الفرع والنظام.',
        icon: 'settings',
        route: '/app/settings',
        access: { requiresAny: ['settings.manage'], ...branch },
        steps: [
          {
            id: 'set-save',
            title: 'حفظ الإعدادات',
            body: 'العنوان «إعدادات النظام». عدّل القيم ثم احفظ. تُسجَّل التغييرات في سجل الرقابة.',
          },
        ],
        faqs: [
          {
            id: 'set-faq-store',
            question: 'تغيير إعداد المتجر لا يظهر فوراً للعملاء؟',
            answer: 'قد يحتاج المتجر إلى إعادة تحميل بعد الحفظ. تحقق أنك تعدّل الفرع النشط نفسه.',
          },
        ],
      },
    ],
  },
];
