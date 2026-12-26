# User Glossary V2.2 — Security Hardening Guide & Qualification Runbook

**Target Release:** V2.2.0 (Security Hardening)  
**Baseline:** `v2.1.0` (`91f1b8602f517e560462cd818d2edbc1474ced0e`)  
**Status:** Ready for Independent Review & Staging Qualification (Production untouched at `v2.1.0`)

---

## 1. Authentication Hardening & Cloudflare Turnstile (Managed Mode)

### Preserved Guarantees
- **Password policy unchanged:** Minimum 6 Unicode code points, maximum 72 UTF-8 bytes, no mandatory character classes (`src/domain/permissions.ts`, `supabase/functions/admin-users/index.ts`, `tests/admin-runtime.mjs`).
- **Zero disruption to existing accounts:** Existing users, password hashes, memberships, active sessions, and audit history remain untouched.
- **V2.0.1 session lifecycle preserved:** Mandatory first-login and post-reset password changes still discard the pre-change session locally (`signOut({ scope: 'local' })`) before establishing a fresh authenticated session, with clean manual sign-in fallback (`Password updated. Sign in with your new password.`).

### Cloudflare Turnstile Integration
- **Implementation:** Zero-dependency Managed Mode integration (`src/TurnstileWidget.tsx`, `src/domain/security.ts`) configured solely via public build-time environment variable `VITE_TURNSTILE_SITE_KEY` (separate public site keys for staging and production; omitted in local dev without Cloudflare credentials).
- **Secret & placeholder isolation:** `vite.config.ts` rejects any `VITE_*SECRET*` or `VITE_*SERVICE_ROLE*` environment variable at build time and validates `VITE_TURNSTILE_SITE_KEY` syntax, rejecting placeholders including the exact `.env.example` placeholder (`0x4AAAAAAA_PUBLIC_SITE_KEY`). Turnstile Secret Keys live **exclusively** in Supabase Auth (`Authentication → Bot and Abuse Protection`) and must never appear in source control, frontend bundles, `.env.local`, logs, or chat.
- **Bounded script loading & late-response isolation:** `loadTurnstileScript()` bounds Cloudflare's explicit-render script load with a 10-second timeout (`TURNSTILE_SCRIPT_LOAD_TIMEOUT_MS`), cancels in-flight loads cleanly via `AbortController` on unmount/offline/retry/resize, removes failed or canceled `<script>` tags with handlers detached, ignores any late responses from canceled attempts, and exposes an accessible **Retry verification** recovery button.
- **Token lifecycle & privacy:**
  - Tokens stay strictly in React memory (`useState` + live ref), never written to `localStorage`, `sessionStorage`, `IndexedDB`, cookies, URLs, or `Cache Storage`.
  - Tokens are single-use: cleared immediately upon consumption, unmount, expiry (`expired-callback`), timeout (`timeout-callback`), or failure (`error-callback`).
  - Failed sign-in attempts automatically reset the widget so consumed tokens are never replayed.
  - Responsive & theme-aware: syncs automatically with Light/Dark theme (`data-theme`), uses `ResizeObserver` on the actual `.turnstile-slot` container (plus `resize`/`orientationchange` listeners) to select `compact` (`150 × 140 px`) when container width is `< 300 px` and `flexible` (`>= 300 px × 65 px`) otherwise without clipping or losing form drafts, and provides an explicit **Retry verification** action on expiry/error/load timeout.
