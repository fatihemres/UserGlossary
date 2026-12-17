# User Glossary · M1 Rev1 review

17 December 2026 · All three requested revisions passed local verification. M1 remains at the review gate.

## M1-001 · Markdown product context

The Markdown generator keeps account guidance in both views. All includes nonblank notes for every active product in the account snapshot, even when that product has no entry in the current pair. Product guidance is general to the product. A selected export includes only that product’s guidance alongside account notes. Product names and notes use the same escaping as other glossary text.

The usage section confines terms and notes to their named product and asks for context before choosing between conflicting translations. Both alternatives remain in the All table. Regression coverage checks Turkish, Greek and Arabic text, punctuation, escaped HTML, line breaks, blank notes, product isolation and alternative retention.

## M1-002 · Reusable export filenames

All adapters can call `exportFilename(account, productOrNull, sourceLocale, targetLocale, extension)` from `src/domain/exportFilename.ts`. Pass full validated locales and the adapter’s extension without a dot. The reproduced scopes now yield these filenames.

| Account | Filter | Filename |
| --- | --- | --- |
| Uber Eats | All | `Uber_Eats__ALL__01b8d6134b415d4f_USER_GLOSSARY_en-US_tr-TR.md` |
| Uber | Eats | `Uber__PRODUCT-Eats__47d40298f30758ba_USER_GLOSSARY_en-US_tr-TR.md` |

The readable labels use NFC, replace unsafe character runs with underscores and stop at 72 UTF-8 bytes each without splitting a code point. The 16 lowercase hexadecimal digits are a 64-bit FNV-1a checksum of the UTF-8 JSON tuple of original names, with null for All. The tuple preserves boundaries, case and original Unicode sequences before any display transformation. Revisions, timestamps and content changes do not affect the filename. A rename changes the tag. Equal named scopes intentionally share a stem across adapters.

This dependency-free checksum reduces accidental collisions. A finite checksum cannot guarantee uniqueness. Tests cover the reported collision, ambiguous boundaries, case folding, NFC equivalents, punctuation, truncation, full locales and consistent stems across extensions.

## M1-003 · Online export

Going offline dismisses the export and clears manual copy fallback text. A disconnect counter prevents an earlier snapshot request or delayed clipboard rejection from reviving the old export after reconnection. Copy and download also check browser connectivity at invocation. A new Export click requests a fresh snapshot. The browser test changes the glossary through another member while offline and verifies the new request and updated count. Connectivity detection depends on browser network events. Already completed downloads and clipboard writes cannot be revoked.

## Verification

| Command | Local result |
| --- | --- |
| `npm run lint` | Passed after moving a duplicate generated preview directory named `test-results 2` into scratch storage. No lint rules changed. |
| `npm run typecheck` | Passed |
| `npm test` | 16 passed, including 7 Node starter tests and 9 Vitest cases |
| `npm run test:db` | 8 passed on disposable PostgreSQL 17 |
| `UG_SCREENSHOTS=1 npm run test:e2e` | 4 Chromium and 4 WebKit scenarios passed in 12.5 seconds. The environment flag refreshed the [export screenshot](screenshots/export.png). Use `npm run test:e2e` on either platform to run without updating screenshots. |
| `npm run build` | TypeScript and Vite production build passed |

**32 tests passed.** The existing test harness uses synthetic data, real PostgreSQL functions and simulated Supabase Auth and HTTP transport. Browser checks ran on macOS. Live Supabase, real OS clipboard permissions, Windows and branded browsers remain unverified. No external provisioning, deployment or M2 work occurred.

## Change inventory and handoff

- Application changes are limited to `src/domain/markdown.ts`, new `src/domain/exportFilename.ts` and `src/Workspace.tsx`.
- Regression coverage is in `tests/unit/markdown.test.ts`, new `tests/unit/exportFilename.test.ts` and `tests/e2e/app.spec.mjs`. Existing filename expectations now use the Rev1 convention.
- Updated README, product specification, roadmap, changelog, original report cross-reference and export screenshot. Architecture, plain CSS, schema, dependencies and lockfile are unchanged.

Review `User_Glossary_M1_Rev1.zip` against M1-001 through M1-003. No configuration changes or migrations are needed for Rev1. Awaiting M1 approval.
