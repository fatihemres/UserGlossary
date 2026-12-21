# M3C-01 Implementation Report — Add Term Destination Account Selector

21 December 2026 · Branch `feat/m3c-01-add-term-account-selector` → `main` (base `8715fda41f6633e1d20607ea963cd0969acc3247`)

V1 feature scope is frozen. This change implements only **M3C-01** with zero new dependencies, zero migration edits, and zero unrelated modifications. Only synthetic test data was used. Production remains unauthorized.

## Summary of Changes

- **[src/Editor.tsx](../src/Editor.tsx):**
  - Added an **Account** `<select>` directly above **Scope** in the **Add term** dialog (`kind === 'term' && !row`), defaulted to the currently selected workspace account (`scope.accountId`). **Edit term** remains unchanged and does not render an Account selector.
  - Added `switchAccount(nextAccountId)` to change the destination account without closing the dialog:
    - Updates `term.accountId` and immediately resets **Scope** (`term.productId`) to **General** (`null`).
    - Preserves **Source**, **Target**, and **Notes** inputs verbatim (including Unicode, Turkish, and Arabic RTL text).
    - Refreshes destination products, entries, and revision via `read({ accountId: nextAccountId, productId: null, sourceLocale: scope.sourceLocale, targetLocale: scope.targetLocale })` (or uses the current live `data` prop directly when switching back to `scope.accountId`).
    - Guards against out-of-order responses and unmount races with a monotonic request counter (`accountRequest`).
    - Rejects silent fallback if a destination account was archived remotely (`next.accountId !== nextAccountId`), disabling **Scope** and **Add term** until closed and refreshed.
    - Disables account switching and saving when offline (`!online || !navigator.onLine`) while preserving the open draft.
  - Updated duplicate/conflict validation (`assess(activeEntries, candidate)`), warning product labels (`productName(activeProducts, t.productId)`), `reviewedRevision` (`activeRevision`), and `write('term', 'create', item)` to operate strictly against the selected destination account.
- **[tests/e2e/app.spec.mjs](../tests/e2e/app.spec.mjs):**
  - Added `M3C-01` Chromium + WebKit E2E regression test verifying: default account selection, Account visually above Scope, absence of Account selector in Edit term, keyboard focus, verbatim preservation of Source/Target/multilingual+RTL Notes on account switch, Scope reset to General, destination product refresh, destination conflict review & persistence in PostgreSQL, destination duplicate blocking, switching back to the original account, saving into a destination product, remote-archived destination rejection, offline disabling with draft preservation, and zero horizontal overflow across desktop (`1280×900` Light/Dark), tablet (`820×900`), and narrow (`390×844`) viewports.
- **[docs/CHANGELOG.md](CHANGELOG.md):**
  - Documented the M3C-01 change.

## Security & Architecture Preservation

- No changes to `supabase/migrations/001`–`006`, RLS policies, RPC definitions, CSP headers, service worker, or `package.json` / `package-lock.json`.
- Account-switch reads use the existing authenticated `read()` helper (`public.glossary_snapshot`), preserving `cache: 'no-store'`, `401`/`403` and `42501`/`PGRST301..303` `access-denied` handling, and server-side membership enforcement.
- Server-side write invariants (`public.glossary_write`, revision conflict review, duplicate prevention, active parent verification) remain authoritative.

## Local Verification (`AGENTS.md` Gates — 112/112 Automated Cases Passed)

Host: macOS `27.2.1` (`arm64`), Node.js `v24.21.0`, npm `11.19.0`, disposable PostgreSQL `17.12`, PostgreSQL `17.12` `pg_dump`/`pg_restore`/`psql`, Playwright Chromium & WebKit. Synthetic fixtures only.

| Command | Exit | Result |
|---|---:|---|
| `npm run lint` | `0` | Clean (0 errors, 0 warnings) |
| `npm run typecheck` | `0` | Clean (`tsc --noEmit`) |
| `npm test` | `0` | 46/46 (7 Node starter + 39 Vitest unit tests) |
| `npm run test:db` | `0` | 21/21 PostgreSQL 17.12 integration tests in 3.39s |
| `npm run test:backup` | `0` | 1/1 logical backup & restore verification in 1.41s |
| `npm run test:smoke` | `0` | 2/2 (Chromium + WebKit production build smoke tests) in 11.1s |
| `npm run test:e2e` (includes `smoke.spec.mjs` and new `M3C-01`) | `0` | 44/44 (22 Chromium + 22 WebKit) in 1.7m |
| `npm run build` | `0` | Production build succeeded in 273ms |

## Rendered Visual Inspection

Visually inspected all 8 generated screenshots of the **Add term** dialog (`Account` above `Scope`, destination warning box, multilingual + Arabic RTL notes) across Chromium and WebKit:

- **Desktop (`1280×900`, Light & Dark themes):** Clean alignment, consistent select heights/borders/typography between `Account` and `Scope`, readable contrast in both themes, clear focus outline, zero clipping or overflow.
- **Tablet (`820×900`, Light theme):** Centered modal, zero horizontal overflow (`docOverflow: false`, `dlgOverflow: false`).
- **Narrow (`390×844`, Light theme):** Full dialog fits cleanly within viewport width, `Account` remains cleanly stacked above `Scope`, multilingual/RTL notes wrap cleanly, action footer remains aligned with zero horizontal overflow.

## Remaining Release Gates & Limitations

- Local Chromium and WebKit engine runs do not qualify native Windows 10/11, branded Chrome/Edge/Safari browsers, real OS clipboard behavior, hosted production deployment, or installed PWA lifecycle.
- Per [AGENTS.md](../AGENTS.md#permanent-ci-handoff-policy), GitHub Actions CI is triggered by publishing this PR and verified separately by the Technical PM before merge.