- **Fresh authentication after mandatory password change (`PasswordChangeGate`):**
  - Because Supabase native CAPTCHA protection requires a fresh, unused Turnstile token on every `signInWithPassword` call, `PasswordChangeGate` mounts its own Turnstile widget (`action: 'password_change_reauth'`) when `VITE_TURNSTILE_SITE_KEY` is configured.
  - Submission runs in two explicit phases: Phase 1 calls `completePasswordChange` (`/functions/v1/admin-users`), which does **not** consume the Turnstile token — if Phase 1 fails while the token is still valid, the unused token and form inputs are preserved for immediate retry (resetting only if the token expired/failed while Phase 1 was in flight).
  - After Phase 1 succeeds, Phase 2 reads the **live** token ref (never a stale pre-await closure) and clears it from memory before calling `onCompleted`. If the token expired while Phase 1 was in flight, Phase 2 passes `null` so an expired token is never sent to GoTrue and the app falls back cleanly to manual Sign-In (`Password updated. Sign in with your new password.`) with a fresh Turnstile widget. When the live token is valid, V2.0.1 automatic fresh sign-in succeeds seamlessly; if GoTrue rejects the consumed token, local state clears cleanly and falls back to manual Sign-In.

### Authentication Rate Limits Review (Supabase Free Tier)
- **Built-in Supabase Auth protections:**
  - Public signup disabled (`disable_signup = true`) and anonymous sign-in disabled (`anonymous_users_enabled = false`) in both staging and production.
  - Supabase Auth applies platform rate limits on token issuance (`/auth/v1/token`) and refresh endpoints, and returns HTTP `429` (`over_request_rate_limit`) when exceeded.
  - `classifySignInError()` in `src/domain/security.ts` maps `429` responses to `"Too many sign-in attempts. Wait a moment and try again."` and CAPTCHA rejections to `"Security verification failed or expired. Complete the check again."`, while keeping all credential errors generic (`"Sign-in failed. Check your credentials and connection."`) to prevent email enumeration.
- **Layered defense with Managed Mode Turnstile:** Because User Glossary is invite-only without public signup, pairing Supabase Auth's native token rate limits with Cloudflare Turnstile Managed Mode blocks automated credential stuffing before password verification executes, with zero paid tiers required.
- **Recommended dashboard verification during activation:** Confirm in Supabase Dashboard (`Authentication → Rate Limits`) that token/sign-in and refresh limits remain enabled at safe non-zero defaults and have not been widened or disabled.

---

## 2. Authorization — Effective Role & Permission Matrix and Database Security Review

### Effective Role & Permission Matrix (Preserved Unchanged)

All permissions are enforced server-side in PostgreSQL RLS policies, `glossary_private` `SECURITY DEFINER` helpers, V2 RPCs, and the `admin-users` Edge Function. Overlapping scope grants combine by deterministic union; product-specific write grants never expand to account-wide `All` (`product_id IS NULL`).

| Capability / Permission Key | Admin | Project Manager (Default) | Translator (Default within Assigned Scope) | Configurable Override? |
| --- | --- | --- | --- | --- |
| User Administration (`Users`, `Administrator Log`) | Allowed | Denied | Denied | **Admin-only (locked)** |
| Terminology Log (`#/admin/terminology-audit`) | Allowed | Denied | Denied | **Admin-only (locked)** |
| Permanent deletion (`permanent_delete`) | Allowed (with explicit confirmation) | Denied | Denied | **Admin-only (locked)** |
| `viewGlossary` | All accounts/scopes | All accounts/scopes | Assigned scopes only | Per-scope (Translator) / global (PM) |
| `exportGlossary` | All scopes | All scopes | Assigned scopes only | Yes |
| `createUserEntry` | Allowed | Allowed | Allowed (assigned scopes) | Yes |
| `editOwnEntry` | Allowed | Allowed | Allowed (own User Glossary entries) | Yes |
| `editOtherEntry` | Allowed | Allowed | Denied | Yes |
| `createCustomerEntry` | Allowed | Allowed | Denied | Yes |
| `editCustomerEntry` | Allowed | Allowed | Denied | Yes |
| `softDeleteOwnEntry` | Allowed (archive) | Allowed (archive) | Denied | Yes |
| `softDeleteOtherEntry` | Allowed (archive) | Allowed (archive) | Denied | Yes |
| `restoreArchivedEntry` | Allowed | Allowed | Denied | Yes |
| `importUserGlossary` | Allowed | Allowed | Denied | Yes |
| `importCustomerGlossary` | Allowed | Allowed | Denied | Yes |
| `mergeCustomerGlossary` | Allowed | Allowed | Denied | Yes |
| `manageAccounts` (global) | Allowed | Allowed | Denied | Global override (non-Admin) |
| `manageCategories` (global) | Allowed | Allowed | Denied | Global override (non-Admin) |
| `manageProducts` | All accounts | All accounts | Denied | Global or All-products scope grant |
| `manageLanguagePairs` | All scopes | All scopes | Denied | Global or matching scope grant |

