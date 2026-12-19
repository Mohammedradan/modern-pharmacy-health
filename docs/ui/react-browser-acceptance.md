# React production-browser acceptance

The CI browser check launches the built React application (not the Vite development server) with Playwright Chromium and a stubbed unauthenticated session response. It covers the login screen at 320, 375, 390, 768 and 1440 CSS-pixel widths in both saved light and dark themes. Assertions include Arabic document metadata and computed RTL direction, horizontal overflow, the responsive visual-panel breakpoint, password reveal/hide controls, visible keyboard focus and browser errors.

This is a repeatable production-bundle smoke test for the access screen. It is **not** a full visual regression suite, does not exercise authenticated business workflows, and does not replace physical-device, assistive-technology or cross-browser review. Those reviews remain required before release.
