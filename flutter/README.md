# نظام تصميم الموبايل (Flutter)

ثلاثة ملفات جاهزة للتسميع في مشروع Flutter (`lib/` أو أي مجلد تختاره):

| الملف | الوظيفة |
|---|---|
| `app_colors.dart` | هويته الزمردية الفاتحة والداكنة بصيغة Dart، مترابطة مع `server/public/design-tokens.css` |
| `app_theme.dart` | ثيم فاتح وداكن: أزرار، بطاقات، حقول، شريط علوي، نصوص، وحدات لمس 44px |
| `formatters.dart` | مبالغ بوحدات العملة الصغرى وتواريخ، مطابقة لـ`web/src/lib/formatters.ts` |

## التبعيات

أضف في `pubspec.yaml`:

```yaml
dependencies:
  flutter:
    sdk: flutter
  intl: any
```

والخط (مثال):

```yaml
flutter:
  fonts:
    - family: Tajawal
      fonts:
        - asset: assets/fonts/Tajawal-Regular.ttf
        - asset: assets/fonts/Tajawal-Bold.ttf
          weight: 700
```

## الاستخدام

```dart
import 'app_colors.dart';
import 'app_theme.dart';
import 'formatters.dart';

MaterialApp(
  theme: AppTheme.lightTheme,
  darkTheme: AppTheme.darkTheme,
  themeMode: ThemeMode.system,
);

//  money from exact minor units
Formatters.formatCurrencyMinor(125000, scale: 2); // 1,250.00 ر.ي
Formatters.formatCurrencyMinor('1250', scale: 2, westernDigits: false); // ١٢٫٥٠ ر.ي
Formatters.formatDate('2026-12-20T10:30:00'); // 2026/12/20
```

## التوافق مع الويب

كل قيمة هنا تطابق رمزًا في `server/public/design-tokens.css` أو `web/src/style.css`
(الوضع الداكن). عند تغيير أي لون في الويب يجب تحديث المقابل هنا، والعكس.

قرارات متعمدة عن الكود الأولي:

- `textMuted` أصبح `#546E7A` بدل `#90A4AE` (كان 2.44:1 ويفشل AA).
- `cleaning` أصبح `#C2410C` بدل `#EF6C00` (كان 2.81:1 على خلفيته).
- `gold` للنص هو `#7C5F22` بدل `#D4AF37`؛ الذهبي الساطع يبقى للمساحات فقط.
- `divider` و`border` و`inputBg` و`cardBg` أصبحت رموز الويب نفسها.
- التنسيق المالي يمر بوحدات العملة الصغرى كأعداد صحيحة بدل `double`، والأرقام
  لاتينية افتراضيًا مثل الويب.

للاستخدام في مشروعك: انسخ الملفات الثلاثة إلى `lib/core/design/` (أو ما يناسب)،
وتأكد من تسجيل الخط وحزمه.