### PostgreSQL RLS, RPC Grants & Privileged Functions Audit (`001`–`015`)

Verified directly against PostgreSQL 17 with migrations `001`–`015` applied (zero database changes applied in V2.2):

- **Table RLS & Grants (`11/11` public tables):**
  - All 11 tables (`accounts`, `admin_audit_log`, `categories`, `entry_history`, `glossary_entries`, `glossary_state`, `language_pairs`, `member_grants`, `products`, `provisioned_members`, `terminology_audit_log`) have `rowsecurity = true`.
  - Zero `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` privileges exist for `PUBLIC`, `anon`, or `authenticated` on any table.
  - `provisioned_members` and `member_grants` have **zero** grants to `PUBLIC`, `anon`, and `authenticated` (read-only `SELECT` granted exclusively to `service_role` in migration `013`).
  - `admin_audit_log` and `terminology_audit_log` enforce `admin_read` RLS (`caller_role() = 'admin'`) and immutable `BEFORE UPDATE OR DELETE` triggers (`guard_immutable_audit`).
- **Functions & `SECURITY DEFINER` Inventory (`64` functions across `public` and `glossary_private`):**
  - `64/64` functions enforce `SET search_path = ''` (`0` mutable `search_path` functions).
  - `0/64` functions are executable by `PUBLIC` or `anon`.
  - All administrative functions (`admin_upsert_member_v2`, `admin_set_status`, `admin_mark_password_reset`, `complete_password_change`, `revoke_user_sessions`) are revoked from `PUBLIC`, `anon`, and `authenticated` (reachable exclusively via `service_role` in `admin-users`).
  - Read-only helpers granted to `authenticated` for `SECURITY INVOKER` RLS policies (`actor_display_name`, `member_display_names`, `caller_grants_for_read`, `is_member`, `caller_role`, `can_read_*`, `has_*_permission`) enforce `glossary_private.is_member()` and never expose user emails.
  - `FORCE ROW LEVEL SECURITY` is intentionally `false` on `public` tables because `SECURITY DEFINER` mutation helpers owned by `postgres` must bypass RLS to enforce atomic auditing, locking, and cross-table invariants.

### Proposed Database & Permission Hardening for Product Owner Approval (NOT Applied in V2.2)

Per V2.2 constraints, no database migrations or permission changes were made in this PR. The following optional hardening migrations are submitted for Product Owner review and separate approval:

1. **`AUTHZ-P1` — Revoke direct `authenticated` `SELECT` on `admin_audit_log` and `terminology_audit_log`:** Both tables are already queried exclusively through `SECURITY DEFINER` paginated RPCs (`glossary_admin_access_audit_v2`, `glossary_admin_audit_page_v2`, `glossary_admin_audit_batch_v2`, `glossary_admin_audit_v2`). Revoking direct table `SELECT` prevents unpaginated direct PostgREST reads even by Admin JWTs.
2. **`AUTHZ-P2` — Advance `tokens_valid_after = now()` inside `glossary_private.complete_password_change()`:** Currently `tokens_valid_after` starts at epoch (`1970-01-01`) for newly created users until a password reset or suspension occurs, so `jwt_not_revoked()` short-circuits `true` on initial first-login password changes even though GoTrue deleted the old session. Advancing `tokens_valid_after = now()` and invoking `revoke_user_sessions()` on first-login password change ensures immediate rejection of pre-change JWT replay for brand-new users identically to post-reset and post-suspension flows.
3. **`AUTHZ-P3` — Drop legacy V1 RPC stubs (`glossary_snapshot`, `glossary_write`, `glossary_batch`, `glossary_records`):** Currently retained solely to return `"Client upgrade required"` to V1 clients; safe to drop once V1 clients are permanently retired.
4. **`AUTHZ-P4` — Prune superseded internal `glossary_private` overloads (`apply_change`..`apply_change_v4`, `admin_upsert_member` v1):** Already revoked from all client roles; pruning reduces schema surface in a future maintenance migration.

