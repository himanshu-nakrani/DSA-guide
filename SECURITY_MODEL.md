# Threat model — DSA Guide

Repository `himanshu-nakrani/DSA-guide`. No separate infrastructure repository (user); deployment config is in-repo.

## User-provided facts
- **Little is at stake: it is a hobby app and only critical issues matter** (user, pre-launch answer on asset importance).
- **Drafts (unpublished articles/problems), hidden test cases and reference solutions must stay private** (user).
- No separate infrastructure repository (user).

## System overview and components
| Component | Code | Notes |
|---|---|---|
| Web app (pages) | `src/app/**/page.tsx`, `src/components/` | Next.js 16 App Router, React; markdown articles, problems, roadmap, dashboard |
| Auth | `src/lib/auth.ts`, `src/app/auth/actions.ts` | public sign-up; scrypt hashes; HMAC-SHA256 signed cookie session (`AUTH_SECRET`), 30 days, httpOnly/lax/secure; `passwordChangedAt` revocation |
| Progress & lists API | `src/app/api/progress/*`, `src/app/lists/actions.ts` | per-user progress and custom lists; public lists via `isPublic` |
| Edge proxy | `src/proxy.ts` | 404s unpublished articles/problems and non-public lists |
| Data | `prisma/schema.prisma`, `src/lib/db*`, `src/lib/rate-limit.ts` | Postgres (Neon) via Prisma; token-bucket rate limits stored in DB |
| CI / supply chain | `.github/workflows/ci.yml`, `package-lock.json` | CI with throwaway Postgres and CI-only secrets |

Trust boundaries: browser ↔ Next.js server (server actions, route handlers); server ↔ Postgres; proxy ↔ page rendering.

## Entry points
Public pages; `registerAction` / `loginAction` / `logoutAction`; list server actions; `POST /api/progress/article`, `POST /api/progress/problem`; any route rendering problems, editorials, test cases or solutions.

## Assets
- Unpublished content, hidden `TestCase` rows, reference solutions / editorials — confidential (user).
- User accounts: emails, password hashes, sessions, per-user progress and private lists. Low business value per the user (hobby app).
- `AUTH_SECRET`, `DATABASE_URL`.

## Attackers
- Anyone on the internet, including with a self-registered account (public sign-up, from the code).
- Other registered users (cross-user access).

## Existing controls
scrypt + `timingSafeEqual`; dummy-hash login to avoid user enumeration; generic error; network + account rate limits; HMAC session with expiry and payload validation; `requireCurrentUser` on mutations; `safeReturnPath` for redirects; serializable transactions for list mutations; `publicProblemWhere` filters; proxy 404 with `no-store`; JSON-LD escaped before `dangerouslySetInnerHTML`.

## Security invariants
- **Authentication (CWE-287, CWE-384)**: sessions are only created by `setSession` after `verifyPassword`/registration; `parseSessionValue` rejects bad signatures, expired or malformed payloads; tokens issued before `passwordChangedAt` are rejected in `getCurrentUser`.
- **Authorization / IDOR (CWE-639)**: every read or write of progress, submissions and lists filters by the session user's id from `getCurrentUser()`, never by an id from the request; a list is readable by others only when `isPublic`.
- **Confidential content (CWE-200)**: every query that returns articles, problems, test cases, editorials or solutions goes through the published filters (`publicProblemWhere` and equivalent); hidden test cases and `referenceSolutionsJson` never reach a client component, RSC payload, API response, sitemap, search index or command palette data.
- **Injection (CWE-89)**: Prisma query builder only; `$queryRawUnsafe`/string-built SQL are anti-patterns.
- **XSS (CWE-79)**: markdown rendering does not allow raw HTML from content into the DOM unsanitized; `dangerouslySetInnerHTML` only in `components/layout/InlineScript.tsx` (static script) and JSON-LD with `<` escaped.
- **CSRF / open redirect (CWE-352, CWE-601)**: server actions rely on Next's origin check plus `sameSite=lax`; route handlers that mutate must not accept cross-site form posts; return paths go through `safeReturnPath`.
- **Rate limiting / brute force (CWE-307)**: auth and mutations are rate-limited; client IP must come from a header the host sets, not one the client can spoof.
- **Secrets / crypto (CWE-798, CWE-327)**: `AUTH_SECRET` required and never defaulted in production; no secrets committed.

## Out of scope / accepted risk
- User: only critical issues matter for account/user data in this hobby app; non-critical account-related issues are low priority.
- Public lists are intentionally shareable (from the code).

## Open questions
- Hosting platform (Vercel assumed) and whether `x-forwarded-for` is set by it.
