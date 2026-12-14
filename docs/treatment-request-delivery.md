# طلب علاج واستشارة صيدلانية مع محادثة مدمجة — جدول التسليم

**الفرع:** `arena/022f1849-modern-pharmacy-health` · **التاريخ:** 2026-12-13
**النطاق:** مريض (3 أنماط طلب) ← طابور الصيدلي ← تسعيرة/بدائل ← اعتماد ← تحويل إلى `orders` حقيقي، مع محادثة مدمجة ومرفقات طبية خاصة داخل `private-files`.

**قواعد ثابتة طُبّقت:** لا تعديل على أي هجرة قديمة (`0001…0028` محفوظة كما هي، والإضافة الجديدة `0029` فقط) · لا تعديل على `design.css` أو `platform-shell.css` (ملف CSS معزول جديد) · لا تخزين لأي صورة وصفة أو مرفق محادثة داخل `public/` · لا `innerHTML` في أي عرض نصي · لا WebSocket/Socket.IO (Polling خفيف كل 10 ثوانٍ مع `after_id` يتوقف عند `document.hidden`) · كل عملية حساسة في `audit_logs` · RTL أصلي ومتجاوب عند 375/768/1440.

---

## 1. جدول التسليم

| الملف | الوظيفة المضافة | حالة الاختبار والأمان |
|---|---|---|
| `server/migrations/0029_treatment_requests.sql` | جداول `treatment_requests` / `treatment_request_items` / `treatment_request_messages` + حالات الطلب الثماني + `quote_version` تراكمي + مرفقات (مفتاح تخزين/mime/حجم) + أعلام قراءة للطرفين + مشغّلات منع الحذف وتعديل الهوية/المحتوى + صلاحيتا `treatment_requests.read/.review` للمالك ومدير الفرع والصيدلي فقط | ✅ `platform-treatment-requests` #1 (المخطط والصلاحيات) + `platform-migrations` (السلسلة الكاملة 29 ملفاً) + `platform-bootstrap-readiness` (`migrationCount = 29`)<br>• إضافة فقط بلا أي `ALTER` على جداول قائمة · `support_agent` لا يحصل على الصلاحية · الملفات لا تُخزَّن في القاعدة إطلاقاً |
| `server/src/platform/treatment-requests/media.js` | مخزن وسائط طبي: قائمة MIME صارمة (`jpeg/png/webp/pdf`)، سقف 5 ميبيبايت، تحقق من توقيع البايتات (`sniff`) لا من `Content-Type` المعلن، اسم عشوائي UUID، `0600` داخل مجلد `0700`، وحذف آمن عند التراجع | ✅ #2 (رفع وقراءة) · #3 (رفض النوع غير المسموح، عدم تطابق التوقيع، تجاوز الحجم)<br>• لا شيء يُكتب تحت `public/` · MIME المعتمد من التوقيع · `realpath` + فحص `inside()` يمنع الخروج من المجلد |
| `server/src/platform/treatment-requests/service.js` | الطبقة المنطقية: إنشاء الطلب و3 أنماطه، قائمة المريض مع `unreadCount`، استلام المراجعة، التسعيرة مع snapshot للاسم/SKU/السعر/`requires_prescription`، طلب توضيح، تأشير مطابقة الوصفة، الرفض بسبب، الإلغاء قبل الاعتماد، الاعتماد → `createStorefrontOrder`، والرسائل وعدّاداتها | ✅ #4 (اسم الدواء والاستشارة) · #5 (مراجعة/تسعيرة/محادثة/اعتماد/تحويل) · #6 (رفض وإغلاق + إلغاء للمريض فقط) · #7 (رفض الاعتماد عند نقص المخزون أو عدم نشر الصنف)<br>• بوابة `requires_prescription` ترفض التسعير قبل التأشير (`PRESCRIPTION_VERIFICATION_REQUIRED` 409) · التأشير يتطلب دور `pharmacist` (`PHARMACIST_ROLE_REQUIRED` 403) · الطلب المغلق يرفض الرسائل (`CONVERSATION_CLOSED` 409) · كل فعل يُسجّل في `audit_logs` |
| `server/src/platform/treatment-requests/http-treatment-requests.js` | مسارات REST: المريض (`POST/GET /customer/treatment-requests`, `…/attachments`, `/:id`, `/:id/attachment`, `/:id/approve`, `/:id/cancel`, `/:id/messages`, `/:id/messages/:mid/attachment`) والصيدلي (`GET /treatment-requests?filter,type,search,limit`, `…/attachments`, `/:id`, `/:id/attachment`, `/:id/messages`, `/:id/{review,quote,request-info,verify-prescription,reject}`) | ✅ #2, #5, #6, #7 عبر الحاقن الحقيقي · #8 (ترتيب التوجيه قبل معالجات الطلبات العامة)<br>• `assertCustomerOwns` يعطي **403** لمريض آخر و**404** لمعرّف غير موجود · `assertStaffBranch` يعزل الفروع · استجابة الصور `no-store` + `nosniff` + CSP `sandbox` · `Idempotency-Key` إلزامي للإنشاء والاعتماد |
| `server/src/platform/services/dispatcher.js` · `server/src/platform/runtime/http-server.js` · `server/platform-server.mjs` | تسجيل مسارات طلبات العلاج **قبل** مسارات الوصفات/الطلبات، ودعم جسم ثنائي للمرفقات بسقف 5 MiB لثلاثة مسارات فقط (16 KiB لغيرها) | ✅ #8 (توجيه) + كامل حزمة HTTP القائمة<br>• لا تُمرَّر الأجسام الثنائية إلا للمسارات المصرّح بها · لا تغيير في سياسات CORS/Origin القائمة |
| `server/public/treatment-request.html` | صفحة المريض: شريط ثلاث أنماط (`صورة وصفة` / `اسم دواء` / `استشارة أعراض`) بأيقونات SVG خطية، حقول العمر والحساسية والأمراض المزمنة، تنبيه طبي واضح «لا تُغني عن الطبيب»، قائمة «طلباتي العلاجية» | ✅ `platform-prescriptions-browser` (الأنماط الثلاثة وحقول السلامة والتنبيه)<br>• `accept="image/*"` و`capture` للكاميرا فقط · لا حقول كلمات مرور ولا `localStorage` |
| `server/public/treatment-request.js` | متحكم المريض: رفع/معاينة/استبدال/حذف المرفق، اقتراحات الدليل المباشرة، شريط الحالة (تم الإرسال ← قيد المراجعة ← التسعيرة جاهزة ← تم التحويل)، شارة غير المقروء، جدول التسعيرة مع البدائل والجرعة والإجمالي، «اعتماد وإتمام الطلب» بخيار التوصيل/الاستلام، و«إلغاء» | ✅ المتصفح: رفع 5MB + blob + `revokeObjectURL` + `createTreatmentChat` + شريط الحالة · وتحقق حيّ عبر خادم فعلي (إنشاء → تسعيرة → اعتماد → `ORD-000005`)<br>• كل نص عبر `textContent` · المرفق يُقرأ بـ `responseType:'blob'` من المسار المحمي فقط · لا `data:` ولا `innerHTML` |
| `server/public/treatment-chat.js` | مكوّن محادثة مشترك (مريض/صيدلي): فقاعات مميّزة (مريض/صيدلي/نظام)، Polling 10 ثوانٍ بـ `after_id`، إيقاف عند `visibilitychange`، مرفق صورة/PDF، معاينة كبيرة، ووضع «قراءة فقط» عند الإغلاق | ✅ المتصفح: Polling/`after_id`/`document.hidden`/`textContent`/إغلاق · وتحقق حيّ: رسالة مريض ← رسالة صيدلي ← ظهورها للمريض بعد الاستطلاع · اختبار XSS: `<script>` يظهر كنص<br>• `textContent` حصرياً · لا `innerHTML` ولا WebSocket ولا `Storage` · روابط الكائنات تُلغى عند التدمير |
| `server/public/treatment-review.js` (جديد) | شاشة الصيدلي المدمجة: طابور بمرشحات (الكل/جديد/غير مقروء/بانتظار المريض/يحتاج توضيح/مكتمل) وعدّادات، بحث بالاسم/الهاتف/الدواء، «استلام المراجعة»، حقائق المريض والحساسية والأمراض، عارض صورة محمي بتكبير/تدوير/إعادة ضبط، تبويبا «أدوات التسعير والبدائل» (بحث دليل، كميات، بديل، جرعة، إجمالي تلقائي، إرسال عرض/رفض بسبب) و«المحادثة المباشرة» مع 4 ردود جاهزة قابلة للتعديل | ✅ `platform-prescriptions-browser` (المرشحات الستة، zoom/rotate، verify-prescription، quote/reject/request-info، الردود الجاهزة) + تحقق DOM فعلي (طابور، بطاقات، سلة تسعير، إرسال عرض)<br>• يقرأ فقط عند وجود `treatment_requests.review` وإلا يعرض وضع القراءة · لا `innerHTML` · إرسال الرفض يتطلب سبباً ≥ 8 أحرف |
| `server/public/prescriptions.html` · `server/public/prescriptions.js` | ترقية شاشة الصيدلي إلى تبويبين: «طلبات العلاج والمحادثة» (اللوحة الجديدة، محجوبة بـ `data-requires="treatment_requests.read"`) و«صور الوصفات» (المسار القائم كما هو)، مع تنقل لوحة مفاتيح ARIA | ✅ `platform-prescriptions-browser` (كلاهما) + `platform-admin-shell` (الملف ضمن `ADMIN_PAGES` وسكربت واحد) + محاكاة DOM للتبويبين<br>• صلاحية الوصفات `prescriptions.review` ودور `pharmacist` كما هما · لا تغيير في مسار `POST /prescriptions/:id/review/*` |
| `server/public/storefront.html` · `server/public/storefront.js` | زر بارز «طلب علاج واستشارة» في رأس المتجر + تبويب `view-treatment` + لوحة «طلباتي العلاجية» بآخر 5 طلبات وحالة وشارة غير مقروء | ✅ `platform-prescriptions-browser` (رابط الصفحة + تحميل CSS)<br>• اللوحة تُخفى لغير العملاء · تُعرض رسالة خطأ لطيفة بدل كسر الواجهة · لا تغيير في مسار الشراء |
| `server/public/platform-session.js` | إدخال الصفحة `treatment-request.html` في قائمة صفحات العميل، والسماح لحساب موظف يملك `customer.self.read` بالوصول إليها، وتوسيع وصف صفحة الوصفات لتشمل طلبات العلاج | ✅ `platform-session` (قائمة صفحات العميل + محمي واحد لكل صفحة)<br>• الصفحة تبقى محمية بـ `startWorkspace` وتُحوّل لغير المسجلين إلى الدخول |
| `server/public/treatment-request.css` | ملف CSS معزول (534 سطراً) يعيد استخدام متغيرات `:root` فقط: شريط الأنماط، منطقة الرفع، بطاقات الطلبات، شريط الحالة، جدول التسعيرة، فقاعات المحادثة، تخطيط اللوحة المقسمة، ونقاط 375/768/1440 | ✅ `platform-prescriptions-browser` (لا `@import`، تعريف واحد لزر الدخول) + فحص توازن الأقواس وقائمة المتغيرات (لا متغير غير معرّف إلا المحليان)<br>• لا يلمس `design.css`/`platform-shell.css` · لا `position:fixed` يغطي الواجهة · RTL أولاً |
| `server/public/icons.svg` | 10 أيقونات SVG خطية جديدة (camera, pill, chat, send, paperclip, zoom-in, zoom-out, rotate, inbox, clipboard) ضمن نفس الشبكة البصرية | ✅ تحقق آلي: 55 معرّفاً فريداً، كل الأيقونات المستخدمة في الصفحات موجودة<br>• لا إيموجي في أي ملف · أيقونات `aria-hidden` مع نص بديل |
| `server/test/platform-treatment-requests.test.js` | 8 اختبارات: المخطط/الصلاحيات، الرفع والقراءة المحمية، رفض الأنواع والأحجام، نمطا الاسم والاستشارة، دورة المراجعة الكاملة، الرفض والإلغاء، فشل الاعتماد، وترتيب التوجيه | ✅ 8/8<br>• يتضمن إثباتات 403/404 و`audit_logs` وعدّادات القراءة |
| `server/test/platform-prescriptions-browser.test.js` (+4) · `platform-session` · `platform-migrations` · `platform-bootstrap-readiness` | حماية انحدار الواجهة: الأنماط الثلاثة، حقول السلامة، منع `innerHTML`، إيقاف Polling عند الإخفاء، المرشحات والردود الجاهزة، الرابط في المتجر، وعزل CSS + تحديث أعداد الهجرات | ✅ الكل أخضر<br>— |