---

## 3. API & Operational Logging Hardening (`admin-users`)

Implemented in `supabase/functions/admin-users/index.ts` and mirrored in `tests/admin-runtime.mjs`:

- **Media type & payload size limits:**
  - Requires `Content-Type: application/json` (`415 unsupported_media_type` otherwise).
  - Enforces a strict `64 KiB` (`65,536` bytes) request body limit via both `Content-Length` pre-check and streaming UTF-8 byte counting (`413 payload_too_large`), blocking oversized payloads before GoTrue/database work.
- **Strict request validation:**
  - Rejects non-object JSON bodies, unknown actions, and unexpected top-level or grant fields (`ACTION_ALLOWED_KEYS`, `ALLOWED_GRANT_KEYS`).
  - Enforces strict boolean typing for `suspectedCompromise` and `acknowledgeTokenWindow` (eliminating truthy string coercion such as `"false"` bypassing B-5 reactivation checks).
  - Rejects ASCII control characters (`\u0000`–`\u001F`, `\u007F`) in `email`, `displayName`, and `reason`; enforces RFC 5321 `254`-char email cap, `120` code-point display name cap, `240` code-point reason cap, strict string/null grant field types, and duplicate scope-grant rejection.
- **Standardized sanitized errors & accurate upstream status classification:**
  - Every error response returns `{ error, code, requestId }` with `X-Request-Id`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
  - Upstream GoTrue and PostgreSQL/PostgREST errors pass through explicit allowlist mappers (`mapAuthCreateError`, `mapAuthUpdateError`, `mapDbMutationError`) so raw SQL, constraint names, table/column identifiers, and provider internals never leak to clients.
  - Known client/domain errors map to exact 4xx codes (`400`, `401`, `403`, `404`, `409`, `413`, `415`), while unexpected upstream GoTrue/PostgREST failures (such as `5xx` outages, malformed upstream bodies, `targetQ` lookup failures, or unmapped database errors) map accurately to sanitized `502`/`503` responses (never falsely reported as `400`, `401`, `404`, or `409`).
  - Directly verified against the exported `handleAdminUsersRequest` Edge Function handler in `tests/unit/v22-security.test.ts`.
- **Sanitized operational logging:**
  - `logOperational()` emits compact JSON containing only `{ event, requestId, action, status, outcome, actorId, durationMs, errorCode? }`.
  - Passwords, temporary passwords, emails, display names, suspension reasons, JWTs, API keys, CAPTCHA tokens, and customer account/product/glossary text are **never** logged. Frontend source (`src/`) contains zero `console.*` statements.

---

## 4. Frontend Security & Narrow CSP

