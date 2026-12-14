# خطة البناء — بوابة الإدارة التنفيذية (Phase 3)

تاريخ: 2026-12-12 · الفرع: `arena/8279a493-modern-pharmacy-health`

## 1) التدقيق المعماري — ما هو موجود وما ينقص

### موجود ويُستثمر مباشرة (Backend)
| المكوّن | الملف | الحالة |
| --- | --- | --- |
| جداول: branches, users, roles, permissions, role_permissions, branch_users, user_roles, audit_logs (append-only), app_settings | `migrations/0001` | ✔ كامل |
| RBAC: `hasPermission` / `assertPermission` بنطاق global/branch | `src/platform/services/authorization.js` | ✔ |
| سياسة الطلب: جلسة + Origin + CSRF + فرع | `src/platform/runtime/request-policy.js` | ✔ |
| الأدوار: إسناد/سحب مع منع دور owner | `src/platform/identity/roles.js` | ✔ |
| عضويات الفروع + منع تعطيل آخر عضو | `src/platform/identity/branch-memberships.js` | ✔ |
| حماية آخر مالك نشط `LAST_ACTIVE_SYSTEM_OWNER` | `auth/authentication.js:setUserActive` | ✔ |
| إعادة تعيين كلمة مرور آمنة `savePasswordWithinTransaction` | `auth/authentication.js` | ✔ |
| تدقيق `appendAuditEvent` | `src/platform/services/audit.js` | ✔ |
| لوحة قراءة `readDashboard` | `src/platform/services/dashboard.js` | ✔ (بلا مبالغ/إحصاء يومي، بلا ربط إعدادات) |
| API هوية: قائمة أعضاء الفرع، إسناد أدوار، تفعيل/تعطيل، تغيير كلمة المرور لحسابي | `src/platform/identity/http-identity.js` | ✔ |
| إعدادات المتجر للفرع + لافتة البيئة التجريبية | `storefront/service.js` + `0012/0025` | ✔ (مستوى الفرع فقط) |
| وضع تسجيل العملاء | `storefront_registration_settings` | ✔ |

### المقصور ويُبنى في هذه المرحلة
1. لا يوجد شريط جانبي مجمّع (4 مجموعات) + شريط علوي تنفيذي (Breadcrumb/مبدّل فرع/إجراءات/حساب) لشاشات الإدارة.
2. `admin.html`: شبكة KPI غير متوازنة، أحدث الطلبات بعرض مقطوع، مؤشر فرع ثابت نصّي.
3. لا CRUD للفروع، لا إدارة موظفين/مصفوفة RBAC، لا مركز تقارير، لا إعدادات نظام مركزية، لا عارض لسجل الرقابة.
4. لا تفضيل «الفرع النشط» لكل مستخدم؛ كل الشاشات تستخدم الفرع الافتراضي فقط.
5. عتبات المخزون/الصلاحية مثبتة بالكود (10 / 90 يوماً) بلا إعدادات، وطلبات المتجر بلا حد أدنى/رسوم توصيل/ضريبة/مفتاح استقبال.

## 2) قاعدة البيانات (Migration `0026_admin_console.sql`)
- `ALTER TABLE branches ADD COLUMN hours_text TEXT` — ساعات العمل.
- `ALTER TABLE orders ADD COLUMN delivery_fee_minor INTEGER NOT NULL DEFAULT 0` — رسوم توصيل الطلب.
- `ALTER TABLE orders ADD COLUMN tax_minor INTEGER NOT NULL DEFAULT 0` — ضريبة الطلب المحتسبة.
- جدول `user_branch_preferences(user_id PK, branch_id, updated_at)` — الفرع النشط للمستخدم.
- فهارس: `audit_logs_actor_time`, `audit_action_time`.
- صلاحيات جديدة:
  - `reports.read` (branch) → owner, branch_manager, accountant.
  - `settings.manage` (branch) → owner, branch_manager.
  - `roles.manage` (global) → owner فقط (تحرير قوالب الأدوار).

