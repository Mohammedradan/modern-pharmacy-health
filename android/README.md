# Android client build and network policy

## Default build (recommended)

The default manifest AndroidManifest.xml disables cleartext traffic. Use HTTPS for any non-local or production server:

```powershell
.\build.ps1
```

## Explicit LAN development build

For local synthetic-data development only, the app accepts a private IPv4 HTTP origin after validating the address in MainActivity.validAddress. The cleartext manifest is deliberately opt-in:

```powershell
.\build.ps1 -AllowLanHttp
```

This selects AndroidManifest.lan.xml and produces a development APK that can connect to a private IPv4 host over HTTP. Use only on a trusted local network with synthetic data. Do not distribute this APK or use it for production.

## WebView restrictions

- Only the configured origin is allowed to load inside the WebView.
- Cross-origin subresources are blocked.
- Main-frame navigation remains same-origin; only allowlisted HTTPS health-reference and WhatsApp links, and validated tel: links, may open externally after a user gesture.
- File access remains disabled, mixed content remains blocked, and third-party cookies remain disabled.
- The WebView routes explicit camera-capture inputs to the system camera and ordinary file inputs to the document picker (JPEG, PNG, WebP, or PDF; the web form and server apply their own stricter limits). Camera output uses a non-exported, grant-only content provider backed by the app cache; arbitrary filesystem paths are never exposed. Picker callbacks are completed once on selection, cancellation, replacement, launch failure or activity destruction.
- Camera files are stored only in the app-private cache, removed when the WebView session exits, and old leftovers are pruned after 24 hours when the next camera image is created. Document-picker permissions are not persisted beyond the active selection flow.
- The activity appends `ModernPharmacyApp` to the Android user agent. This is a layout hint only, never an authentication signal. In WebView the native toolbar stays visible and the shared web menu opens from a bottom button on small screens. Older WebViews with the default Android `; wv` marker use the same layout.

The standard APK build uses the secure manifest unless -AllowLanHttp is explicitly supplied.

## Native connection screen

The native Android shell uses the shared emerald identity: a light status/navigation bar where supported, a compact pharmacy toolbar, and a centered connection card that remains scrollable when the keyboard is open. The saved server address is retained after a successful same-origin load; the connection screen does not change the network allowlist.

The local example address is generated from `NetworkPolicy.exampleLanAddress()` and uses the **web-client port 3210**. Do not enter the API-only port 3211. A host-side regression assertion runs as part of both APK builds. Android 7.x keeps a dark navigation bar because that version does not support light navigation-bar icons.

## Automated build

The Android APK workflow builds both the default HTTPS-only APK and the explicitly enabled LAN-development APK on a Windows runner for pull requests and changes to the Android build. The generated demo-signed artifacts are retained for seven days and are for validation only; they are not production signing artifacts.

## Network-policy regression

Every APK build now runs host-side Java assertions for the connection-origin policy before compiling the Android application. The assertions cover HTTPS normalization, allowed RFC1918 IPv4 LAN origins, and rejection of public HTTP, loopback, link-local, malformed/private-range lookalikes, credentials, paths, query strings, fragments and invalid ports.

## Physical-device acceptance checklist

The automated build does not replace testing on the actual Android phones/tablets that will be used in the pharmacy. Before production rollout, verify on at least one supported Android 7+ device and the intended pharmacy Wi-Fi:

1. The standard APK rejects every HTTP origin, including a private LAN address; a valid HTTPS origin connects.
2. The LAN-development APK connects to the pharmacy server's private IPv4 address on the same trusted Wi-Fi, and rejects public HTTP, localhost, loopback, link-local and non-private addresses.
3. The WebView loads same-origin pages and API calls, blocks cross-origin subresources/navigation, and only opens the documented HTTPS health references after a deliberate user tap.
4. Verify the camera button opens the camera, the gallery button opens the document picker, JPEG/PNG content URIs can be previewed and uploaded, cancellation restores the form, and a second chooser request completes the first callback safely.
5. Disconnecting/rejoining Wi-Fi and stopping/restarting the server produces a recoverable connection error without silently changing the saved origin.
6. Confirm the release APK has cleartext traffic disabled and the LAN APK is labelled/retained only as a development artifact.
7. Verify there is only one toolbar on sign-in and across workspaces. Open and close the menu, navigate to an allowed section, then sign out. Check Back does not reveal the previous user's data.

Record device model, Android version, server origin type (HTTPS/LAN), test date, and pass/fail for each item. Do not use real customer or prescription data during regression.

## Connecting to the platform runtime

From the pharmacy computer, run `node server/start-phone.mjs` (or `npm run start:phone` from the server directory). The launcher starts the platform API on loopback and the platform web client on the selected private IPv4 address, normally port 3210. Enter the printed web-client address in the Android app; do not enter the internal API port 3211. The root page checks the session first. Sign in once at `/login.html`; staff open the dashboard and linked customers open `/storefront.html`.