- **Conditional narrow CSP (`src/domain/security.ts`, `vite.config.ts`):**
  - When `VITE_TURNSTILE_SITE_KEY` is **unset**: keeps `script-src 'self'` with no `frame-src` (blocked by `default-src 'none'`).
  - When `VITE_TURNSTILE_SITE_KEY` is **set**: narrowly adds `https://challenges.cloudflare.com` to `script-src` and `frame-src` only:
    ```text
    default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; worker-src 'self'; manifest-src 'self'; img-src 'self' data:; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; connect-src 'self' https://<PROJECT_REF>.supabase.co
    ```
  - All other security headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`) and static-only PWA caching (`shell-worker.js` caches same-origin static assets only — never `challenges.cloudflare.com`, API responses, or tokens) remain strictly preserved.
  - **Firebase Hosting `firebase.json`:** Staging and production Firebase Hosting deploys with Turnstile enabled must use the exact CSP string above in `firebase.json` matching the environment's `VITE_SUPABASE_URL`.

---

## 5. Manual Cloudflare & Supabase Setup (Product Owner Action Required)

Because Cloudflare account configuration and Supabase Auth CAPTCHA settings require authenticated dashboard access and private secret handling, complete these steps separately for **Staging** and **Production** (Free tier only; never share Secret Keys in chat or Git):

### A. Create Separate Cloudflare Turnstile Widgets (Free Plan)
1. Sign in to Cloudflare Dashboard → **Turnstile** → **Add widget**.
2. Create **Widget 1 — Staging**:
   - Widget name: `User Glossary Staging`
   - Hostnames: `user-glossary-test.web.app`, `user-glossary-test.firebaseapp.com`
   - Widget mode: **Managed**
   - Record the **Staging Site Key** (public) and keep the **Staging Secret Key** private.
3. Create **Widget 2 — Production**:
   - Widget name: `User Glossary Production`
   - Hostnames: `user-glossary-prod.web.app`, `user-glossary-prod.firebaseapp.com`
   - Widget mode: **Managed**
   - Record the **Production Site Key** (public) and keep the **Production Secret Key** private.

### B. Staged Activation Procedure (Handling Mixed-Version Tabs & Service Worker Transitions)

> **MIXED-VERSION SERVICE WORKER BEHAVIOR (NO ZERO-LOCKOUT GUARANTEE):** User Glossary's Service Worker deliberately does **not** call `skipWaiting()` so unsaved terminology drafts in open tabs are never discarded by a forced reload. When `V2.2` is deployed while a user already has a `v2.1.0` tab or installed PWA window open, the `v2.1.0` shell remains active and displays the waiting update banner (`Update available. Save your work, close all tabs and app windows for User Glossary, then reopen and sign in.`) until **every** open tab and app window for User Glossary on that device is closed and reopened.
>
> - Already-signed-in `v2.1.0` tabs keep working and keep unsaved drafts intact until closed.
> - **However, once Supabase Auth CAPTCHA protection is enabled, any stale un-restarted `v2.1.0` tab attempting a fresh sign-in (or re-authentication after password change or session expiry) will be rejected by Supabase Auth** because the `v2.1.0` shell does not include Turnstile. That user must save any work in open tabs, close **all** User Glossary tabs and PWA windows, and reopen so the waiting `V2.2` Service Worker activates.
> - Therefore, this procedure minimizes disruption via staged rollout and explicit user-restart coordination rather than claiming zero lockout across stale tabs.

1. **Pre-change encrypted backup** (mandatory before production activation): Run the existing verified backup automation (`prod_backup_daily_runner.sh --force`) and confirm `lastStatus: "SUCCESS"`.
2. **Deploy updated `admin-users` Edge Function** to the target Supabase project (`--no-verify-jwt --use-api`), keeping existing `ALLOWED_ORIGINS` unchanged.
3. **Build and deploy Firebase Hosting frontend (`V2.2`)** with the environment's `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_TURNSTILE_SITE_KEY`, using the narrow Turnstile CSP in `firebase.json`. Leave Supabase Auth CAPTCHA protection **OFF** during this step so mixed-version `v2.1.0` and `V2.2` tabs can both authenticate cleanly during the transition.
4. **Verify fresh shell rendering & `v2.1.0 → V2.2` Service Worker transition BEFORE enabling enforcement:**
   - Open a fresh window on both `web.app` and `firebaseapp.com`; confirm zero CSP violations, confirm the Managed Mode Turnstile widget renders and verifies in both Light and Dark themes (and resizes cleanly across narrow/wide viewports), and confirm sign-in succeeds.
   - Verify on an already-open `v2.1.0` tab with an unsaved draft that the waiting `V2.2` update banner appears **without** discarding the unsaved draft, and that closing all tabs/PWA windows and reopening activates the `V2.2` shell and retires the old cache.
5. **Coordinate tab restart window before enabling CAPTCHA enforcement:** Notify active team members (or use a brief scheduled window) to save any open drafts, close all User Glossary tabs and installed PWA windows, and reopen onto `V2.2`. Confirm no active user is blocked mid-draft before enforcing CAPTCHA.
6. **Enable Supabase Auth Native CAPTCHA Protection:**
   - Open Supabase Dashboard for the target project (`dnjaupodwqbkurrgexrd` for staging; `cajulfczyzqatcjeulfo` for production).
   - Navigate to **Authentication → Bot and Abuse Protection** (or **Attack Protection**).
   - Enable **CAPTCHA protection**, select **Cloudflare Turnstile**, paste the matching environment's **Secret Key**, and save.
   - Confirm **Authentication → Providers / Sign In** still has `disable_signup = true` and anonymous sign-ins disabled, and confirm **Rate Limits** remain enabled.
7. **Qualify live enforcement:**
   - Verify direct `/auth/v1/token` sign-in WITHOUT a `captcha_token` is rejected by Supabase Auth.
   - Verify normal browser sign-in with Turnstile succeeds on both `web.app` and `firebaseapp.com`.
   - Verify expired/failed challenge recovery, bounded script-load timeout retry, first-login mandatory password change automatic fresh sign-in (and manual sign-in fallback), and `415`/`413`/`400`/`502` sanitized responses on `admin-users`.
   - Verify `Cache Storage`, `localStorage`, `sessionStorage`, and `IndexedDB` contain zero CAPTCHA tokens or private glossary data.
   - If any user reports a sign-in rejection from a stale `v2.1.0` tab after enforcement, instruct them to save any open work, close **all** User Glossary browser tabs and installed PWA windows, and reopen (never wipe storage mid-draft).

### C. Staged Rollback Procedure (Preserving Drafts Across Mixed-Version Tabs)
1. **Step 1 (Immediate — ALWAYS FIRST):** In Supabase Dashboard (**Authentication → Bot and Abuse Protection**), disable **CAPTCHA protection** and save. Any `v2.1.0` client (or fresh window after Step 2) can immediately sign in without Turnstile tokens.
2. **Step 2:** Roll back Firebase Hosting to the previous verified `v2.1.0` deployment in release history (and redeploy `admin-users` from tag `v2.1.0` with `--no-verify-jwt --use-api` only if Edge Function rollback is required).
3. **Step 3 (Mixed-version tabs & draft safety):**
   - Existing open `V2.2` tabs remain controlled by the `V2.2` Service Worker while the rolled-back `v2.1.0` Service Worker waits (`Update available. Save your work, close all tabs and app windows for User Glossary, then reopen and sign in.`). Unsaved drafts in open tabs are preserved.
   - **Important for Cloudflare Turnstile outages:** Because the `V2.2` Sign-In UI requires a client-side Turnstile token before enabling Sign In, a still-open un-restarted `V2.2` tab cannot complete Sign In if `challenges.cloudflare.com` is unreachable. Instruct affected users to save any open drafts in other tabs first, close **all** User Glossary tabs and installed PWA windows, and reopen so the rolled-back `v2.1.0` Service Worker activates cleanly without Turnstile.
4. **Step 4:** Keep migrations `001`–`015`, existing users, terminology, and backup automation untouched. Re-verify both hosting domains, PWA cache retirement after closing all tabs, and `401`/CORS on `admin-users`.