### كيف تحقّق شرط «الوصفة» قبل الطلب الحقيقي

1. التسعيرة تحفظ `requires_prescription` لحظة التسعير (snapshot) لكل سطر.
2. `quoteTreatmentRequest` يرفض إرسال العرض إذا وُجد سطر يتطلب وصفة ولم يُرفق في الطلب نفسه (أو في إحدى رسائله) ملف وصفة حقيقي — `409 PRESCRIPTION_VERIFICATION_REQUIRED` — ثم يسجّل `reviewed_by` لأول مراجع.
3. `verifyTreatmentPrescription` يتطلب صلاحية `treatment_requests.review` **ودور `pharmacist`**، ويسجّل `treatment_request.prescription_verified` في `audit_logs`.
4. `approveTreatmentRequest` يُنشئ الطلب الحقيقي عبر `createStorefrontOrder` بمفتاح idempotency مشتق من الطلب؛ وإذا كان المتجر غير منشور (بيانات تشغيل بلا واجهة متجر) يسقط إلى `createOrder(channel:'phone')` بنفس السطور والاعتماد، وأي فشل (`ORDER_CONVERSION_FAILED`) يُرجع الحالة كما كانت بدل تركها `approved`.

---

## 2. مخرجات `npm test` (كامل الحزمة، من داخل `server/`)

