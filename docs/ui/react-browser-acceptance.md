# React production-browser acceptance

The CI browser check serves the built React application through the production platform web-server/static-asset layer (including shared assets from `server/public`), rather than Vite preview. Playwright Chromium runs against that HTTP server with a stubbed unauthenticated session response. It covers the login screen at 320, 375, 390, 768 and 1440 CSS-pixel widths in both saved light and dark themes. Assertions include Arabic document metadata and computed RTL direction, horizontal overflow, the responsive visual-panel breakpoint, password reveal/hide controls, visible keyboard focus and browser errors.

This is a repeatable production-bundle smoke test for the access screen. It is **not** a full visual regression suite, does not exercise authenticated business workflows, and does not replace physical-device, assistive-technology or cross-browser review. Those reviews remain required before release.


## Authenticated React theme and keyboard coverage

The platform Chromium suite also signs in with a synthetic seeded owner account, then opens the dashboard, orders, inventory and point-of-sale workspaces at 320, 375, 390, 768 and 1440 CSS-pixel widths with the saved dark theme. It checks that the dark semantic tokens are active, samples visible foreground/background pairs for at least 4.5:1 text contrast, and checks the responsive drawer's keyboard group toggles, focus containment, Escape dismissal and focus restoration. The suite uses a temporary test database and synthetic credentials; it does not access live pharmacy records.

The automated checks remain Chromium coverage, not a full visual regression or cross-browser/assistive-technology audit.