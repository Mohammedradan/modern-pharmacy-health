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
- Main-frame navigation remains same-origin; only the existing HTTPS health-reference allowlist may open externally after a user gesture.
- File access remains disabled, mixed content remains blocked, and third-party cookies remain disabled.
- The image picker continues to return content URIs from the system document picker.

The standard APK build uses the secure manifest unless -AllowLanHttp is explicitly supplied.

## Automated build

The Android APK workflow builds both the default HTTPS-only APK and the explicitly enabled LAN-development APK on a Windows runner for pull requests and changes to the Android build. The generated demo-signed artifacts are retained for seven days and are for validation only; they are not production signing artifacts.