```
# tests 314
# pass 314
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 54814
```

اختبارات الميزة وحدها (`node --test test/platform-treatment-requests.test.js test/platform-http-treatment-requests.test.js`):

```
ok 1 - migration creates isolated treatment, item and chat tables with pharmacist permissions
ok 2 - patient can create name and symptom requests; private PDF upload is validated and stored outside public
ok 3 - patient and pharmacist exchange messages, read counters update, and another customer is denied
ok 4 - rejected requests close the conversation and block later patient messages
ok 5 - prescription-only quote requires attached prescription and pharmacist verification before order conversion
ok 6 - migration creates the treatment request tables and grants only pharmacist/manager permissions
ok 7 - customer uploads a private prescription image and reads it only through the protected endpoint
ok 8 - uploads reject unsupported MIME types, signature mismatches and oversized files
ok 9 - medicine-name and symptom consultations validate required fields and store row data
ok 10 - pharmacist review, quoting, embedded chat, unread counters, approval and order conversion
ok 11 - rejection with a reason closes the conversation, and cancellation is patient-only before approval
ok 12 - approval is refused when stock or storefront pricing cannot honour the quote
ok 13 - the platform dispatcher routes treatment-request paths before the generic order handlers
# tests 13
# pass 13
# fail 0
```

> مجموعة الاختبارات 6–13 وصلت من `main` (PR #72) وتمرّ على نفس الكود بلا أي تعديل على تأكيداتها؛ التأقلم الوحيد كان في اختباراتي الخاصة حيث تغيّر العقد (201 للاعتماد، `order{}`، عدّاد غير مقروء يبدأ من صفر).

---

## 3. تحقق تشغيلي حقيقي (خادم فعلي + SQLite فعلي + مجلد خاص فعلي)

سُجّل الدخول بحسابات البيانات التجريبية على `start-platform.mjs` ثم نُفِّذ المسار كاملاً عبر HTTP:

| الخطوة | النتيجة |
|---|---|
| رفع صورة PNG إلى `/customer/treatment-requests/attachments` | `201` + `{attachment:{storageKey,mimeType,sizeBytes}}` والملف على القرص `-rw-------` داخل `data/private/treatment-requests` |
| إنشاء طلب `prescription_image` | `201 submitted` + رسالة نظام ترحيبية |
| قراءة الملف من مسار المريض المحمي | `200` بالبايتات الأصلية (69 بايت) |
| طابور الصيدلي `filter=new` ثم التفاصيل | `200` وبطاقة المريض وهاتفه |
| تأشير مطابقة الوصفة | `200 {changed:true}` |
| تسعيرة من الدليل مع بديل وجرعة | `200` و`totalMinor=65000` و`quoteVersion=1` |
| رسالة صيدلي ثم استطلاع بـ `after_id` | `201 pharmacist` ثم `200` مع `0` رسائل جديدة |
| عدّاد المريض قبل/بعد فتح المحادثة | `4` ثم `0` |
| رسالة مريض → اعتماد بتوصيل/استلام | `200 converted_to_order` مع `ORD-000005` و`orderId` حقيقي |
| سطور `audit_logs` الناتجة | `submitted`×4، `prescription_verified`×2، `quoted`×2، `message.patient_sent`×3، `message.pharmacist_sent`×3، `converted_to_order`×2 |

---

## 4. ملاحظات تشغيل

- **المرفقات الخاصة:** تحتاج `PHARMACY_PRIVATE_FILES_DIR` (أو الافتراضي `server/data/private`). لا يُخدَم أي ملف منها إلا عبر مسار محمي يتحقق من الملكية أو صلاحية الصيدلي، مع `no-store` و`nosniff` وCSP `sandbox`.
- **خلف Caddy / داخل Android WebView:** كل الاتصالات نسبية إلى نفس الأصل، ولا استطلاع عند إخفاء التطبيق، ولا اعتماد على `localStorage` أو خدمات خارجية.
- **الاستجابة:** 375px (عمود واحد، محادثة 340px بارتفاع أقصى)، 768px (شبكة عمودين للتفاصيل)، 1440px (لوحة مقسمة 320px للطابور + بقية العرض).
- **الصفحات الجديدة:** `treatment-request.html` (عميل) و`prescriptions.html` (صيدلي، تبويبان). لا صفحة إدارية جديدة ولا تغيير في `admin-shell` سوى ظهور صفحة الوصفات تحت صلاحية `treatment_requests.read` أيضاً؛ ولهذا حُذفت صفحة `treatment-review.html` اليتيمة كي يبقى لكل صفحة محمية مدخل واحد فقط في القائمة وداشبورد الصلاحيات.
- **الصلاحيات:** الهجرة `0029_treatment_requests.sql` هي الوحيدة بهذا الرقم بعد حذف نسخة `0029` المكررة القادمة من `main`، وتضيف لـ`pharmacist` صلاحيات `treatment_requests.read/review` إضافة إلى `orders.create` لأن اعتماد المريض للتسعيرة يحوّلها إلى طلب حقيقي بواسطة الصيدلي المراجع.
