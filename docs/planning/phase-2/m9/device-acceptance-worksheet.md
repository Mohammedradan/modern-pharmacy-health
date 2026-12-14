# Device acceptance worksheet — RELEASE-ACCEPTANCE §2

Fillable working copy of the physical-device gate in [RELEASE-ACCEPTANCE.md §2](RELEASE-ACCEPTANCE.md). Transcribe the final results into the release record **outside** this repository (§7); do not store device owner names, credentials or customer data here.

Rules:

- At least one supported Android 7+ device on the actual pharmacy Wi-Fi; synthetic accounts, products, orders and JPEG/PNG test images only.
- Record the APK under test per check: HTTPS release APK or LAN-development APK, with its build commit/SHA and test date.
- A check passes only on a real device. Emulator, browser or CI evidence does not count.
- Also record the extra UI checks from [`android/README.md`](../../../../android/README.md) (single toolbar across sign-in and workspaces; Back never reveals the previous user's data) in the Notes column.

| # | Check (§2) | Device model | Android | APK build/commit | Date | Origin type | Result | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | HTTPS release APK connects to a valid HTTPS origin | | | | | | | |
| 2 | HTTPS release APK rejects any HTTP origin, including private LAN | | | | | | | |
| 3 | LAN-development APK connects only to the configured private IPv4 origin | | | | | | | |
| 4 | LAN-development APK rejects public HTTP, localhost, loopback or link-local origin | | | | | | | |
| 5 | WebView navigation and subresources: same-origin only; cross-origin blocked | | | | | | | |
| 6 | HTTPS health reference opens externally only after deliberate user action | | | | | | | |
| 7 | JPEG/PNG document picker: content URI selected; cancellation handled safely | | | | | | | |
| 8 | Prescription upload succeeds authenticated; image remains private | | | | | | | |
| 9 | Wi-Fi loss/rejoin and server restart: recoverable error; no silent origin change | | | | | | | |
| 10 | Release artifact manifest: cleartext disabled; LAN artifact development-only | | | | | | | |

Result values: `Pass` / `Fail` / `Blocked (reason)`.

## Sign-off

- Performed by: ____________________  Date: ____________
- Device set used: __________________ (models + Android versions)
- Release record updated outside the repository (§7): ____________________
- Pharmacy owner acceptance of the release (§7): ____________________  Date: ____________
