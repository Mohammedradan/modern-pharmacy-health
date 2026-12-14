# MOD-0 — قياس النسخة وتجربة الاستعادة

13 ديسمبر 2026 · `2484707224f4d0cc0dc832c700b71a50bbd0b567` · [حالة الخطة وقرار الانتقال](modernization.md)

**النتيجة:** تطابقت بيانات المصدر والنسخة الاحتياطية والاستعادة المنفصلة في التجربة الاصطناعية. بعد المقارنة، اشتغل التطبيق على الملفات المستعادة وظهرت صورة الوصفة داخل واجهة الموظف. لا تثبت التجربة إمكانية أخذ لقطة متسقة أثناء الكتابة أو جاهزية استعادة إنتاجية.

## القياسات

Linux x86_64، Node.js 24.24.0، SQLite 3.54.1، متصفح Chromium 158.0.8127.0 بلا واجهة عبر Playwright بحجم 1440×900، والخادمان محليان على الجهاز نفسه. من `server/` دون متغيرات قاعدة التجربة: `time npm test` نجح **332 من 332**، بلا تخطٍ أو إلغاء، 61.344 ثانية للعدّاء و61.493 ثانية للأمر كاملًا.

بعد `GET /api/v1/health` عبر الويب (200) وتسجيل دخول المالك التجريبي وظهور المؤشرات، قِيس الزمن من برنامج المتصفح بـ`performance.now()`، عشر مرات متتابعة في الجلسة نفسها، مع التقريب للمللي ثانية:

| العملية وحدّ انتهاء القياس | العينات بالمللي ثانية | الوسيط |
|---|---|---:|
| فتح `admin.html` مجددًا حتى ظهور `#kpis .kpi-card` | 179، 189، 158، 184، 167، 156، 151، 187، 195، 157 | 173 |
| تعبئة `#search` في `catalog-browser.html` بالتناوب بين `MP-001` و«باراسيتامول» حتى يصبح عدد `.detail-button` واحدًا ثم اثنين | 306، 283، 269، 264، 266، 267، 266، 267، 267، 267 | 267 |

البحث بعد ظهور الأصناف الأولية، ويشمل مهلة الإدخال 250 مللي ثانية. هذه أزمنة واجهة تشمل انتظار أداة القياس، لا أزمنة API ولا تحميلًا باردًا. في `prescriptions.html` فُتحت قائمة الوصفات وأول سجل ثم «عرض صورة الوصفة»، وتحققنا من `naturalWidth > 0` للصورة. لم تُسجّل أخطاء `pageerror` في الجولة.

## ما الذي تطابق؟

قبل تسجيل الدخول أو أي تعديل للجلسات: 100 جدول، 1054 صفًا في كل قاعدة، 29 ترحيلًا حتى `0029_treatment_requests.sql`، `integrity_check = ok` وصفر مخالفات مفاتيح خارجية في الثلاث. شملت المقارنة كل الأعمدة والصفوف مع التكرارات، لا المجاميع وحدها.

| الفحص | القيمة المشتركة |
|---|---|
| `inventory_balances` | 20 صفًا، مجموع `on_hand_base` ‏709 و`reserved_base` ‏1؛ مجموع رقابي لأصناف مختلفة، لا كمية صنف واحد |
| `sales` و`invoices` | عمليتا بيع وفاتورتان، مجموع الفواتير 640000 وحدة صغرى YER بمقياس 2، المدفوع 640000 والآجل صفر |
| `payments` | دفعتان بمجموع 640000 وحدة صغرى |
| `journal_entries` و`journal_lines` | 10 قيود و20 سطرًا؛ المدين والدائن كل منهما 174292000 بالوحدة الأساسية الصغرى، ولا فرق لكل قيد |
| `prescriptions` | ملف واحد 31210 بايت، تطابق المفتاح والحجم وبصمة SHA-256 للمحتوى، بلا ملفات زائدة أو ناقصة |

## إعادة التجربة من الصفر

استخدم Bash وNode 24 في بيئة اختبار خالية من إعدادات الإنتاج. شغّل من `server/` في جلسة منفصلة. لا تفتح الخادم أثناء النسخ: [أداة النسخ](../../server/src/platform/data/backup.js) تستبدل وجهتها وتنسخ قاعدة البيانات مع مجلد الملفات الخاصة وبيان تحقق (M10.1)؛ والنسخ اليدوي في الجدول أدناه يبقى فحصًا مستقلًا. ننشئ مسارات جديدة وننتظر خروج مولّد البيانات قبل النسخ. سجل التهيئة خاص ولا يُرفع مع التقرير.

```bash
set -eu
umask 077
export w=$(mktemp -d /tmp/pharmacy-mod0.XXXXXXXX)
export PHARMACY_V1_DB="$w/original.sqlite"
export PHARMACY_PRIVATE_FILES_DIR="$w/private"
export PHARMACY_V1_BACKUP="$w/snapshot.sqlite"
node seed-demo.mjs >"$w/fixture.log"
test ! -e "$PHARMACY_V1_BACKUP"
npm run backup
cp -R "$w/private" "$w/snapshot-private"
mkdir "$w/verify"
cp "$w/snapshot.sqlite" "$w/verify/run.sqlite"
cp -R "$w/snapshot-private" "$w/verify/private"
```

