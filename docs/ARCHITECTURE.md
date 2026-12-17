# Architecture baseline

## Stack
React + TypeScript + Vite; Tailwind CSS and shadcn/ui as needed, not a large custom design system. Supabase PostgreSQL + Auth + JS SDK. Cloudflare Pages for the eventual static PWA. Vitest for application unit tests, Playwright for E2E. Public Git repository with synthetic examples only. No separate custom API server by default. Free-tier target, not a guaranteed operating cost or SLA.

## Data
- accounts: id, name, notes, timestamps, archive state.
- products: id, account_id, name, notes, timestamps, archive state; account/name uniqueness as appropriate.
- glossary_entries: id, account_id, nullable product_id, source_locale, target_locale, source, target, notes, revision, timestamps, archive state.
- entry_history: entry_id, prior/new values or snapshots, operation, changed_at, actor ID where known; transactional history.
- provisioned_members: authenticated user ID and active status, managed outside V1 UI. No role differentiation in V1. RLS membership checks must not allow members to grant themselves or others access. Avoid recursive RLS policies; tightly scope any security-definer functions.

Use composite FK to ensure product belongs to account. General is NULL and never a fake All record. Normalize NFC and trim for duplicate identity, preserve display values. Use a database-enforced null-safe unique active identity; ensure migration works with target PostgreSQL. Mutations check revision in the same transaction and reject stale edits. History and restore are transactional. Prevent archiving account/product with active dependents; handle concurrent writes. All active members can read/edit the same dataset; membership provisioning is admin-only. Future V2 permissions are not implemented now.

## UI and data flow
Account list → product selector (All default) → language pair → search → table → edit/import/export. General and product-specific rows remain visible with distinct scope. Read/write via Supabase SDK under RLS; use explicit error/loading states and revision conflicts. No offline glossary cache, no silent local-only fallback. Keep source/target locale-aware search and preserve RTL text. Export from complete selected scope rather than a paginated subset. Shared exporter data model and format-specific adapters, added incrementally.

## Deployment and data protection
Local synthetic test data only until hosting approval. Versioned SQL migrations and reproducible setup. Vite public configuration may contain project URL and publishable/anon key, never privileged keys. Use HTTPS and invite-only provisioning; deny uninvited authenticated users. Document backup/restore, revocation, and free-tier constraints. PWA caches static application shell only, not private responses. Production requires verification, not just successful build.

## Shared platform contract (required for V1)

One React/TypeScript build serves the browser and installed PWA on Windows 10/11 and macOS. Target supported Chrome and Edge on both platforms and Safari where available. No native wrappers (including Electron or Tauri), per-OS builds or hardcoded paths. Use portable npm commands. The test harness uses disposable PostgreSQL 17. By default it resolves platform binaries via npm. Windows CI uses the installed PostgreSQL 17 tools to start a private temporary data directory on loopback.

Use keyboard events for Ctrl (Windows) and Cmd (macOS), accessible controls and explicit clipboard gestures with manual fallback. Use the browser file input and drop events for the same File-based import path in M2. Generate exports from bytes via Blob and download links. Avoid mandatory browser-specific filesystem APIs. Restrict M3 PWA caching to static assets. Verify installation and updates on both systems. Playwright Chromium and WebKit runs plus a documented real-platform matrix are release gates. See PRODUCT_SPEC.md for acceptance tests.

## M1 implementation

- Email/password sessions live in SDK memory. Only selection IDs and locales are stored across sessions, keyed by user ID. POST requests use no-store. Signing out unmounts the workspace. No service worker or offline persistence.
- The invoker RPC glossary_snapshot reads one consistent account/pair snapshot under RLS. All products for the account are included for conflict detection. Scope, search, sorting and progressive display are local. Export requests a new snapshot and ignores table limits and search. The global revision covers archives, catalog changes and changes outside the current selection.
- Clients have read-only table privileges with membership policies and no direct membership access. The write RPC forwards to a narrowly granted, schema-qualified security-definer function in an unexposed schema. It verifies membership, serializes short writes on the glossary_state singleton, rejects stale row revisions and records term snapshots atomically. This trades write throughput for simple parent/child consistency. Keep the default READ COMMITTED isolation. Reassess if the pilot outgrows single-pair in-memory reads or serialized writes.
- Active identity uses null-safe uniqueness over scope, locales and SHA-256 keys of trimmed NFC text, avoiding oversized index entries for long notes. ICU case conversion compares alternatives. Every conflicting translation requires explicit review against the locked workspace revision. Overlapping entries with distinct targets cannot both have blank notes. This applies to edits and restores too. The UI never persists an offline mutation.

## M2 data management

The second migration exposes an invoker batch wrapper and a read-only records RPC. Both require active membership. The batch implementation runs in the existing private schema with a fixed empty search path and explicit grants. It locks glossary_state, checks the preview revision, restricts the account and language pair, then calls the original mutation function for each row in one transaction. Moves use database text and change only the product in the same account. Conflicts require a current review marker. Exceptions roll back all changes, counters and history. Record queries run under RLS. No client table-write privileges were added.

Migration 004 shares one private mutation implementation between single and batch callers. Only the owner can pass the list of pending moves. The public RPCs and authenticated grants remain unchanged. Moves compare each final position with stationary and already placed rows. Each pair is checked when the second arrives. The transaction rolls back on any error. A partial index filters active candidates by account, locale pair and SHA-256 of the locale-folded source. Full folded equality and product overlap still decide conflicts. Check constraints validate all stored fields including archived rows. See the [upgrade procedure](M2_REV2_REMEDIATION_REPORT.md#upgrade-procedure).

File parsing stays in the browser. A shared grid feeds mapping, validation, preview and explicit confirmation. Spreadsheet parsing uses a short-lived worker. Excel and PDF writers load on demand. A fresh snapshot feeds the existing filename helper and selected or complete export. File sizes and profile constraints are in [FORMATS.md](FORMATS.md). The [backup drill](BACKUP_RESTORE.md) uses command-line tools outside the frontend.

## Continuous integration

The quality workflow runs Node 24 with the lockfile on Ubuntu, Windows and macOS. Each job runs actual database integration and restore tests. The Playwright preview uses a synthetic loopback URL and intercepts Supabase HTTP requests. RPC calls run real SQL in isolated clusters. The tests do not contact production. The standalone smoke file also runs in the full matrix. Layout checks measure geometry at fixed widths and preserve platform font differences. Reviewers inspect rendered screenshots separately.

Read-only verification and npm auditing are separate from CodeQL analysis. Only CodeQL receives security event upload permission. It analyzes source without running the project build. Action pins, failure artifact limits, advisory coverage and operator checks are documented in the [CI report](CI_QUALITY_GATE_REPORT.md). No deployment workflow is configured.
