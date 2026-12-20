import 'package:flutter/material.dart';

/// Mobile design tokens for the pharmacy app.
///
/// These values mirror the canonical web tokens in
/// `server/public/design-tokens.css` (section "Mobile design-system aliases")
/// so the app and the platform share one identity. Keep the two in sync:
/// changing a value here should be reflected there, and vice versa.
///
/// Contrast notes (WCAG AA, measured on the paired background):
/// * [secondary] is a fill/icon accent only — white text on it is 2.44:1.
/// * [textMuted] uses `#546E7A` (5.40:1 on white) instead of the original
///   `#90A4AE`, which measured 2.44:1 and failed AA.
/// * [cleaning] uses `#C2410C` (4.72:1 on [cleaningBg]) instead of the
///   original `#EF6C00` (2.81:1).
/// * [gold] is the accent fill; use [goldDark] for gold text (4.90:1).
class AppColors {
  const AppColors._();

  // ---------------------------------------------------------------------------
  // Brand — deep emerald
  // ---------------------------------------------------------------------------

  /// `--brand-hover` — pressed/darker brand.
  static const Color primaryDark = Color(0xFF004D40);

  /// `--brand` — primary actions and links.
  static const Color primary = Color(0xFF00594C);

  /// `--teal` — lighter brand accent.
  static const Color primaryLight = Color(0xFF00796B);

  /// `--teal` — the mobile accent; same token as [primaryLight].
  static const Color primaryAccent = Color(0xFF00796B);

  /// `--rail-accent` — fills and icons only (not a text background).
  static const Color secondary = Color(0xFF4DB6AC);

  /// `--brand-soft` — selected fills and calm surfaces.
  static const Color primaryMint = Color(0xFFE0F2F1);

  // ---------------------------------------------------------------------------
  // Surfaces and lines
  // ---------------------------------------------------------------------------

  /// `--page` — scaffold background.
  static const Color background = Color(0xFFF4F9F9);

  /// `--surface` — cards, app bars, dialogs.
  static const Color surface = Colors.white;

  /// `--surface` — kept for parity with the earlier mobile theme.
  static const Color cardBg = Colors.white;

  /// `--surface-muted` — input fills and nested panels.
  static const Color inputBg = Color(0xFFF9FBFB);

  /// `--line` — control and card borders.
  static const Color border = Color(0xFFE5EBEA);

  /// `--line` — the mobile divider maps to the shared line token.
  static const Color divider = Color(0xFFE5EBEA);

  /// `--line-strong` — emphasized borders.
  static const Color lineStrong = Color(0xFFCFDBD9);

  /// `--rail-color` — sidebar background.
  static const Color rail = Color(0xFF004D40);

  /// `--rail-2` — sidebar hover/current background.
  static const Color rail2 = Color(0xFF00594C);

  /// `--rail-accent` — active sidebar marker/icon.
  static const Color railAccent = Color(0xFF4DB6AC);

  // ---------------------------------------------------------------------------
  // Text
  // ---------------------------------------------------------------------------

  /// `--ink` — primary text (the mobile `#004D40` maps to the shared ink).
  static const Color textPrimary = Color(0xFF14332E);

  /// `--muted` — secondary text.
  static const Color textSecondary = Color(0xFF546E7A);

  /// `--muted` — see the class note about the rejected `#90A4AE`.
  static const Color textMuted = Color(0xFF546E7A);

  // ---------------------------------------------------------------------------
  // Status pairs
  // ---------------------------------------------------------------------------

  /// `--status-available` / `--success`.
  static const Color available = Color(0xFF2E7D32);
  static const Color availableBg = Color(0xFFE8F5E9);

  /// `--status-occupied` / `--danger`.
  static const Color occupied = Color(0xFFC62828);
  static const Color occupiedBg = Color(0xFFFFEBEE);

  /// `--status-cleaning` / `--warning`.
  static const Color cleaning = Color(0xFFC2410C);
  static const Color cleaningBg = Color(0xFFFFF3E0);

  /// `--status-maintenance` / `--ink-2`.
  static const Color maintenance = Color(0xFF455A64);
  static const Color maintenanceBg = Color(0xFFF9FBFB);

  // ---------------------------------------------------------------------------
  // Financial
  // ---------------------------------------------------------------------------

  /// `--danger` — debit / negative amounts.
  static const Color debitColor = Color(0xFFC62828);

  /// `--success` — credit / positive amounts.
  static const Color creditColor = Color(0xFF2E7D32);

  // ---------------------------------------------------------------------------
  // Gold accent
  // ---------------------------------------------------------------------------

  /// `--accent` — gold fill.
  static const Color gold = Color(0xFFB8860B);

  /// `--accent-dark` — gold text/badges (4.90:1 on white).
  static const Color goldDark = Color(0xFF7C5F22);

  /// `--accent-soft` — gold surface.
  static const Color goldSoft = Color(0xFFFBF8F1);

  // ---------------------------------------------------------------------------
  // Focus
  // ---------------------------------------------------------------------------

  /// `--teal` — keyboard focus ring.
  static const Color focus = Color(0xFF00796B);
}

/// Dark-theme tokens, aligned with the React dark block in
/// `web/src/style.css` and `AppColors` above.
class AppColorsDark {
  const AppColorsDark._();

  static const Color page = Color(0xFF0A1A17);
  static const Color surface = Color(0xFF132019);
  static const Color surfaceMuted = Color(0xFF1C2F2A);
  static const Color ink = Color(0xFFECF5F0);
  static const Color ink2 = Color(0xFFC9DED7);
  static const Color muted = Color(0xFFA9C2BA);
  static const Color line = Color(0xFF2A423B);
  static const Color lineStrong = Color(0xFF3A524B);
  static const Color lineControl = Color(0xFF7D9A91);

  /// Brand text on dark; do not put white text on it.
  static const Color brand = Color(0xFF6EE7B7);
  static const Color brandHover = Color(0xFFA7F3D0);
  static const Color brandSoft = Color(0xFF14332E);
  static const Color brandLine = Color(0xFF2F5C4E);

  /// Filled action colors for dark surfaces.
  static const Color actionBg = Color(0xFF00796B);
  static const Color actionHover = Color(0xFF00594C);
  static const Color actionText = Colors.white;

  static const Color teal = Color(0xFF6EE7B7);
  static const Color railAccent = Color(0xFF6EE7B7);

  static const Color danger = Color(0xFFFF9292);
  static const Color dangerSoft = Color(0xFF472724);
  static const Color dangerLine = Color(0xFF6E3A34);
  static const Color success = Color(0xFF8FE0B0);
  static const Color successSoft = Color(0xFF14332C);
  static const Color warning = Color(0xFFF2C878);
  static const Color warningSoft = Color(0xFF443A2A);
  static const Color info = Color(0xFFA6C9F0);

  static const Color gold = Color(0xFFFCD695);
  static const Color goldSoft = Color(0xFF443A2A);
}