نفّذ المقارنة **قبل التشغيل** في الجلسة نفسها. الفاحص لهذه العينة الصغيرة فقط، يقرأ الجداول في الذاكرة ولا يطبع محتواها. عند أي اختلاف توقّف ولا تستخدم النسخة. لا تشترط تطابق معرفات تشغيلين مختلفين للمولّد.

```bash
(cd "$w" && node --input-type=module <<'NODE'
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function inspect(file, dir) {
  const db = new DatabaseSync(file, {readOnly:true});
  const query = sql => {
    const stmt = db.prepare(sql);
    stmt.setReadBigInts(true);
    return stmt.all();
  };
  assert.equal(query('PRAGMA integrity_check')[0].integrity_check, 'ok');
  assert.equal(query('PRAGMA foreign_key_check').length, 0);
  assert.equal(query('SELECT * FROM schema_migrations').length, 29);
  const tables = query("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name");
  const encode = row => JSON.stringify(row, (_, v) => typeof v === 'bigint' ? {integer:String(v)} : v);
  let count = 0;
  const fingerprints = tables.map(({name}) => {
    const rows = query(`SELECT * FROM "${name.replaceAll('"','""')}"`);
    count += rows.length;
    return [name, hash(JSON.stringify(rows.map(encode).sort()))];
  });
  const files = readdirSync(dir, {recursive:true, withFileTypes:true})
    .filter(f => !f.isDirectory()).map(f => {
      assert(f.isFile());
      return `${f.parentPath}/${f.name}`.slice(dir.length+1);
    }).sort();
  const refs = query('SELECT storage_key,size_bytes FROM prescriptions');
  assert(refs.length > 0);
  assert(files.join('\n') === refs.map(r => `prescriptions/${r.storage_key}.bin`).sort().join('\n'));
  const attachments = refs.map(r => {
    const bytes = readFileSync(`${dir}/prescriptions/${r.storage_key}.bin`);
    assert(BigInt(bytes.length) === r.size_bytes);
    return hash(r.storage_key + ':' + hash(bytes));
  }).sort();
  assert.equal(query(`SELECT journal_entry_id FROM journal_lines GROUP BY journal_entry_id
    HAVING sum(debit_base_minor) <> sum(credit_base_minor)`).length, 0);
  console.log(tables.length, count, files.length);
  db.close();
  return {fingerprints, attachments};
}
const original = inspect('original.sqlite','private');
assert.deepEqual(inspect('snapshot.sqlite','snapshot-private'), original);
assert.deepEqual(inspect('verify/run.sqlite','verify/private'), original);
NODE
)
```

بعد نجاح المقارنة، شغّل الاستعادة لا المصدر:

```bash
unset PHARMACY_V1_BACKUP
export PHARMACY_V1_DB="$w/verify/run.sqlite"
export PHARMACY_PRIVATE_FILES_DIR="$w/verify/private"
node start-platform.mjs
```

افتح `http://127.0.0.1:3210/api/v1/health` ثم `/login.html` باستخدام الحساب الاصطناعي من السجل المحلي، وكرّر فحوص المتصفح أعلاه. أوقف الخادم بعد الاختبار. لإعادة المحاولة أنشئ مجلد استعادة جديدًا من اللقطة الثابتة؛ لا تُعد المقارنة الكاملة بعد تعديل الجلسات. احذف مواد الاختبار الخاصة بعد انتهاء الحاجة إليها. الرجوع عن هذا التغيير يقتصر على إرجاع الوثائق؛ لا تعديل على التشغيل أو المخطط.

## خريطة الشاشات والعقود والاختبارات

28 ملفًا في [public](../../server/public/)؛ الأسماء أدناه دون `.html`، و`index` و`storefront` مدخلان للمتجر. هذه عائلات التوجيه تحت `/api/v1` حسب [الموزع](../../server/src/platform/services/dispatcher.js)، وليست قائمة بكل فعل HTTP. أسماء الاختبارات من [test](../../server/test/) دون `platform-` و`.test.js`. الهدف تحديد أول اختبار يعاد تشغيله عند تغيير العملية، لا إثبات تغطية جميع الحالات.

