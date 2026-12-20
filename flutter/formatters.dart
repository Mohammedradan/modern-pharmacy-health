import 'package:intl/intl.dart';

/// Display formatters aligned with the web platform.
///
/// Money is formatted from exact minor units (the same rule as
/// `web/src/lib/formatters.ts`) so amounts never pass through binary floating
/// point. Digits default to Western Arabic numerals (`ar-YE-u-nu-latn`);
/// pass `westernDigits: false` for Arabic-Indic numerals (`٠١٢٣`).
class Formatters {
  const Formatters._();

  static const String currencySuffix = 'ر.ي';
  static final RegExp _integerPattern = RegExp(r'^-?\d+$');

  /// Groups an unsigned digit string in threes without parsing it as an int,
  /// so very large minor-unit amounts keep their precision.
  static String _group(String digits, {required bool westernDigits}) {
    const String westernSeparator = ',';
    const String arabicSeparator = '٬'; // U+066C
    final String separator = westernDigits ? westernSeparator : arabicSeparator;
    final StringBuffer buffer = StringBuffer();
    for (int index = 0; index < digits.length; index += 1) {
      if (index > 0 && (digits.length - index) % 3 == 0) buffer.write(separator);
      buffer.write(digits[index]);
    }
    return buffer.toString();
  }

  static BigInt _asMinor(Object minor) {
    if (minor is BigInt) return minor;
    if (minor is int) return BigInt.from(minor);
    if (minor is String && _integerPattern.hasMatch(minor)) return BigInt.parse(minor);
    if (minor is double && minor.isFinite && minor == minor.roundToDouble()) {
      return BigInt.from(minor);
    }
    throw ArgumentError.value(minor, 'minor', 'Minor units must be a signed integer.');
  }

  /// Exact money formatting from minor units.
  ///
  /// ```dart
  /// Formatters.formatCurrencyMinor(1250, scale: 2); // 12.50 ر.ي
  /// Formatters.formatCurrencyMinor('125000', scale: 2); // 1,250.00 ر.ي
  /// ```
  static String formatCurrencyMinor(
    Object minor, {
    int scale = 0,
    String suffix = currencySuffix,
    bool westernDigits = true,
  }) {
    if (scale < 0 || scale > 6) {
      throw ArgumentError.value(scale, 'scale', 'Currency scale must be between 0 and 6.');
    }
    final BigInt value = _asMinor(minor);
    final bool negative = value.isNegative;
    final BigInt absolute = negative ? -value : value;
    final BigInt factor = BigInt.from(10).pow(scale);
    final BigInt whole = absolute ~/ factor;
    final String fraction = scale == 0
        ? ''
        : '.' + (absolute % factor).toString().padLeft(scale, '0');
    final String grouped = _group(whole.toString(), westernDigits: westernDigits);
    final String amount = '${negative ? '-' : ''}$grouped$fraction';
    return suffix.isEmpty ? amount : '$amount $suffix';
  }

  /// Convenience for amounts already expressed in major units (for example
  /// `12.5`). Prefer [formatCurrencyMinor] for stored money values.
  static String formatCurrency(
    Object amount, {
    int decimals = 0,
    String suffix = currencySuffix,
    bool westernDigits = true,
  }) {
    final double value = _asDouble(amount);
    final String pattern = decimals == 0 ? '#,##0' : '#,##0.' + '0' * decimals;
    final String formatted = NumberFormat(
      pattern,
      westernDigits ? 'en-US' : 'ar',
    ).format(value);
    return suffix.isEmpty ? formatted : '$formatted $suffix';
  }

  static String formatAmount(Object amount, {bool westernDigits = true}) =>
      formatNumber(amount, westernDigits: westernDigits);

  static String formatNumber(Object amount, {bool westernDigits = true}) {
    return _group(_asIntString(amount), westernDigits: westernDigits);
  }

  static String formatDecimal(Object amount, {bool westernDigits = true}) {
    return NumberFormat('#,##0.00', westernDigits ? 'en-US' : 'ar').format(_asDouble(amount));
  }

  // ---------------------------------------------------------------------------
  // Dates — explicit Gregorian patterns keep Latin digits stable.
  // ---------------------------------------------------------------------------

  static String formatDate(Object date) => _format(date, 'yyyy/MM/dd');

  static String formatDateTime(Object date) => _format(date, 'yyyy/MM/dd HH:mm');

  static String formatTime(Object date) => _format(date, 'HH:mm');

  static String _format(Object date, String pattern) {
    final DateTime? value = _asDateTime(date);
    if (value == null) return '-';
    return DateFormat(pattern).format(value);
  }

  static DateTime? _asDateTime(Object date) {
    if (date is DateTime) return date;
    if (date == null) return null;
    final String raw = date.toString().trim();
    if (raw.isEmpty) return null;
    return DateTime.tryParse(raw);
  }

  static double _asDouble(Object amount) {
    if (amount is num) return amount.toDouble();
    return double.tryParse(amount.toString()) ?? 0.0;
  }

  static String _asIntString(Object amount) {
    if (amount is int) return amount.toString();
    if (amount is BigInt) return amount.toString();
    return _asDouble(amount).round().toString();
  }
}
