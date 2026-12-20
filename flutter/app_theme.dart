import 'package:flutter/material.dart';

import 'app_colors.dart';

/// Light and dark themes built from [AppColors] / [AppColorsDark].
///
/// Radii, control heights and type sizes follow the shared web ladders
/// (`--radius-control: 10`, `--radius-card: 12`, `--radius-dialog: 14`,
/// `--control-h: 44`). Bundle the Tajawal assets and declare `Tajawal` in the
/// app `pubspec.yaml`; `Cairo` is the shipped fallback.
class AppTheme {
  const AppTheme._();

  static const String fontFamily = 'Tajawal';
  static const List<String> fontFamilyFallback = ['Cairo', 'sans-serif'];

  static ThemeData get lightTheme => _build(Brightness.light);
  static ThemeData get darkTheme => _build(Brightness.dark);

  static ThemeData _build(Brightness brightness) {
    final isLight = brightness == Brightness.light;

    final Color primary = isLight ? AppColors.primary : AppColorsDark.brand;
    final Color onPrimary = isLight ? Colors.white : AppColorsDark.surface;
    final Color surface = isLight ? AppColors.surface : AppColorsDark.surface;
    final Color onSurface = isLight ? AppColors.textPrimary : AppColorsDark.ink;
    final Color error = isLight ? AppColors.occupied : AppColorsDark.danger;
    final Color onError = isLight ? Colors.white : AppColorsDark.surface;
    final Color line = isLight ? AppColors.border : AppColorsDark.line;
    final Color inputFill = isLight ? AppColors.inputBg : AppColorsDark.surfaceMuted;
    final Color muted = isLight ? AppColors.textMuted : AppColorsDark.muted;
    final Color actionBg = isLight ? AppColors.primary : AppColorsDark.actionBg;
    final Color actionText = isLight ? Colors.white : AppColorsDark.actionText;
    final Color disabledBg = isLight ? AppColors.inputBg : AppColorsDark.surfaceMuted;

    final colorScheme = ColorScheme.fromSeed(
      seedColor: isLight ? AppColors.primary : AppColorsDark.actionBg,
      brightness: brightness,
      primary: primary,
      onPrimary: onPrimary,
      secondary: isLight ? AppColors.secondary : AppColorsDark.teal,
      onSecondary: isLight ? AppColors.primaryDark : AppColorsDark.surface,
      surface: surface,
      onSurface: onSurface,
      error: error,
      onError: onError,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: isLight ? AppColors.background : AppColorsDark.page,
      focusColor: isLight ? AppColors.focus : AppColorsDark.teal,
      fontFamily: fontFamily,
      fontFamilyFallback: fontFamilyFallback,
      textTheme: _textTheme(isLight),
      appBarTheme: AppBarTheme(
        backgroundColor: surface,
        foregroundColor: isLight ? AppColors.primaryDark : AppColorsDark.ink,
        elevation: 0.5,
        centerTitle: true,
        titleTextStyle: TextStyle(
          fontFamily: fontFamily,
          fontSize: 18,
          fontWeight: FontWeight.w700,
          color: isLight ? AppColors.primaryDark : AppColorsDark.ink,
        ),
        iconTheme: IconThemeData(color: isLight ? AppColors.primaryDark : AppColorsDark.ink),
      ),
      cardTheme: CardThemeData(
        color: isLight ? AppColors.cardBg : AppColorsDark.surface,
        elevation: 0.5,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: line),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: surface,
        elevation: 1,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: line),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: actionBg,
          foregroundColor: actionText,
          disabledBackgroundColor: disabledBg,
          disabledForegroundColor: muted,
          elevation: 0,
          minimumSize: const Size(64, 44),
          tapTargetSize: MaterialTapTargetSize.padded,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          textStyle: const TextStyle(
            fontFamily: fontFamily,
            fontWeight: FontWeight.bold,
            fontSize: 15,
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: isLight ? AppColors.primaryDark : AppColorsDark.brand,
          minimumSize: const Size(64, 44),
          tapTargetSize: MaterialTapTargetSize.padded,
          side: BorderSide(color: isLight ? AppColors.lineStrong : AppColorsDark.lineStrong),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          textStyle: const TextStyle(
            fontFamily: fontFamily,
            fontWeight: FontWeight.bold,
            fontSize: 15,
          ),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: isLight ? AppColors.primaryDark : AppColorsDark.brand,
          minimumSize: const Size(44, 44),
          tapTargetSize: MaterialTapTargetSize.padded,
          textStyle: const TextStyle(
            fontFamily: fontFamily,
            fontWeight: FontWeight.bold,
            fontSize: 15,
          ),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: inputFill,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        hintStyle: TextStyle(color: muted),
        border: _inputBorder(line),
        enabledBorder: _inputBorder(line),
        focusedBorder: _inputBorder(isLight ? AppColors.primary : AppColorsDark.teal, width: 1.5),
        errorBorder: _inputBorder(error),
        focusedErrorBorder: _inputBorder(error, width: 1.5),
      ),
      dividerTheme: DividerThemeData(
        color: isLight ? AppColors.divider : AppColorsDark.line,
        thickness: 1,
        space: 1,
      ),
      iconTheme: IconThemeData(color: onSurface),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: isLight ? AppColors.textPrimary : AppColorsDark.surfaceMuted,
        contentTextStyle: TextStyle(
          fontFamily: fontFamily,
          color: isLight ? Colors.white : AppColorsDark.ink,
        ),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    );
  }

  static OutlineInputBorder _inputBorder(Color color, {double width = 1}) {
    return OutlineInputBorder(
      borderRadius: BorderRadius.circular(10),
      borderSide: BorderSide(color: color, width: width),
    );
  }

  static TextTheme _textTheme(bool isLight) {
    final Color text = isLight ? AppColors.textPrimary : AppColorsDark.ink;
    final Color secondary = isLight ? AppColors.textSecondary : AppColorsDark.muted;
    final TextStyle base = TextStyle(fontFamily: fontFamily, height: 1.5);
    return TextTheme(
      bodySmall: base.copyWith(fontSize: 14, color: secondary),
      bodyMedium: base.copyWith(fontSize: 15, color: text),
      bodyLarge: base.copyWith(fontSize: 16, color: text),
      titleMedium: base.copyWith(fontSize: 17, fontWeight: FontWeight.w700, color: text),
      titleLarge: base.copyWith(fontSize: 20, fontWeight: FontWeight.w700, color: text),
      labelSmall: base.copyWith(fontSize: 12, color: secondary),
    );
  }
}