## 3) نقاط API الجديدة (`/api/v1/…`)
| النقطة | الصلاحية (خادم) | الوصف |
| --- | --- | --- |
| `GET/PATCH /admin/branch-context` | جلسة نشطة + عضوية فرع (Origin/CSRF للتعديل) | قراءة/ضبط الفرع النشط |
| `GET /admin/staff` · `POST /admin/staff` · `PATCH /admin/staff/:id` · `POST /admin/staff/:id/password` | `users.read` / `users.manage` على الفرع | قائمة/إنشاء/تعديل موظف + إعادة تعيين كلمة مرور |
| `GET /admin/roles-matrix` · `PATCH /admin/roles-matrix/:roleCode` | `roles.read` / `roles.manage` (global) | قراءة وتحرير مصفوفة الصلاحيات مع حماية دور owner |
| `GET/POST /admin/branches` · `PATCH /admin/branches/:id` | `branches.manage` (global) | إدارة الفروع (كود/اسم/عنوان/هاتف/ساعات/تفعيل/افتراضي) |
| `GET /admin/audit-logs` | `audit.read` على الفرع (+ الأحداث العامة) | بحث وتصفية وترقيم تدقيقي |
| `GET /admin/reports?tab&from&to&format` | `reports.read` على الفرع | تقارير: مبيعات، مشتريات، مخزون، نشاط + CSV (UTF-8 BOM) |
| `GET/PATCH /settings` | `settings.manage` | إعدادات الصيدلية/المتجر/المخزون/التشغيل |
| `GET /storefront/public-settings` | عام (بلا جلسة) | إعدادات المتجر المطلوبة للواجهة العامة |

استهلاك فعلي للإعدادات: `readDashboard` (عتبة منخفض/أيام الصلاحية)، `quoteStorefrontCart` (رسوم/حد أدنى/ضريبة/استقبال)، `createOrder` (منع الطلب أثناء الصيانة أو الإيقاف + الحد الأدنى + احتساب الرسوم والضريبة في الطلب)، واجهة المتجر (لافتة إعلان + تعطيل الإرسال).

## 4) الملفات

### تُنشأ — Backend
`migrations/0026_admin_console.sql` · `src/platform/services/settings.js` · `src/platform/admin/staff-admin.js` · `src/platform/admin/branches-admin.js` · `src/platform/admin/audit-view.js` · `src/platform/services/reports.js` · `src/platform/admin/http-admin.js`
اختبارات: `test/platform-admin-settings|staff|branches|reports|audit|shell.test.js`, `test/platform-branch-context.test.js`

### تُنشأ — Frontend
`public/admin-shell.js` + `admin-shell.css` · `public/admin-pages.css` · `staff-admin|branches-admin|reports|settings-admin|audit-logs` (html/js/css) · أيقونات جديدة في `icons.svg`.

### يُعدّل
`admin.html` + `platform-home.js/css` (إعادة بناء اللوحة) · `platform-shell.js` (خيار `shell:'admin'`) · `platform-session.js` (الصفحات الجديدة) · `navigation.js` (منع تكرار الشريط) · الصفحات التسع (تفعيل القشرة الموحدة) · `dispatcher.js` + `platform-server.mjs` (ربط adminHandler) · `auth/http-auth.js` (رموز صلاحيات التنقل) · `branches.js` (تفضيل الفرع) · `dashboard.js` · `storefront/service.js` + `orders/service.js` + `storefront/http-storefront.js` · `storefront.html/js` · تحديث توقعات `platform-migrations.test.js` و`platform-session.test.js` للصفحات/الترحيل الجديدة.

## 5) ضمانات الاختبار
- كل نقاط API الجديدة مغطاة باختبارات صلاحية (403/404/409) وتدقيق وحماية آخر مالك.
- كل الاختبارات القائمة تستمر بالنجاح (252/252) بعد تحديث توقعات الترحيل وقائمة الصفحات الموثّقة.
- لا واجهات وهمية: كل زر/إحصاء/مبدّل مربوط بقاعدة بيانات عبر API.
