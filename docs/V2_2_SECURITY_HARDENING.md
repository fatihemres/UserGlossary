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
- **Secret isolation:** `vite.config.ts` rejects any `VITE_*SECRET*` or `VITE_*SERVICE_ROLE*` environment variable at build time and validates `VITE_TURNSTILE_SITE_KEY` syntax. Turnstile Secret Keys live **exclusively** in Supabase Auth (`Authentication → Bot and Abuse Protection`) and must never appear in source control, frontend bundles, `.env.local`, logs, or chat.
- **Token lifecycle & privacy:**
  - Tokens stay strictly in React memory (`useState`), never written to `localStorage`, `sessionStorage`, `IndexedDB`, cookies, URLs, or `Cache Storage`.
  - Tokens are single-use: cleared immediately upon form submission, unmount, expiry (`expired-callback`), timeout (`timeout-callback`), or failure (`error-callback`).
  - Failed sign-in attempts automatically reset the widget so consumed tokens are never replayed.
  - Responsive & theme-aware: syncs automatically with Light/Dark theme (`data-theme`), uses `compact` sizing below `380 px` and `flexible` sizing at `>= 380 px`, and provides an explicit **Retry verification** action on expiry/error/load failure.
- **Fresh authentication after mandatory password change (`PasswordChangeGate`):**
  - Because Supabase native CAPTCHA protection requires a fresh, unused Turnstile token on every `signInWithPassword` call, `PasswordChangeGate` mounts its own Turnstile widget (`action: 'password_change_reauth'`) when `VITE_TURNSTILE_SITE_KEY` is configured.
  - Upon password update, the freshly obtained token is passed in `client.auth.signInWithPassword({ email, password, options: { captchaToken } })` so V2.0.1 automatic re-authentication succeeds seamlessly without forcing manual re-login. If automatic re-authentication fails (e.g., expired token or transient outage), local state clears cleanly and returns to Sign-In with a fresh Turnstile challenge.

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
- **Standardized sanitized errors & correlation:**
  - Every error response returns `{ error, code, requestId }` with `X-Request-Id`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
  - Upstream GoTrue and PostgreSQL errors pass through explicit allowlist mappers (`mapAuthCreateError`, `mapDbMutationError`) so raw SQL, constraint names, table/column identifiers, and provider internals never leak to clients.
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

### B. Zero-Lockout Activation Sequence (Staging First, Then Production After Approval)

> **CRITICAL ORDERING:** Always deploy the Turnstile-enabled frontend **BEFORE** turning on Supabase Auth CAPTCHA enforcement, and disable Supabase Auth CAPTCHA enforcement **BEFORE** rolling back to a non-Turnstile frontend. Inverting this order would lock out sign-ins.

1. **Pre-change encrypted backup** (mandatory before production activation): Run the existing verified backup automation (`prod_backup_daily_runner.sh --force`) and confirm `lastStatus: "SUCCESS"`.
2. **Deploy updated `admin-users` Edge Function** to the target Supabase project (`--no-verify-jwt --use-api`), keeping existing `ALLOWED_ORIGINS` unchanged.
3. **Build and deploy Firebase Hosting frontend** with the environment's `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_TURNSTILE_SITE_KEY`, using the narrow Turnstile CSP in `firebase.json`.
4. **Verify widget rendering & CSP BEFORE enabling enforcement:** Load both `web.app` and `firebaseapp.com`, confirm zero CSP violations, confirm the Managed Mode Turnstile widget renders and verifies in both Light and Dark themes, and verify existing sign-in still succeeds.
5. **Enable Supabase Auth Native CAPTCHA Protection:**
   - Open Supabase Dashboard for the target project (`dnjaupodwqbkurrgexrd` for staging; `cajulfczyzqatcjeulfo` for production).
   - Navigate to **Authentication → Bot and Abuse Protection** (or **Attack Protection**).
   - Enable **CAPTCHA protection**, select **Cloudflare Turnstile**, paste the matching environment's **Secret Key**, and save.
   - Confirm **Authentication → Providers / Sign In** still has `disable_signup = true` and anonymous sign-ins disabled, and confirm **Rate Limits** remain enabled.
6. **Qualify live enforcement:**
   - Verify direct `/auth/v1/token` sign-in WITHOUT a `captcha_token` is rejected by Supabase Auth.
   - Verify normal browser sign-in with Turnstile succeeds on both `web.app` and `firebaseapp.com`.
   - Verify expired/failed challenge recovery, first-login mandatory password change automatic fresh sign-in (and manual sign-in fallback), and `415`/`413`/`400` sanitized responses on `admin-users`.
   - Verify `Cache Storage`, `localStorage`, `sessionStorage`, and `IndexedDB` contain zero CAPTCHA tokens or private glossary data.

### C. Zero-Lockout Rollback Procedure
1. **Step 1 (Immediate):** In Supabase Dashboard (**Authentication → Bot and Abuse Protection**), disable **CAPTCHA protection** and save. Existing users can immediately sign in without Turnstile tokens.
2. **Step 2:** If rolling back frontend or Edge Function, select the previous verified `v2.1.0` deployment in Firebase Hosting release history and redeploy `admin-users` from tag `v2.1.0` (`--no-verify-jwt --use-api`).
3. **Step 3:** Keep migrations `001`–`015`, existing users, terminology, and backup automation untouched. Re-verify both hosting domains, PWA cache retirement, and `401`/CORS on `admin-users`.
