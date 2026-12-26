# Performance pipeline: auth boot, code splitting, fonts and caching

Measured target: the unauthenticated `/app/dashboard` trip, which ends on
`/app/login` (Lighthouse desktop baseline: **88 / 100**, FCP 0.7 s, LCP 2.2 s,
TBT 0 ms, CLS 0.079).

Everything below is served by the Node platform runtime
(`server/src/platform/runtime/web-server.js`). **This repository does not track a
`Caddyfile`** — see [Deployment](#deployment) for the restart command and for the
header policy to mirror if a reverse proxy is ever put in front of it.

---

## 1. Auth boot: one session read, one document

| Before | After |
| --- | --- |
| `login()` called `location.replace('/app/login?returnTo=…')`, which threw the document away: bundles, `GET /api/v1/auth/session` (×2), `Cairo-Variable.ttf` (aborted, `statusCode: -1`) and `/icons.svg` (×4, `no-store`) were fetched again (~921 ms wasted). | `login()` calls `navigateClient()` (`web/src/lib/navigation.ts`); the root renderer in `web/src/main.tsx` swaps the staff shell for the access screen with `history.replaceState` and keeps `returnTo`. `location.replace` remains the fallback when no renderer is mounted. |
| The session was read by the guard and again by the login screen. | `web/src/lib/session-store.ts` is the single owner of `GET /api/v1/auth/session`: it shares in-flight reads, reuses the settled answer for 30 s, is invalidated by every platform mutation (`pharmacy:platform-mutated`, cross-tab storage key) and by `login()`/`logout()`, and is bypassed by security re-checks via `currentSession({ fresh: true })`. |
| The server always answered `/app/*` with the SPA shell. | `web-server.js` answers signed-out staff navigation with a documented `302 → /app/login?returnTo=…` before any asset is sent. `/app/login`, `/app/enroll`, `/app/register`, `/app/store`, `/app/care`, `/app/help` stay public; `/api/*` and fingerprinted assets are never redirected. |

Guarantees covered by tests:

- `web/test/session-store.test.ts` — one request per boot, re-read after invalidation,
  never cached for `{ fresh: true }`, failed reads are not cached.
- `web/test/auth-redirect.test.ts` — client-side transition, `returnTo` preserved
  (including dispatch query strings), no reload when the guard fires twice.
- `server/test/platform-web-server.test.js` — early `302` with `returnTo` for every
  staff route, `200` for public routes, accepted `__Host-pharmacy_session` cookie.

## 2. Route-level code splitting

`web/src/main.tsx` is now a ~7 kB bootstrapper. Each route root is a dynamic
import, so a screen only downloads its own modules and styles:

```
main.tsx (entry)                     style.css + components.css + boot.css
├─ access/Access.tsx                 access.css                     (login)
├─ app/App.tsx        (staff shell)  ui/shell, account, notifications, dashboard.ts
│   ├─ settings/Settings, support/Support, care/Care, books/Books,
│   ├─ reports/ReportsScreen, pos/Pos, purchasing/Supply, dispatch/Dispatch,
│   ├─ team/Team, directory/Directory, inventory/InventoryPage,
│   └─ catalog/Catalog, management/{Categories,Entities,Publishing}
├─ store/Store, care/Care, support/Support, ui/CustomerDock, management/EntityPortal
└─ lib/platform-api.ts               shared same-origin client (no dashboard import)
```

- The access screen imports `api` from `lib/platform-api.ts`, not from
  `dashboard.ts`, so the dashboard loader, the summary cache and the management
  screens never enter the login chunk.
- Every lazily loaded staff screen sits inside one `<Suspense>` boundary in
  `app/App.tsx`; the fallback is a `Notice`, never a blank frame.
- `management.css` moved from the entry into the management modules that use it.
- `build.cssCodeSplit` stays at its Vite default (`true`); CSS of a dynamic chunk
  is awaited by the preload helper before the chunk renders, so no flash of
  unstyled login form.
- `manualChunks` isolates third-party code only: `vendor-react` (react, react-dom,
  scheduler), `vendor-validation` (zod), `platform` (shared
  `server/public/platform-session.js`). Route modules are left to Rollup so no
  circular chunk dependencies are introduced.

## 3. Cairo font

`Cairo-Variable.ttf` (586 kB) → `Cairo-Variable.woff2` (**116 kB**, −80%),
variable `wght` 200–1000 and `slnt` axes preserved, Arabic shaping features kept.

```bash
python3 -m pip install --user fonttools brotli
python3 -m fontTools.subset server/public/Cairo-Variable.ttf \
  --unicodes="U+0020-007E,U+00A0-00FF,U+0600-06FF,U+0750-077F,U+08A0-08FF,\
U+200C-200F,U+2010-2027,U+2030-205E,U+20AA-20CF,U+FB50-FDFF,U+FE70-FEFF,U+FEFF" \
  --layout-features='*' --flavor=woff2 --no-hinting --desubroutinize \
  --output-file=server/public/Cairo-Variable.woff2
```

`server/public/design-tokens.css` now declares:

- `Cairo` — woff2 first, TTF only as a last-resort source;
  `font-display: swap`.
- `Cairo Fallback` — metric-matched local face (`size-adjust: 98%`,
  `ascent-override: 130.3%`, `descent-override: 57.1%`, `line-gap-override: 0%`,
  derived from the font's `unitsPerEm` 1000 / `hhea` 1303 / -571) placed directly
  after `Cairo` in `--font-sans`, so the swap does not reflow text.
- `web/index.html` preloads `/Cairo-Variable.woff2` (`as="font"`,
  `type="font/woff2"`, `crossorigin`).

## 4. Layout shift on the login screen

`CLS 0.079`, of which 0.057 was `main.access > div.ac-frame` moving and 0.021 a
transient `.ui-notice`.

- `web/src/boot.css` renders the static document placeholder *and* the React
  fallback (`web/src/ui/boot.tsx`) with the same box as the access card:
  `--auth-card-block-size: 36rem` (29rem at ≤740 px / ≤500 px height).
- `.ac-frame` reserves the same height (`access.css`), so the short "checking the
  session" pane no longer grows the centred card when the form appears.
- The Suspense fallback for the access route is the boot card, not a `Notice`
  (which used to mount and unmount a `.ui-notice` and shift the frame).
- The placeholder also carries `message`, the class every not-yet-ready screen
  uses, so a document that already has content in `#root` but has not mounted
  its screen still reports itself as loading to assistive technology and to the
  browser acceptance suites. `boot.css` cancels the `.message` centering margin
  so the marker never moves the reserved box.

## 5. Cache and compression policy

| Resource | Header |
| --- | --- |
| `index.html` / any document | `Cache-Control: no-cache, no-store, must-revalidate` |
| `/app/index-<hash>.{js,css,…}` | `Cache-Control: public, max-age=31536000, immutable` |
| fonts (`.woff2`, `.ttf`), `/icons.svg`, `/pharmacy.svg`, images | `Cache-Control: public, max-age=604800, stale-while-revalidate=86400` |
| `/api/v1/*` | upstream `no-store` (unchanged) |

- Text assets ≥ 860 bytes are compressed once per file and encoding
  (`brotli` q9, otherwise `gzip` 9) with `Vary: Accept-Encoding`; the entry
  stylesheet drops from 43.5 kB to **8.8 kB** on the wire.
- `/icons.svg` had been served `no-store`, which is why the sprite was fetched
  four times per boot; it is now a week-long cache hit.

## 6. Recorded sizes

`web`, production build (`npm run build`), gzip where noted.

| Asset | Before | After |
| --- | --- | --- |
| Entry JS (`index-*.js`) | 312.30 kB (87.7% unused on login) | **7.57 kB** |
| React vendor (`vendor-react`) | 218.38 kB | 218.38 kB (unchanged, unavoidable) |
| Validation (`vendor-validation`, zod) | 111.78 kB shared with the dashboard loader | 95.36 kB (auth contracts only) |
| Platform helpers (`platform`) | 7.72 kB | 7.73 kB |
| Shared API client + errors | inside the entry | 6.97 kB |
| Access chunk (`access/Access.tsx`) | part of the entry | **14.76 kB** + 4.21 kB CSS |
| Total JS on `/app/login` | ≈ 650 kB | **351.4 kB** (108.4 kB gzip) |
| Entry CSS | 189.28 kB (97.35% unused on login) | **43.53 kB** (8.8 kB brotli on the wire) |
| Total CSS on `/app/login` | 189.28 kB | **47.74 kB** (10.6 kB gzip) |
| Cairo font | 586 kB TTF | **116.7 kB WOFF2** (−80%) |

Remaining budget note: `vendor-validation` (zod) is still part of the login
transfer because the auth screens validate the shared API contract schemas
(`web/src/contracts/auth.ts`, `web/src/access/model.ts`). Replacing those
schemas would change API-contract behaviour, which is out of scope for this
performance work.

## 7. Verification

```bash
cd web && npm run typecheck && npm run build && npx vitest run --environment jsdom
cd ../server && node --test        # includes the web-server cache/redirect suite
```

Manual check of the unauthenticated flow against a running platform server:

```bash
curl -sI http://127.0.0.1:3210/app/dashboard        # 302 → /app/login?returnTo=%2Fapp%2Fdashboard
curl -sI http://127.0.0.1:3210/app/login            # 200, no-store
curl -sI http://127.0.0.1:3210/icons.svg            # 200, max-age=604800
curl -sI -H 'Accept-Encoding: br' http://127.0.0.1:3210/app/index-<hash>.css   # content-encoding: br
```

In the browser devtools network panel the login screen must show **one**
`/api/v1/auth/session`, **no** document reload (`navigation` type stays `navigate`),
one `Cairo-Variable.woff2` request, and a single cached `/icons.svg`.

## Deployment

The web tier is the Node server started by `server/start-platform.mjs`
(`npm start` in `server/`); there is no Caddy configuration in this repository,
so no `caddy reload` is required. Reload the new headers and compression by
restarting the web process:

```bash
cd server && npm start          # dev/loopback: http://127.0.0.1:3210
# production: systemctl restart modern-pharmacy-web   (or your supervisor's equivalent)
```

If a reverse proxy is added later, mirror the policies above — for example:

```caddyfile
encode zstd gzip

@appAssets path /app/index-*
header @appAssets Cache-Control "public, max-age=31536000, immutable"

@longLived path /icons.svg /pharmacy.svg /Cairo-Variable.woff2 /*.woff2
header @longLived Cache-Control "public, max-age=604800, stale-while-revalidate=86400"

@documents path /app/* /
header @documents Cache-Control "no-cache, no-store, must-revalidate"
```

Run `caddy reload --config /etc/caddy/Caddyfile` (or `caddy adapt`) after adding
such a file; the Node server already sends these headers itself, so the proxy
only needs to pass them through.
