# User Glossary · GitHub audit baseline

17 December 2026 · [fatihemres/UserGlossary](https://github.com/fatihemres/UserGlossary) · Private · main

The targeted technical review accepted M2-001, M2-002 and M2-003. Antigravity’s independent technical and security audit remains pending. Production approval is outstanding and M3 is on hold.

## Publication

GitHub authenticated the owner as fatihemres (112892044), confirmed by the Product Owner. The project had no Git metadata, commits, branches or remotes. After the repository lookup returned 404, the owner’s private repository was created and verified empty with main as default before publishing.

The [source baseline](https://github.com/fatihemres/UserGlossary/commit/fdddd1d63d758c2ab6956c94a09b8d36da679aa6) was pushed without force. Local HEAD, remote HEAD and refs/heads/main all resolved to `fdddd1d63d758c2ab6956c94a09b8d36da679aa6`. The working tree was clean and GitHub confirmed private visibility after the push.

The final audit revision is the direct child adding this report alone. Retrieve its immutable SHA even after main advances with `git log --diff-filter=A -1 --format=%H -- docs/GITHUB_BASELINE_REPORT.md`. The handoff records the exact final SHA. Use that revision for the independent audit.

## Inventory and checks

All 59 files matched User_Glossary_M2_Rev1.zip byte for byte before publication edits. The archive SHA-256 was `1ff76757c9ec0c26142983671911f0869b521cbfb11d9339bdd456bb81278419`. Only .gitignore, README.md, docs/PRODUCT_SPEC.md, docs/ROADMAP.md and docs/CHANGELOG.md changed before the source commit. No application, test, migration or dependency changes.

The final inventory contains 60 files. Run `git ls-tree -r --name-only HEAD` at the audit revision for exact paths.

| Area | Count | Contents |
| --- | ---: | --- |
| Root | 12 | AGENTS.md, CODEX_START.md, README.md, .env.example, .gitignore, package.json, package-lock.json, index.html, TypeScript, ESLint, Playwright and Vite configuration |
| src | 19 | Application, styles, domain and format adapters |
| supabase/migrations | 3 | 001 core, 002 management, 003 import order |
| tests | 9 | Domain, format, regression, database, restore and browser tests with local harness |
| docs | 17 | 12 Markdown documents including this report and five synthetic screenshots |

Only archive paths and this report were staged. Local dependencies, build and test output, OS files, caches, private environment files, dumps and exports are excluded. The environment template contains placeholders. A local pattern scan of Git blobs checked credentials, tokens, private keys, JWTs and connection strings. Candidate matches were placeholders, synthetic test values or runtime variable references. No live secrets identified. There was no earlier Git history to scan. Reviewed synthetic test fixtures and all five images visually for customer data. Pattern checks cannot guarantee detection of every secret.

## Local verification

- `npm run lint` and `npm run typecheck` passed.
- `npm test` passed all 36 tests (7 Node and 29 Vitest).
- `npm run build` passed with the existing Vite advisory for the 566.90 kB PDF chunk.

Database, backup and browser suites were last run during [M2 Rev1 remediation](M2_REMEDIATION_REPORT.md). Live Supabase and actual platform checks remain release gates. No license, deployment workflow, hosting, infrastructure or reviewer access was added.
