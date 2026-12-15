# لقطات توحيد هوية اللوحة التجريبية `web/`

لقطات فعلية للوحة React الاختيارية (`/app/*`) بعد ربط لوحتها وسلالمها بتوكنز `server/public/design.css` (انظر [الفحص الشامل](../../full-ui-audit.md)). شُغّل الخادم المحلي على قاعدة عرض اصطناعية أُنشئت بـ`npm run platform:seed-demo`، والتُقطت الصور في Chromium على Linux بمقاسات CSS وليست من هاتف أو Windows فعلي.

| الصفحة | سطح المكتب 1440×900 | الهاتف 390×844 |
|---|---|---|
| لوحة الإدارة | [web-dashboard-1440](web-dashboard-1440.jpg) | [web-dashboard-390](web-dashboard-390.jpg) |
| دليل الأصناف | [web-catalog-1440](web-catalog-1440.jpg) | — |
| نقطة البيع | [web-pos-1440](web-pos-1440.jpg) | — |
| المخزون والدفعات | [web-inventory-1440](web-inventory-1440.jpg) | — |
| المتجر (حساب العميل) | [web-store-1440](web-store-1440.jpg) | — |

فحص بصري: صفر تجاوز أفقي (`scrollWidth == innerWidth`) في جميع اللقطات الست، واللوحة تعرض `--brand:#007e7d` و`--page:#f4f7fc` وشريط `--rail-color:#0f172a` المطابقة لواجهة المنصة. لم تُختبر صلاحيات ولا مسارات API — الصور لعناصر واجهة فقط ببيانات العرض الاصطناعية.
