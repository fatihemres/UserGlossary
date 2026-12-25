# User Glossary — repository instructions

## Product and ownership
Build a small shared terminology dictionary for localization teams, not a CAT tool. The Product Owner approves scope and external deployments. ChatGPT serves as technical PM, architect and QA reviewer; Codex implements and tests. Use English for code, UI, documentation and developer reports. Communicate blockers precisely.

Read `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md` and `docs/DECISIONS.md` before material changes. `docs/PRODUCT_SPEC.md` is the requirements baseline. Work on the active milestone only. Follow new explicit Product Owner decisions; record changes rather than silently broadening scope.

## Engineering rules
- KISS/YAGNI. Prefer straightforward React + TypeScript, Vite, Supabase/PostgreSQL and small, testable modules. Do not introduce microservices, AI APIs, file analysis/term extraction, CAT integration, billing or V2 role management.
- Preserve existing user work. Inspect the workspace and git status first. Use supported dependencies, a lockfile and commercially compatible licenses. Avoid paid services and unnecessary libraries.
- All is a view filter, not a product row. General means null product_id. A product view/export includes General plus selected product. Account and language boundaries are mandatory. Keep contextual alternatives and their scope visible.
- Preserve Unicode, locale codes, spelling, case, punctuation and notes. Validate and preview imports. Never silently overwrite terms or silently mislabel export formats.
- Enforce write invariants in the database, not just UI. Require authenticated explicitly provisioned membership; deny unauthenticated and uninvited access; no open signup. All V1 users have equal permissions. RLS on exposed tables; no privileged credentials in client code. No private glossary data in service worker caches, telemetry, logs or test fixtures.
- Make edits reversible; use database-side revision checks and history. No hard-delete cascades through app UI.
- Work locally with synthetic fixtures. Do not create external resources, incur charges, push to remote, publish, or deploy without owner approval. Never ask for service-role secrets in chat.

## Verification and handoff
Implement the active milestone rather than stopping at a proposal. Run lint, typecheck, tests and build when available. Add regression tests for behavior changes. Clearly distinguish simulated, local and live checks. Record exact commands/results, remaining blockers, decisions and known limitations in `docs/IMPLEMENTATION_REPORT.md`; update roadmap status and changelog based on evidence. Do not claim success for unrun tests or unsupported formats. If credentials/network are missing, complete the local work and give exact setup instructions. Do not implement the next milestone without review.

## Mandatory V1 platform requirements
- Keep one browser/PWA codebase for Windows 10/11 and macOS. Support Chrome, Edge and Safari wherever compatible, supported versions are available. No Electron, Tauri or separate native applications.
- Use portable scripts, standard Web APIs and feature detection. Avoid OS-specific dependencies, assumptions and hardcoded paths. Use Ctrl on Windows and Cmd on macOS. Provide accessible alternatives for clipboard denial, file selection, drag-and-drop, import and export.
- Run Playwright against Chromium and WebKit for UI changes. Document evidence and platform limitations. Verify browser use, PWA installation and private-cache exclusion on the actual release matrix before V1. Engine tests alone do not establish platform or branded-browser compatibility. Never claim unverified native compatibility.
- Follow the milestone gates. Apply these requirements as each workflow lands and keep every unverified release check open.

## Permanent Definition of Done

Apply these gates to every implementation and remediation, including test or build infrastructure. Compilation and unit tests alone are insufficient.

1. Use synthetic data only. Run a clean lockfile install, lint, typecheck, unit tests, relevant PostgreSQL integrations and backup/restore checks, and the production build. Add regression tests for confirmed defects. Reproduce the failure, fix in-scope defects and verify the fix.
2. Run `npm run test:smoke` and `npm run test:e2e` (Chromium and WebKit). Launch and interact with the rendered application. Exercise core workflows, new behavior and affected existing flows, including forms, menus, buttons, confirmations, dialogs and keyboard navigation. Inspect browser errors, unhandled exceptions and critical network failures. Isolate intentional negative responses and assert them explicitly.
3. Visually inspect rendered screenshots at representative desktop, tablet and narrow widths. Check alignment, clipping, overflow, legibility, accessible names, focus, multilingual and RTL content. Exercise relevant empty, loading, disabled, error and offline states. Check both themes when implemented. Capture sanitized before-and-after evidence for meaningful UI changes. Prefer stable layout assertions over cross-platform pixel matching. Never auto-approve changed baselines.
4. Record commands, results, visual observations, limitations and any blocked or unverified checks in the task report. Report unresolved findings explicitly. Engine runs do not qualify native OS, branded browsers, clipboard or installed PWA behavior.
5. Use a pull request for changes to main. Require local verification of the final revision, review, resolved conversations and any applicable branch checks before merge. The Technical PM verifies the separate [manual release gate](docs/RELEASE.md#ci-and-release-candidate-qualification-gate) before promotion. Preserve all approval gates and keep secrets out of PRs.

For prose-only changes verify accuracy, links, examples, consistency and the diff. Local database, build, browser and screenshot work can be omitted when no executable, configuration, UI or behavior changes are involved. Test or workflow edits are implementation changes.

## Permanent CI handoff policy

- Never continuously monitor, poll or wait for GitHub Actions workflows. Do not rerun CI unless the user explicitly requests a rerun.
- After implementation and local verification, commit and push authorized changes. PRs, pushes and Dependabot updates do not start CI. Only dispatch Release qualification for an explicitly authorized release candidate.
- Report the PR URL, exact commit SHA, local results and limitations, then stop. Include a run URL only when available. A PR handoff authorizes neither merge nor release.
- Preserve all required checks, branch protections and approval gates. Require the four native platforms, CodeQL and npm audit on the exact candidate before production.
