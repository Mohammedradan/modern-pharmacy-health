# المطلوب: استخراج الهوية البصرية لنظام الفندق (CSS/Design Tokens)

**الهدف:** أحتاج كل ما يحدد الهوية البصرية لنظام الفندق (فندق بحبح رويال السياحي) لتطبيقها على نظام الصيدلية (modern-pharmacy-health).

**المشكلة الحالية:**
- نظام الصيدلية يستخدم هوية "Bahbah emerald" (أخضر زمردي `#00594C`)
- نظام الفندق في الصور يبدو مختلفًا (sidebar أزرق داكن، أزرار خضراء/برتقالية)
- ملفات Flutter (`app_colors.dart`, `app_theme.dart`) من systemmay-beer-مكررة من مشروع قديم ولا تطابق ما في الصور

**ما أحتاجه منك:**

1. **ملفات CSS الفعلية** المستخدمة في واجهة الفندق الحالية:
   - ملفات CSS الخاصة بلوحة التحكم (admin/dashboard)
   - ملفات CSS الخاصة بـ UI components (buttons, cards, sidebar)
   - أي ملف يحتوي على CSS custom properties (`--brand`, `--primary`, `--accent`, إلخ)

2. **ملفات التوكنز/الثيم** إذا كانت موجودة:
   - ملف تعريف الألوان (colors.json, theme.js, design-tokens.css, إلخ)
   - ملف تعريف الخطوط والأحجام
   - ملف تعريف الأقطار (border-radius) والمسافات

3. **مكونات UI** التي تحدد المظهر:
   - Sidebar component (colors, layout, active states)
   - Button component variants (primary, secondary, danger, success)
   - Card component (shadows, borders, padding)
   - Form inputs (background, border, focus states)

4. **لقطات الشاشة** أو الروابط للواجهة الفعلية:
   - شاشات لوحة التحكم الرئيسية
   - شاشات قائمة الحجوزات/الطلبات
   - شاشات التفاصيل
   - شاشات الإعدادات

**المخرجات المطلوبة:**
- ملف `hotel-design-tokens.json` يحتوي على:
  - كل الألوان (hex values) مع أسماءها
  - كل أحجام الخطوط (rem/px)
  - كل أقطار الحدود (border-radius)
  - كل قيم الظلال (box-shadow)
  - كل قيم المسافات (padding, margin, gap)
  - كل قيم الألوان الدلالية (success, warning, danger, info)
  - كل قيم الألوان المحايدة (background, surface, text colors)
- ملفات CSS الكاملة للواجهة الرئيسية
- ملفات المكونات UI الأساسية

**التعليمات:**
- لا تعدّل أو تلخص — انسخ الملفات كما هي
- إذا كانت الواجهة مكتوبة بـ React/Vue/Angular، أرسل ملفات CSS وتعر definitions
- إذا كانت الواجهة مكتوبة بـ HTML خام، أرسل ملفات HTML + CSS
- إذا كانت الواجهة مكتوبة بـ Flutter/Web، أرسل ملفات CSS وDart theme files
- لا أحتاج ملفات JavaScript المنطقية — فقط ما يحدد المظهر البصري

**ملاحظة:** الواجهة في الصور قد تكون من نسخة تجريبية أو تطوير قديمة — أرسل أي نسخة تجدها.