| الشاشات أو الوظيفة | عائلات API | اختبارات مرجعية |
|---|---|---|
| `login`, `enroll`, `register` والجلسة | `auth`, `identity`, `bootstrap`, `health` | `http-authentication`, `customer-registration`, `request-policy`, `dispatcher` |
| `admin`, `branches-admin`, `staff-admin`, `audit-logs`, `settings-admin`, `reports` | `dashboard`, `branches`, `admin`, `settings` | `http-identity`, `branch-context`, `admin-branches`, `admin-staff`, `admin-audit`, `admin-settings`, `admin-reports` |
| `index`, `storefront`, `publishing-admin` | `storefront`, `branches/:id/storefront`, `public` | `http-storefront`, `storefront-settings` |
| `entity-portal`, `entities-admin`, `categories-admin` | `auth/register-entity`, `entity`, `admin/{entities,categories,offers}`, `public/offers` | `http-entities`, `api-client` |
| `catalog-browser`, `inventory`, `receiving` | `catalog`, `branches/:id/catalog`, `inventory` | `http-catalog`, `catalog-quantity`, `goods-receiving`, `http-inventory`, `inventory-service` |
| `purchasing` والموردون | `suppliers`, `purchase-invoices`, `purchase-receipts`, `supplier-payments`, `supplier-returns` | `purchasing`, `supplier-payments`, `supplier-returns` |
| `operations`, `courier`, `customer-account-admin` والطلبات | `customers`, `customer`, `orders`, `fulfillments`, `courier`, `couriers` | `http-customer`, `http-orders`, `orders-service`, `courier-page`, `customer-account-admin` |
| `pos` والتحويل من طلب وترحيل البيع والفوترة | `sales`, `…/convert-to-sale`, `sales/:id/invoice`, `invoices` | `http-sales`, `http-finance`, `workflows` |
| التحصيل والورديات والائتمان والقيود والتقييم، دون شاشة مستقلة لكل عملية | `payments`, `payment-methods`, `cashboxes`, `cash-shifts`, `customer-accounts`, `credit-overrides`, `accounting`, `inventory/valuation` | `http-finance`, `http-accounting`, `accounting-service` |
| `customer-prescriptions`, `prescriptions`, `treatment-request`, `customer-support`, `staff-support` | `prescriptions`, `treatment-requests`, `support` ونظائرها تحت `customer/` | `http-prescriptions`, `http-treatment-requests`, `http-support` و`prescription-image.test.js` |
| الترحيلات والنسخ والاستعادة | أدوات محلية خارج HTTP | `migrations`, `bootstrap-readiness` وتجربة الملفات اليدوية أعلاه |

### الأدوار وعزل الفروع

الأدوار التسعة: `owner`, `branch_manager`, `cashier`, `accountant`, `inventory_officer`, `pharmacist`, `support_agent`, `courier`, `customer`. لا يُستنتج الإذن من اسم الدور أو من ظهور الصفحة. راجع [التحقق من الصلاحيات](../../server/src/platform/services/authorization.js) و[اختيار الفرع](../../server/src/platform/services/branches.js) واختبارات `roles`, `authorization`, `branch-context`, `session`. عند حل السياق يُفحص الفرع المطلوب إن حُدّد، وإلا التفضيل الصالح ثم الفرع الافتراضي المتاح. يُشترط مستخدم وفرع وعضوية نشطة؛ لا يمنح التفضيل القديم حق الوصول. في البيع يتيح `expectedBranchId` اكتشاف تبدل الفرع بين فتح الشاشة والإرسال.

### الجداول والعلاقات

291 قيد مفتاح خارجي عند عدّ القيد المركّب مرة واحدة. أهم مسارات التتبّع: `branch_users` يربط المستخدم بالفروع، و`user_roles` ثم `role_permissions` يحددان الأذونات. الدليل يبدأ بـ`products` و`product_units`، والحركات والحجوزات تقابل أرصدة الفرع والموقع والصنف والدفعة. تتبع الطلب عبر `orders` و`fulfillments` أو البيع عبر `sales` و`sale_issues`، ثم `invoices` و`payment_allocations` و`payments`. للقيود `journal_entries` و`journal_lines`، وللتكلفة `inventory_cost_events`. الملف الخاص ليس داخل SQLite؛ الربط بمفتاح `prescriptions.storage_key`.

لجرد جميع الأسماء والعلاقات بدقة من القاعدة المعزولة، نفّذ الاستعلامين التاليين عبر `node:sqlite` للقراءة فقط، وراجع [الترحيلات](../../server/migrations/) للفهارس والقيود غير المرجعية:

```sql
SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name;
SELECT s.name, f.id, f.seq, f."from", f."table", f."to", f.on_delete
FROM sqlite_schema s, pragma_foreign_key_list(s.name) f
WHERE s.type='table' ORDER BY s.name, f.id, f.seq;
```

### فجوات التحقق

- اختبار النسخ الآلي يغطي القاعدة وبيانات الترحيل والقيود والتكلفة، لا دورة نسخ المجلد الخاص وعرضه كاملة. لم نجرّب فقد ملف أو تلفه عمدًا أو الكتابة المتزامنة أو استعادة بين إصدارات مختلفة.
- لم نقس زمن استعادة إنتاجية أو حملًا متزامنًا. تطابق الصفوف لا يثبت صحة كل قاعدة محاسبية من الصفر. العينة لا تختبر استعادة دين مفتوح أو تسويات متعددة العملات.
- جولة المتصفح للمالك وليست مصفوفة لكل دور وفرع، ولم تشمل APK أو أجهزة فعلية. لم يُقَس معدل تغطية الشيفرة. لا تغيير للغة أو اعتماديات المشروع في هذه التجربة.
