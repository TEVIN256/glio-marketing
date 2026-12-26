# Runbook

## Requirements

- Node 22 (`.nvmrc`) and pnpm (`corepack enable`)
- A local Postgres 16 for tests (Docker or installed)

## Install

```bash
pnpm install
```

## Run the tests

The tests create and drop throwaway databases, so point them at a **local** Postgres, never at Supabase (the harness refuses Supabase hosts).

Start Postgres with Docker:

```bash
docker run -d --name glio-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 54329:5432 postgres:16
```

Then:

```bash
DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres pnpm test
```

```bash
pnpm typecheck
```

## Run the web app

```bash
cp apps/web/.env.example apps/web/.env.local
```

Fill in `apps/web/.env.local` (see the comments in the file), then:

```bash
pnpm --filter @glio/web dev
```

Open http://localhost:3000. `/` is the public company website (with `/privacy` and `/terms`); the product starts at `/app`. Arabic is the default; the button in the top bar switches to English.

**Supabase Auth settings** (Authentication → URL Configuration in the Supabase dashboard):
- Site URL: the app's address (http://localhost:3000 locally, the real domain later).
- Redirect URLs: add `<site-url>/auth/callback`, which email confirmation links return to.

**Demo data:** with `GLIO_DEMO_MODE=1`, an owner or manager sees "Load demo data (synthetic)" on a client page. It attaches a fake TikTok account (`demo-advertiser-001`) and syncs obviously fake numbers for the chosen period, so the dashboard can be tried before TikTok API access. Turn it off (`GLIO_DEMO_MODE=0`) before real clients use the app.

## Production deployment (Vercel)

- Project: Vercel team GLIO MARKETING, project `glio-marketing`, Hobby plan, deploys `main` automatically on every push.
- Root Directory: `apps/web`. URL: https://glio-marketing.vercel.app
- Function region: Frankfurt (`fra1`), next to the Supabase database.
- Environment variables (Production): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (Config), `GLIO_DEMO_MODE=1` (Config), `DATABASE_URL` (Secret, Supabase **transaction pooler**, port 6543). Changing a variable needs a redeploy.
- Supabase Auth: Site URL `https://glio-marketing.vercel.app`; redirect URL `https://glio-marketing.vercel.app/auth/callback`.
- **Diagnostics:** since ADR-076 only operators can open `/diagnostics`: set `GLIO_OPERATOR_EMAILS` in Vercel (Config, Production) to your sign-in email(s), comma-separated, then redeploy; everyone else gets a 404. Operators can open `/diagnostics` to check `DATABASE_URL` from inside Vercel (user, host, port, password length and character classes, live connection test). It never shows secret values.
- **Lesson from setup:** use the **Transaction pooler** string (port 6543) and a letters-and-digits password. `28P01` means wrong password; "client password must be a string" means the password part is missing. After editing a variable, delete-and-recreate if the old value persists, then redeploy.
- First end-to-end report on production: 2026-11-18 (synthetic demo data), reconciliation "ok".
- The Vercel "Supabase" integration is deliberately not used: the app connects to our own Frankfurt project with the migrations in this repo.

## Browser security rules (ADR-076, ADR-078)

Every page is sent with a Content-Security-Policy made fresh per page in `apps/web/proxy.ts` (`lib/csp.ts`): the browser runs only scripts carrying that page's random nonce (Next.js adds it to its own scripts), loads styles from GLIO and Google Fonts, fonts from Google's font host, images from GLIO and inline data, and talks to GLIO only. Other headers (`X-Frame-Options`, HSTS, …) are in `next.config.ts`.
- **Adding anything from another site** (a script, a chat widget, analytics, an image host, a browser call to an API) needs that host in `lib/csp.ts`, or the browser blocks it. Symptom: the feature silently does nothing; the browser console says "Refused to load …" or "Refused to execute …" with the rule's name.
- Every page must stay rendered per request (the root layout reads the language cookie, so they all are): a page built ahead of time would carry no nonce and its scripts wouldn't run.
- Check after a deploy: `curl -sI https://www.glioagency.org/login | grep -i content-security-policy` shows `script-src 'self' 'nonce-…' 'strict-dynamic'`, with a different nonce on each request.

## Company domain (glioagency.org)

- **Registrar:** bought through Shopify (Tucows). Keep auto-renew on and don't cancel Shopify until the registration has been transferred out (planned: Cloudflare Registrar).
- **DNS:** Cloudflare (Free plan), nameservers `jasper.ns.cloudflare.com` and `wren.ns.cloudflare.com`, set in Shopify (Settings → Domains → glioagency.org → Nameservers) on 2026-11-21. All records are **DNS only** (grey cloud). DNSSEC was off at the time of the move.
- **Email (Google Workspace) records, never remove:** MX `@` → `1 smtp.google.com`; TXT `google._domainkey` (DKIM); TXT `@` `google-site-verification=…` (also verifies the Search Console domain property, which Google OAuth app verification needs); CNAME `lux76ui4abpo` → `gv-3aytjlepuizq5r.dv.googlehosted.com`; TXT `@` `v=spf1 include:_spf.google.com ~all` (added at the move; there was no SPF before). Resend: TXT `resend._domainkey`, TXT `send` (`v=spf1 include:amazonses.com ~all`).
- **Undo:** in Shopify, "Restore Shopify nameservers" (the old ones were `ns-cloud-b1`–`b4.googledomains.com`).
- **Check from anywhere:** `https://dns.google/resolve?name=glioagency.org&type=NS` (and `type=MX`, `type=TXT`, `name=google._domainkey.glioagency.org&type=TXT`).
- **Website (live since 2026-11-21):** `www.glioagency.org` is the main address, served by the Vercel project `glio-marketing`; `glioagency.org` redirects there (308). Cloudflare records: CNAME `@` and CNAME `www` → the `…vercel-dns-017.com` value shown in Vercel → Settings → Domains (DNS only). The Shopify A/AAAA/www records were removed; the old Shopify store and its theme repository are untouched. **Still to do:** Supabase Auth → Site URL `https://www.glioagency.org`, add redirect URL `https://www.glioagency.org/auth/callback` (keep the vercel.app ones).
- **DMARC:** TXT `_dmarc` = `v=DMARC1; p=none; rua=mailto:…@dmarc-reports.cloudflare.net` (Cloudflare DMARC Management, monitor only). After a few weeks of reports showing only Google Workspace and Resend, move to `p=quarantine`.

## Report emails (M6)

- Sender: Resend, from `GLIO Reports <reports@glioagency.org>`, replies to info@glioagency.org. The glioagency.org domain must show **Verified** in Resend (its DKIM `resend._domainkey` and `send` records are already in Cloudflare).
- Vercel variables: `RESEND_API_KEY` (**Secret**), `CRON_SECRET` (**Secret**, long random letters and digits). Optional: `REPORTS_FROM`, `REPORTS_REPLY_TO`, `APP_URL`.
- Daily job: `apps/web/vercel.json` → `/api/cron/daily` at 05:00 UTC (08:00 Riyadh): refresh connected TikTok accounts (last 7 days), GLIO suggestions, then scheduled report emails (ADR-020). Check runs under Vercel → project → Settings → Cron Jobs, and the logs for `daily_job` events.
- Per client: client page → "Email reports" (recipients, frequency, weekday, language) and "Email the chosen period's report now". The last 5 deliveries are listed there; all of them are in `report_deliveries`.
- **First report email: 2026-11-22**, manual send (synthetic demo data), from reports@glioagency.org, delivered to a Gmail inbox (not spam). `RESEND_API_KEY` is a send-only key restricted to glioagency.org ("GLIO production" in Resend). Resend's "Forge" upgrade banner was left alone; check what DNS changes it needs before activating.
- Unsubscribe (ADR-026): every report email has its own link at the bottom (`/u/<secret>`, a page with one button) and a one-click `List-Unsubscribe` header (mail apps' own Unsubscribe button POSTs to `/api/unsubscribe/<secret>`). Unsubscribed addresses are listed on the client page and skipped by every send. The page shows the address partly hidden (`c•••@example.com`); "Subscribe again" works from the same link for 24 hours only (ADR-077), since report emails get forwarded. Audit: `report.unsubscribed` (via page or one-click), `report.resubscribed`.
  - **Restoring an older unsubscribe** (support): only on an email **from that same address** asking for it (the page tells people to reply to a report email; replies reach `REPORTS_REPLY_TO`). The team can't do it in the app. In the SQL editor, with the client's id and the address in lower case:
    ```sql
    with gone as (
      delete from public.report_unsubscribes where client_id = '<client id>' and email = '<address>' returning workspace_id, client_id, email)
    insert into public.audit_log (workspace_id, actor_kind, actor_label, action, entity_type, entity_id, metadata)
    select workspace_id, 'system', 'support', 'report.resubscribed', 'client', client_id::text, jsonb_build_object('email', email, 'via', 'support')
    from gone;
    ```
    Expect `INSERT 0 1`; `INSERT 0 0` means that address wasn't unsubscribed for that client.
- Error codes: `RESEND_NOT_CONFIGURED`, `RESEND_401` (bad key), `RESEND_403`/`RESEND_422` (domain not verified or bad address), `NO_RECIPIENTS`, `REFRESH_<code>` (TikTok sync failed before a scheduled send; retried the next day).

## Team and invitations

- Workspace → Team (sidebar): members and roles; owners invite by email (manager, analyst, client viewer for one client), change roles, remove members, cancel invites.
- The invite link is valid 7 days and works only for the invited email (sign in or sign up with it). Without `RESEND_API_KEY` the owner copies the link shown after inviting.
- Audit: `member.invited`, `member.invite_revoked`, `member.joined`, `member.role_changed`, `member.removed`.

## Approval notifications

- Emails to each owner/manager when requests wait for approval: after "Check for suggestions now", after someone proposes a change (not to the proposer), and in the daily job. Each request is announced once (`notified_at`). Needs `RESEND_API_KEY`.
- Each person turns it on/off per workspace on the Approvals page or under Your account → Emails (stored in `notification_settings`; no row = on).
- Logs: `approvals_notified` / `approvals_notify_failed` events; audit `approval.notified`.

## Daily alerts (ADR-063)

- The daily job (after the 08:00 Riyadh refresh) checks every connected ad account for yesterday and records alerts in `client_alerts`: data refresh failing, spending stopped (spent on at least 5 of the 7 days before, nothing yesterday), spend jump (at least twice the 7-day daily average and at least 100 in the account's currency). The spend checks only run when GLIO has all 8 days.
- Shown on the client page ("Needs attention") and as a badge on the workspace's client tiles, to the GLIO team (not client viewers). Emailed once to owners and managers (Arabic then English); an alert that continues the next day is shown, not emailed again. Alerts older than 2 days are not emailed; rows are deleted after 90 days.
- Each person turns the email on/off per workspace under Your account → Emails (`notification_settings.alerts_email`; no row = on). The same section has the approvals email switch.
- Logs: `daily_job` (`alerts`, `alertsNotified`), `alerts_notified` / `alerts_notify_failed`; audit `alerts.notified`.
- WhatsApp (ADR-071): off until `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` are set in Vercel (see "WhatsApp alerts setup"). Then each owner/manager turns it on under Your account → Emails, enters their number and can send a test message (one a minute). Only one alert notifier runs at a time (advisory lock, ADR-072); requests time out after 10 s (WhatsApp) / 15 s (email) and are retried next run. Logs: `alerts_notified` (`whatsappSent`, `whatsappFailed`, `errors`), `whatsapp_test_sent` / `whatsapp_test_failed`, `whatsapp_not_configured`.
- Who got each alert email: `client_alert_deliveries` (ADR-070). An alert stays unannounced (`notified_at` empty) until every owner/manager who wants the emails has it; each run (08:00 and 08:30 Riyadh) retries only the people still missing it, for up to 2 days.
- To see a day's alerts: `select kind, date, details, notified_at from client_alerts where client_id = '<id>' order by date desc;` (service role / SQL editor).
- Below break-even (ADR-065): for clients with a gross margin, an ad account whose ROAS (purchase value from the client's chosen sources, as in reports) was below break-even (100 / margin%) on each of the last 3 days and in total, with at least 300 spent in its currency.
- Orders dropped sharply (ADR-068, store job): orders on every one of the 7 days before (at least 70 in all), and yesterday some but at most a quarter of the daily average.
- Overall ROAS below break-even (ADR-066, store job): for clients with a gross margin and a connected store, store net sales ÷ ad spend on all channels (as on the client page) below break-even on each of the last 3 days and in total, with at least 300 spent in the store's currency.
- Per client (ADR-067): client page → "Daily alerts for this client" (owners/managers) switches each alert type on/off and sets the spend-jump multiple and minimum, the break-even days (2-7) and minimum spend, and the orders-stopped minimum. No settings row = the defaults above. Changes apply from the next check; audit `alert_settings.updated`.
- Stores (ADR-064): the store job (`/api/cron/stores`, 08:30 Riyadh) checks each connected Zid store for yesterday after syncing: store sales not refreshing (needs reconnecting, last refresh failed, or nothing successful for 36 hours; not in the first 36 hours after connecting) and orders stopped (orders on every one of the 7 days before, at least 35 in all, none yesterday). It emails new store alerts right away. Logs: `daily_store_job` (`alerts`, `alertsNotified`). Store rows have `store_connection_id` set and `ad_account_id` empty. The app shows only alerts raised by the latest check (ADR-069); older rows stay in the table for 90 days.

## GLIO suggestions (rules v1)

- Daily (step 2 of `/api/cron/daily`) and on demand (Approvals → "Check for suggestions now", owners/managers). Proposals only: they appear on the Approvals page as "GLIO suggestion" and run only after an owner/manager approves, through the same executor and safety limits.
- Rules on the last 7 complete days (Asia/Riyadh): pause a campaign that spent at least SAR 300 with no conversions; lower the daily budget 20% when cost per conversion is at least 1.5x the client's (3+ conversions); raise it 20% (capped by the safety limits) when at most 0.7x (10+ conversions). CPA rules need at least two campaigns with conversions. Defaults in `DEFAULT_RULES` (`packages/sync/src/suggestions.ts`).
- Per client (client page → "GLIO suggestions for this client", owners/managers): on/off and every threshold below; no settings row = these defaults (ADR-023).
- Not repeated while a request is open for the campaign, or for 7 days after a decision on a suggestion for it. Suggestions expire after 72 hours.
- Demo data: campaigns C (no conversions), D (strong) and E (expensive) trigger the three rules.

## Sign-in emails (Supabase Auth through Resend)

Sign-up confirmation and password reset emails are sent by Supabase Auth through Resend's SMTP, from glioagency.org, with GLIO's own Arabic + English templates (ADR-025). Without this, Supabase's built-in sender allows only a few emails per hour and sends from a Supabase address.

1. Resend → API Keys → create a key named "Supabase Auth SMTP", permission **Sending access**, domain **glioagency.org**. Paste it only into Supabase (step 2), never in chat or code. A separate key from the Vercel one, so either can be revoked alone.
2. Supabase → Authentication → Emails → **SMTP Settings** → enable custom SMTP: sender email `no-reply@glioagency.org`, sender name `GLIO`, host `smtp.resend.com`, port `465`, username `resend`, password = the key from step 1.
3. Supabase → Authentication → URL Configuration: Site URL exactly `https://www.glioagency.org` (no trailing slash); the templates build their links from it.
4. Supabase → Authentication → Emails → Templates:
   - **Confirm signup**: subject `تأكيد بريدك في GLIO · Confirm your GLIO email`, body = `supabase/templates/confirm-signup.html`.
   - **Reset password**: subject `إعادة تعيين كلمة المرور في GLIO · Reset your GLIO password`, body = `supabase/templates/reset-password.html`.
5. Supabase → Authentication → Rate Limits: with custom SMTP the email limit starts at 30 per hour; raise it if needed.

**Live since 2026-11-24**: custom SMTP and both templates set in Supabase; a password reset was tested end to end (email from no-reply@glioagency.org, link opened, new password set).

Links go to `/auth/confirm?token_hash=…&type=email|recovery`: a page with one button (so link-scanning email security tools can't use the token first) that verifies it on the server. They work in any browser or device, unlike the old `/auth/callback?code=…` links (kept for emails already sent). Logs: `email_link_failed` events. Resend → Emails lists every message sent.

## Report share links

- Report page → "Share this report" (owners/managers): a read-only link valid 7, 30 or 90 days, shown once after creating it; the table lists every link with its views and a Revoke button. Report emails carry their own 30-day link (marked "from email" in the table).
- The link opens `/s/<secret>` without a GLIO account. Expired, revoked or wrong links show "This link isn't available."
- Audit: `report.shared`, `report.share_revoked`. Views are counted in `report_shares.view_count` / `last_viewed_at`.

## System check (Diagnostics page)

Owners open **https://www.glioagency.org/diagnostics**. It checks, live and without showing any secret value: required settings present (and the TikTok app id / secret format), the database at the latest migration (tables, functions, policy count `EXPECTED_POLICIES` in `apps/web/lib/system-check.ts`, which must be raised with each migration that adds policies), row-level security on every table, a Vault write → read → delete round trip (what connecting TikTok does), TikTok's API reachable, and failures recorded in the last 7 days (syncs, report emails, approved changes, syncs stuck running). Run it after every deploy that changes settings or migrations, and before connecting a client. Logs it can't see: Vercel → Logs (`daily_job`, `tiktok_*`, `*_failed` events).

## Two-step sign-in (ADR-058)

- Uses Supabase Auth's authenticator-app factor (TOTP), on by default in Supabase projects. If "Turn on two-step sign-in"
  says it isn't enabled, turn on TOTP in the Supabase dashboard under Authentication, Multi-Factor.
- **Someone lost every device.** Confirm who they are first: the request must come from the account's own email address,
  and for an owner or manager, confirm with another owner of the workspace (or by phone with the business). Then remove
  their factors: Supabase dashboard, Authentication, Users, open the person, delete the MFA factors. If the dashboard
  doesn't offer it, in the SQL editor:
  `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'person@company.com');`
  They sign in with the password and can set it up again. Note the date and who confirmed it in the support log.
- A session without the code sees nothing in the database (`session_mfa_ok()`); pages send it to `/login/two-step`.
- **Required per workspace (ADR-059).** An owner turns on "Require two-step sign-in" on the Team page (they must have
  it on themselves and have signed in with a code). Owners and managers without it are sent to "Your account" to set
  it up and see nothing in that workspace until then; analysts and client viewers are unaffected. If the only owner
  lost every device while it is required, remove their factors as above: they then set it up again before continuing.

## Deleting a workspace or an account

- **Workspace** (owners): Team page → "Delete workspace" → type its name. Deletes every client and all data, members, invitations, settings; TikTok tokens are revoked at TikTok and deleted from Vault. Audit `workspace.deleted` (name and counts) stays. Logs `workspace_deleted` / `workspace_delete_failed`.
- **Account** (anyone, themselves only): click your email in the sidebar → "Your account" → type your email. Blocked while you are the only owner of a workspace (delete it or make someone else owner first). Cancels your open invitations, audits `member.account_deleted` in each workspace, then deletes the Supabase sign-in record. Past actions keep your bare id ("former member").
- **Live since 2026-11-26:** `SUPABASE_SECRET_KEY` set in Vercel; a test account deleted itself end to end (sign-in removed, membership gone, Activity shows it). Reported OK by the owner.
- **Needs** `SUPABASE_SECRET_KEY` in Vercel (type **Secret**): Supabase → Project Settings → API Keys → Secret keys. Without it the page says to email us (Diagnostics shows a warning).

## Activity (audit log)

- Sidebar → Activity (owners/managers of the workspace): the audit log, newest first, 200 per page, filter by client and kind (viewing data / changes / access and sharing). Labels for every action live in `apps/web/lib/activity.ts` (a test fails if a new action has none).
- Reads recorded: `client.viewed`, `report.viewed`, `figure.viewed`, `report.share_viewed` (share links: link and time only). ADR-036.

## Snapchat Marketing API app (ADR-041)

Reporting only (GLIO never changes anything on Snapchat). Setup (owner, once):

1. Sign in at **business.snapchat.com** with a login that is **Organization Admin** of GLIO's own Snap Business organization (create one if needed: GLIO's legal name, Saudi Arabia).
2. **Business Details → OAuth apps** (direct: `https://business.snapchat.com/<ORGANIZATION_ID>/settings/business-details`). If the section is missing, the login isn't an Organization Admin.
3. **Create an OAuth app**: name "GLIO", redirect URI exactly `https://www.glioagency.org/integrations/snapchat/callback`. It **can't be edited later** (a new app would be needed). Accept the Snap Developer Terms and Snap Business Tools Terms (read them first; same lawyer as the Zid agreement).
4. Copy **Client ID** and **Client Secret** at once: **the secret is shown only once**. In Vercel add `SNAPCHAT_CLIENT_ID` (type Config) and `SNAPCHAT_CLIENT_SECRET` (type **Secret**), Production, then redeploy. Diagnostics shows "SNAPCHAT_CLIENT_ID / SNAPCHAT_CLIENT_SECRET: set".
5. Connecting a client: Snap's only permission also allows changes, so authorise with a Snapchat login that has a **read-only role** (e.g. Reports / Data Analyst) on the client's ad account. Client page → **Snapchat → Connect Snapchat** → approve; several ad accounts → choose the client's. GLIO syncs the last 30 days.

**First real connection — verify before relying on it:** for a recent 7-day period, compare Spend, Impressions, Swipe Ups, Purchases and Purchase value in Snap Ads Manager (same attribution: 28-day swipe / 1-day view, same time zone) with GLIO. Spend may differ by under half a halala per campaign-day (rounding from micro-currency). Note that Snap finalises metrics 48 hours after the day.

**Verified (2026-11-28):** WAKE UP's Snapchat ad account connected (OAuth app "GLIO" in GLIO's Snap organization; keys `SNAPCHAT_CLIENT_ID` Config + `SNAPCHAT_CLIENT_SECRET` Secret, Production). GLIO's figures matched Snap Ads Manager for the same 7 days (owner's check). Setup lesson: both keys must exist; Diagnostics shows "not set" if either is missing.

Revoking: accounts.snapchat.com → Manage Apps → delete GLIO (Snap has no revoke API). Disconnecting in GLIO deletes the stored token.

## Meta Marketing API app (ADR-046)

Read-only (`ads_read`). Docs: developers.facebook.com/documentation (append `.md` for plain text).

1. **Business portfolio for GLIO** (business.facebook.com), separate from any client's.
2. **developers.facebook.com → My Apps → Create app**: name GLIO, contact info@glioagency.org, a Marketing API use case (Business type), connected to GLIO's business portfolio.
3. **App settings → Basic**: app domain `glioagency.org`; privacy `https://www.glioagency.org/privacy`; terms `https://www.glioagency.org/terms`; data deletion instructions `https://www.glioagency.org/privacy`; category Business; icon.
4. **Facebook Login for Business → Settings**: Valid OAuth Redirect URIs `https://www.glioagency.org/integrations/meta/callback`.
5. **Facebook Login for Business → Configurations → Create.** Two kinds, one per stage (`META_CONFIG_ID` holds the one in use; the code handles both):
   - **Now (before App Review): "GLIO team", User access token**, permission **ads_read** only. Someone with a role on the app connects with their own Facebook login and sees the ad accounts they can already open in Ads Manager (agency access is enough; no control of the client's business portfolio needed). The token lasts about 60 days; after that the sync fails with "reconnect" and the person connects again.
   - **After App Review: "GLIO reporting", System-user access token**, expiry **Never**, assets **Ad accounts**, **ads_read** only. The client's business admin connects; the token doesn't expire.
6. **Vercel (Production)**: `META_APP_ID` and `META_CONFIG_ID` (plain), `META_APP_SECRET` (**Secret**). Redeploy. Diagnostics shows the row as "set".
7. **Business Verification** (business portfolio → Security Centre) and, once the flow works, **App Review**: Advanced access for `ads_read` (and `public_profile`, required before going live), with a screen recording of Connect Meta → choosing accounts → the client page figures. Until approved, only people with a role on the app who fully control the client's business can connect.

**First real test (checklist):** connect WAKE UP; the accounts listed are the ones selected in Meta's dialog; for the same 7 days compare spend, purchases and purchase value per campaign with Ads Manager (attribution setting as in Ads Manager). If purchases differ, check which action type Ads Manager's "Purchases" column uses (the raw payload in `raw_platform_payloads` has every action type) and adjust `META_PURCHASE_ACTION_TYPES`.

## Google Ads API (ADR-048)

Read-only. Docs: developers.google.com/google-ads/api (no developer token since 2026-09-09).

- Google Cloud project **GLIO** (`glio-516320`, owner info@glioagency.org, no organization). Google Ads API enabled 2026-11-30; **Explorer access granted 2026-11-30** (automated review, 2,880 operations/day on production accounts). Check: console → Google Ads API → Overview.
- Google Auth Platform: app GLIO, **External**, branding (home page, privacy, terms, domain glioagency.org, no logo), scope `https://www.googleapis.com/auth/adwords` (sensitive), **published to production** (Testing would give 7-day refresh tokens). Not verified yet: "unverified app" screen; 100-user lifetime cap. Verification (Verification Center) needs a demo video of Connect Google Ads → account choice → figures. Kit (steps, scope justification to paste, video script): `docs/google-verification.md`.
- OAuth client **GLIO web** (Web application), redirect URI `https://www.glioagency.org/integrations/google/callback`. Vercel: `GOOGLE_ADS_CLIENT_ID` (plain), `GOOGLE_ADS_CLIENT_SECRET` (Secret).
- **Note (2026-11-30):** the client secret was shown in a screenshot when the client was created; the owner chose to keep it. To replace it: Clients → GLIO web → Add secret → update Vercel → disable and delete the old secret.
- First real test: connect a client with Google Ads spend; the picker lists its accounts (through the manager if the agency uses one); compare 7 days of cost, clicks, conversions and conversion value per campaign with the Google Ads UI (same date range, account time zone).

## Zid store connection (store sales, ADR-039)

Read-only. One store per client (Zid or Salla, ADR-073). Setup (owner, once):

1. Sign in to the Zid Partner Dashboard (partner.zid.sa). If you don't have a partner account yet, register one; use an email that isn't the store's login (e.g. dev@glioagency.org).
2. **My Apps → Create Application → Private Application.** Name "GLIO" (Arabic and English), category Analytics/Reports, maintainer email info@glioagency.org. If it asks which store, give WAKE UP's Store ID (Zid dashboard → Settings).
3. **App scopes:** only *Orders: read* (`orders.read`) and *Store details: read* (`third_store_details_read`). Justification: "Read-only daily sales totals to compare with advertising results; customer details are not stored."
4. **App links:** Application URL `https://www.glioagency.org`, Redirection URL `https://www.glioagency.org/integrations/zid/start`, Callback URL `https://www.glioagency.org/integrations/zid/callback` (exactly; a mismatch fails at the token exchange).
5. **General settings → API keys:** copy *Client ID* and *Client secret* with the copy icons. In Vercel add `ZID_CLIENT_ID` (type Config) and `ZID_CLIENT_SECRET` (type **Secret**), Production, then redeploy. Diagnostics shows "ZID_CLIENT_ID / ZID_CLIENT_SECRET: set".
6. Sign in to WAKE UP's Zid store dashboard in the same browser, open the client in GLIO, **Store sales (Zid) → Connect Zid store**, approve on Zid's page. GLIO syncs the last 30 days.

If Zid instead sends you to `/integrations/zid/start` (e.g. after activating the app from Zid), choose the client there.

**First real connection — verify before relying on it:** for 3 recent days, compare GLIO's Orders and Gross for each day with the Zid dashboard's orders report for the same day. Differences to look for: day boundaries (time zone of `date_from`/`date_to`), cancelled/voided handling, partial refunds. Record the result here.

Daily store job (`/api/cron/stores`, 05:30 UTC = 08:30 Riyadh, separate from the main daily job): refreshes the store's tokens when older than 30 days (Zid's refresh token lives 1 year) and syncs the last 30 days within ~40 s (leaving time for the store alerts, ADR-069), missing days first, then the others newest first (later cancellations and refunds). A busy store fills in over a few runs or presses of "Sync store sales" (45 s each). A refused sign-in (app uninstalled) marks the store "needs reconnecting".

**First real connection (WAKE UP, 2026-11-28):** connected; scopes had to be Store Core Details + Orders (not Store Business Details); raw totals carry residue (e.g. `110.00009950243000`), handled via Zid's displayed total (ADR-039 amendment 2). First 3 days: 854 orders, SAR 101,569.74 net, 2 cancelled. Orders displayed in another currency (e.g. KWD) are counted at the SAR amount the store charged (ADR-039 amendment 3).

**Verified against Zid's own dashboard (2026-11-28), 29 Oct – 27 Nov 2026:** orders 4,541 (Zid) vs 4,541 (GLIO), exact; total sales after discount incl. VAT SAR 541,203.85 (Zid) vs 541,203.55 (GLIO), a SAR 0.30 difference (0.00006%, sub-halala residue in Zid's own sum). Day boundaries (Asia/Riyadh) and the cancelled-order rule match. GLIO reported SAR 0.00 refunded: confirmed, WAKE UP has no customer return requests in Zid at all (2026-11-28). Zid's API has no list of return orders; a processed return changes the original order to `reversed` / `partially_reversed`, which GLIO reads (full returns deducted, partial ones flagged). When a partial return first appears, calibrate exact deduction against that order (credit notes `/orders/{id}/credit-notes` are documented only for cancelled/modified orders). Refunds made outside Zid (payment provider, bank transfer) are not visible.

## Zid App Market (ADR-079)

A second Zid app, public, next to the private one (which keeps serving WAKE UP's existing connection). Setup (owner, once):

1. **Partner Dashboard → My Apps → Create Application → Public Application.** Name "GLIO" (Arabic and English; no "Zid" in the name, no Zid logo), up to 3 categories (Marketing, Analytics/Reports), maintainer email info@glioagency.org.
2. **Scopes:** only *Orders: read* and *Store Core Details: read* (as the private app). Not *Embedded apps*, not *Subscription*. Justification (50–200 characters): "Reads order totals to show daily store sales next to ad spend and real ROAS. Customer details are never stored."
3. **App links:** Application URL `https://www.glioagency.org/app` · Redirection URL `https://www.glioagency.org/integrations/zid/install` · Callback URL `https://www.glioagency.org/integrations/zid/callback`.
4. **Vercel → Environment Variables (Production), then redeploy:** `ZID_MARKET_CLIENT_ID` (Config), `ZID_MARKET_CLIENT_SECRET` (**Sensitive**), `ZID_WEBHOOK_SECRET` (**Sensitive**, a random value of at least 32 characters you make on your own computer, e.g. `openssl rand -hex 32`; never paste it in a chat). From then on "Connect Zid store" in GLIO uses the App Market app.
5. **Webhooks:** URL `https://www.glioagency.org/api/zid/events`, header `X-Glio-Webhook-Secret` = the same value as `ZID_WEBHOOK_SECRET`. Events: `app.market.application.authorized`, `.install`, `.uninstall`, and `app.market.subscription.active`, `.warning`, `.suspended`, `.expired`, `.renew`, `.upgrade`, `.refunded`. Each must be ticked; unticked events are never sent.
6. **Plans:** all recurring, in Arabic and English (name ≤ 50 characters, description 50–300, 1–5 features). At least one plan with a free trial (Zid's reviewers need a free plan or a trial). Every paid plan gives the full product for now (no tiers in GLIO yet).
7. **Test on a development store** (Zid checks for an installation first): Activate → Zid's permission page → GLIO setup page "Zid store connected — GLIO setup required" → create an account (confirmation email) → back on the setup page → *Create the workspace* → the store's page with the first 30 days. Then: uninstall in Zid (the store shows "needs reconnecting", the workspace shows "plan ended"), install again (back to normal without any step in GLIO), and the Partner Dashboard webhook log shows 200 for each event. A webhook answered 401 means the header value and `ZID_WEBHOOK_SECRET` differ.
8. **Order events (ADR-081, after Zid's return of 2026-12-23):** in the app's scopes add **Webhooks (Read and Write)** next to Orders read and Store Core Details read, and extend the scope justification: "Webhooks: GLIO subscribes each store to order events (new order, status, payment, refund) so its store sales update as soon as an order changes." Nothing to add in the Webhooks tab (that tab is for app events only; GLIO subscribes order events per store itself). Check on a development store installed after the change: place an order, wait a few seconds, refresh GLIO's store page: "Today so far" shows it with "updated automatically by Zid's event: new order"; cancel it in Zid, refresh: the order leaves Today so far and "Cancelled orders 1" appears. Vercel logs show `zid_order_webhooks` (subscribed, 4 events) after the first sync and `zid_order_event` per delivery; `zid_order_webhooks_failed` with `ZID_SCOPE_MISSING` means the store's token lacks the scope: the scope wasn't **saved** ("Save scopes", then refresh to check it stayed) or the store was installed before it was added. Fix the scope, then in the store: My apps → Deactivate → Activate; Zid's Activate dialog must list "Webhooks (Read & Write)". Done 2026-12-26 on development store 3322342: subscribed 11:48 after the reinstall; status Preparing and Cancelled both reached GLIO within seconds.
8. **Submit** (Publish tab) with test login details for the reviewers if they ask, and the listing (description, icon, screenshots, video).

How it works: Activate opens Zid's permission page at once; the callback exchanges the code. A store GLIO already has gets the new tokens (reinstall, new permissions) and the merchant sees "Your store is reconnected". A new store waits as a pending install (7 days) while the merchant creates an account or signs in; sign-up is allowed only for that browser (invite-only stays for everyone else). The merchant's own workspace is marked as paid through Zid and pauses when the plan ends (suspended, expired, refunded, uninstalled, or the end date passed by over a day); renewing in Zid brings it back. Agencies' workspaces and WAKE UP's are never paused by this. Unfinished installs are removed by the daily job.

Zid's documentation: docs.zid.sa → Public Apps OAuth Requirements, Test your app before you submit, Subscription and app events, Creating a plan.

**Status (2026-12-17).** Partner account info@glioagency.org (partner 12217). Public app **"GLIO Marketing" / جليو**, app 9406, client ID 9242 ("GLIO" was taken by the private app 9052, which WAKE UP's connection uses: never edit or delete it). Category Tracking & Attribution, tag AI-Powered (remove it unless `ANTHROPIC_API_KEY` is set: the listing must not claim AI commentary while reports use the template). Scopes Orders read + Store Core Details read. App details saved with the texts, icon and a temporary Arabic cover image from `docs/zid-listing/` (real screenshots from a test client with synthetic figures replace it before review). Webhook group saved (10 events, header set). Vercel: the three variables set, diagnostics "set"; checked live: `/api/zid/events` answers 401 without the header, `/integrations/zid/install` redirects to Zid with client 9242. Plan "GLIO Monthly" / جليو الشهري saved: 299 SAR a month (merchants see 343.85 with 15% VAT), 14-day trial. **Development-store test (2026-12-17/18), passed:** dev store 3316101 "GLIO Test Store" → Select plan (trial) → Zid permission page (Store Core Details read, Orders read) → GLIO setup page → new account (a fresh email; an existing one gets no confirmation email, by Supabase's design) → workspace "GLIO Test Store" created, `workspace_billing` row for 3316101; `zid_market_stores`: installed, plan جليو الشهري, Free Trial, active, end 2026-12-31, last event install. Four rough spots fixed the same day (home page back to setup for an unfinished install, "Not you?", "already set up" page, sidebar sign-in). **Uninstall/reinstall (2026-12-18), passed:** uninstall at 16:30 → `installed=false`, last event uninstall, store `needs_reauth` / `ZID_UNINSTALLED`, tokens deleted (0); reinstall at 16:34 → "Your store is reconnected" page, `installed=true`, last event install, store `active`, error cleared, one new token row. The reconnected page now offers Sign in when nobody is signed in. **Listing screenshots (2026-12-18):** 8 Arabic + 8 English real GLIO pages with synthetic figures in `docs/zid-listing/screenshots/` (how they were made: its README); they replace the temporary cover image, which is removed. Uploaded in App details (8 Arabic, 8 English). **Partnership (checked 2026-12-19):** onboarding as a company (the establishment on the CR; company name must match the CR, not its number), VAT-registered: No, Khobar national address; agreements signed for GLIO Marketing (2026-12-17) and GLIO (2026-11-28); bank account (Al Rajhi, establishment's account, SWIFT filled, no tax document); document verification Unverified (holds payouts only). Client ID 9242 confirmed in General settings. **Submitted for review 2026-12-19; status In review** (the listing can't be edited until it is withdrawn). While in review: don't change the install, setup or sign-up flow; answer reviewers at info@glioagency.org. Open points a reviewer may raise: support channel (Zid lists phone, WhatsApp, Telegram or a support portal; an email link alone may be returned; the public support page https://www.glioagency.org/support was added 2026-12-19 for the listing's Support channel URL, email only as before), and Google Ads still shows Google's "unverified app" screen though the descriptions mention Google. **VAT (resolved 2026-12-19, from Zid's partner help article "App Payouts"):** the 15% merchants see (299 → 343.85) is Zid's own VAT, because Zid sells the plan to the merchant. GLIO's share is worked out on the price without VAT (Partner Share = amount paid excluding VAT × partner rate), so GLIO receives no VAT and charges none. Zid sets a 15% VAT rate on a partner only after verifying a VAT certificate; until then GLIO's monthly invoices to Zid carry no VAT. Keep Partnership "VAT-registered: No" and the bank page's tax document empty (Zid's finance team checks that they agree). When GLIO registers for VAT (mandatory above SAR 375,000 taxable supplies in 12 months, optional above SAR 187,500; Zid payouts count), change the answer to Yes with the 15-digit number and upload the certificate on the bank page in the same sitting, then add VAT to invoices from that date. Still to confirm in the signed agreement: whether the 20% default rate is GLIO's share or Zid's commission.

## Salla store connection (store sales, ADR-073)

Read-only. One store per client (Zid or Salla). Connected to a Salla demo store only (2026-12-10); no GLIO client sells on Salla yet (they use Zid).

**Before connecting a real client store:** ask Salla Partners support (support@salla.dev or the Partners Telegram) whether a **private, unpublished app may use Custom Mode on a live merchant store**, or whether Easy Mode (webhook delivery of tokens) is required. Salla's docs say Easy Mode is "the only way allowed for published apps" and describe Custom Mode for testing. Record the answer here. Until then, test on the demo store only.

Setup (owner, once):

1. Sign in to Salla Partners (portal.salla.partners) with the GLIO partner account (not a merchant login).
2. **My Apps → Create App → Private App.** Name "GLIO" (Arabic and English), category Analytics, contact info@glioagency.org.
3. **App Keys → OAuth mode: Custom Mode.** **Callback URL:** `https://www.glioagency.org/integrations/salla/callback` (exactly; a mismatch fails at the token exchange).
4. **App Scope:** tick **Orders: read only**. GLIO asks for `offline_access` itself on the permission page. Salla's docs name no scope for store details (`/store/info`): start with Orders only; if the first connection fails with SALLA_SCOPE_MISSING, the Vercel log line `salla_connect_failed` names the scope Salla wants (e.g. a settings read scope): tick **only that, read only**, save, and connect again. Record the scope here. Leave everything else unticked; GLIO never writes to the store.
   *Recorded 2026-12-10 (demo store):* the working set is **Basic Information: read only** (ticked by default) **+ Orders: read only** (App Scope shows 2 / 24). The first attempt, made before the Orders scope was saved, got 401 on `/store/info` with no scope named (SALLA_UNAUTHORIZED); after saving both scopes and connecting again it worked. The `salla_connected` log line now records the scopes Salla granted (`granted_scope`).
5. **Webhooks / Notifications:** none needed in Custom Mode.
6. **App Trusted IPs:** leave empty (Vercel's addresses change).
7. Copy the **Client ID** and **Client Secret** from App Keys straight into **Vercel → Settings → Environment Variables (Production)**: `SALLA_CLIENT_ID`, `SALLA_CLIENT_SECRET` (mark Sensitive). Optional: `SALLA_REDIRECT_URI` only if the callback differs from the default above. Never paste them into chat, email or code. Redeploy. Diagnostics shows "SALLA_CLIENT_ID / SALLA_CLIENT_SECRET: set".
8. **App Testing → create a demo store** (OTP `1111` if asked), place a few test orders on its storefront (one paid, one cash on delivery, one cancelled, one returned/restored if possible).
9. Sign in to the demo store's dashboard in the same browser, open a **test client** in GLIO, **Store sales → Connect Salla store**, approve on Salla's page. GLIO syncs the last 30 days. If Salla sends you to `/integrations/salla/start` instead, choose the client there.

Note: the store syncs **complete days only** (up to yesterday, Riyadh). Test orders placed today show up after tomorrow's daily job (08:30 Riyadh), or after pressing Sync on the store card tomorrow.

**First connection — verify before relying on it** (demo store, then the first real store): for each test day compare GLIO's Orders, Gross and Cancelled with Salla's orders list for the same day. Check, and record here: (a) day boundaries: an order placed just after midnight Riyadh lands on the right day. GLIO asks for the day before to the day after and keeps the day's orders (ADR-074), so the stored payload's `outside_day` is normally the two neighbouring days' orders, not an error; (b) a cancelled and a failed-payment order are left out; (c) a returned (`restored`) order is deducted; (d) for a partial refund, what `refund_amount` in the stored payload holds, before deciding whether to deduct it.

Daily store job (`/api/cron/stores`, 08:30 Riyadh): refreshes the Salla tokens when the last refresh is over 7 days old or the access token has under 5 days left (access token 14 days, refresh token 1 month, **single use**), then syncs the last 30 days. If the job doesn't run for about 3 weeks, the refresh token expires and the store must be reconnected. A refused refresh (SALLA_TOKEN_FAILED) or sign-in (SALLA_UNAUTHORIZED: app uninstalled, token revoked) marks the store "needs reconnecting" and raises the store alert. SALLA_TOKEN_UNAVAILABLE (Salla's sign-in service busy or down) does not: the next daily run tries again; reconnect only if it repeats for days and then turns into SALLA_TOKEN_FAILED. Error codes: SALLA_UNKNOWN_STATUS / SALLA_BAD_DATE / SALLA_MIXED_CURRENCY / SALLA_BAD_RESPONSE mean GLIO refused figures it couldn't read safely: only that day is skipped, the other days still sync (Vercel log `store_day_refused` names the day and the order); look at the order and decide before changing the rules (ADR-073, ADR-074).

## Profitability (break-even ROAS)

- Client page → "Profitability" (owners/managers): enter the client's approximate gross margin (%). GLIO shows break-even ROAS (100 ÷ margin), the period's ROAS, and an estimated gross profit after ad spend (TikTok-credited purchase value × margin − spend). The ROAS tile says "Break-even X · above/below break-even"; each campaign's ROAS is marked ▲ (above) or ▼ (below). Audit: `client.margin_updated`. ADR-035.

## Data retention and client deletion

- **Delete a client** (owners): client page → "Delete client" at the bottom → type the client's name → "Delete client and all its data". Removes everything with that client's id (ad accounts, tokens in Vault, synced data, reports, share links, email schedule and log, unsubscribes, approvals, settings, client viewers). Audit: `client.deleted` with the name and record counts. Logs: `client_deleted` / `client_delete_failed`. Nothing changes in the TikTok account; to also cut GLIO's access there, the advertiser removes the app in TikTok.
- **Retention purge**: step 5 of `/api/cron/daily` calls `purge_expired_data()` (migration 0013): invitations 90 days after accepted/cancelled/expired, report delivery rows after 24 months. Result in the `daily_job` log as `purged`.
- Not deleted: the audit log (append-only). Whole workspace or user account deletion: on request (info@glioagency.org) until built.

## TikTok Marketing API app

- Developer account on the TikTok for Business developer portal (business-api.tiktok.com/portal), signed in with info@glioagency.org. Developer registration submitted 2026-11-22 (company: the legal name on the CR, website https://www.glioagency.org, location Saudi Arabia, region EMEA, services: Campaign Management, Reporting, Ad Measurement, Accounts).
- App **GLIO** (Marketing API) submitted 2026-11-22, status **Pending** (TikTok says up to 3 days).
  - Advertiser redirect URL: `https://www.glioagency.org/integrations/tiktok/callback` (must match exactly, with `www`).
  - Scopes: Ad account management, Ads management, Reporting. Nothing else; request more (e.g. Pixel management) only with a reason.
- **2026-11-24: developer profile rejected** (fields: Account type, Company Name, Company Website): "your company name doesn't match your email domain or company website". Fix: the website now names the legal entity next to the brand (footer, about, privacy, terms) with the CR number (ADR-027); then Update Application on the profile with the Description below, and resubmit the app once the profile is approved.
  - **2026-11-24 resubmitted:** profile as **Technology Company** (company name = legal name, website https://www.glioagency.org, location Saudi Arabia, region EMEA), with a "how we use TikTok data" description; then the **GLIO** app resubmitted (app description under 500 characters; scopes Ad account management, Ads management, Reporting): status **Pending**.
  - **2026-11-25 app rejected:** "description doesn't align with your scope of permission" (all permissions of three groups had been requested). **Resubmitted the same day, Pending**, with only what GLIO calls (select v1.3 in the portal's version dropdown to see the v1.3 API lists):
    - Ad account management → Ad account information → **Read ad account information** (`/advertiser/info/`; `/oauth2/advertiser/get/` comes with the group)
    - Ads management → Campaign → **Read campaigns** and **Create and update campaigns** (no update-only item exists; GLIO never creates campaigns)
    - Reporting → **Consolidated report** (contains `/report/integrated/get/` in v1.3; not "Ad insight report")
    - App description (495/500): "GLIO (glioagency.org, Sutoor AlMustaqbaliyya Agency for Commercial Services, CR 7042386917) lets advertisers connect their TikTok ad accounts. We use /oauth2/advertiser/get/ and /advertiser/info/ to list accounts; /report/integrated/get/ for daily campaign reports in dashboards and emailed reports; /campaign/get/, /campaign/status/update/ and /campaign/update/ to pause/enable a campaign or change its daily budget, only after the advertiser approves each change. GLIO never creates campaigns."
    - **2026-11-25: app APPROVED** (status Approved, Online). App ID 7712114410013065224 (not secret). The Secret stays only in the TikTok portal and Vercel.
  - **2026-11-25: first real connection** (owner's own ad account, 1 account): OAuth → first 30-day sync → reconciliation "Matches the platform". A first attempt failed with "request expired" (the 10-minute OAuth window; now 30 minutes).
  - **2026-11-25: verified against TikTok Ads Manager** (same account, 26 Oct – 24 Nov 2026, Campaign table total, deleted/paused campaigns included): spend matched to the halala and cost per conversion matched exactly. Ads Manager shows purchase value / ROAS, which GLIO does not fetch yet (ROAS shows "Not provided by platform").
  - **2026-11-26: first real change through GLIO** (owner's account): a daily-budget change on a paused campaign was proposed, approved and executed via `/campaign/update/`, checked in Ads Manager, then undone through GLIO and checked again. Reported OK by the owner.
  - **2026-11-25: `GLIO_DEMO_MODE` turned off in production** (real client data present; the "Load demo data" buttons are gone).
  - **2026-11-26: TikTok answer for a period with no ads confirmed** (10–25 Sep 2026, owner's account): one account-totals row with spend "0.00" and impressions "0"; reconciliation "Matches the platform". Quiet days appear as zero rows per campaign.
  - Lesson for other platforms: request only the permissions the code calls, and name each API and its purpose in the description.
  - **2026-11-29: ad-group permissions requested** (ADR-045): Ads management → Ad group → **Read Ad Groups** + **Create and update ad groups** (Ads management now 4). Reason given (495 chars): budgets live on ad groups; `/adgroup/get/` to read daily budgets/status, `/adgroup/budget/update/` only, after the advertiser approves each change; GLIO never creates campaigns or ad groups. Status: **under review**. After approval: each advertiser reconnects ("Connect more accounts or reconnect") so the token carries the new permissions.
  - Profile description used for the first resubmission attempt: "GLIO (glioagency.org) is the trading name of Sutoor AlMustaqbaliyya Agency for Commercial Services, Commercial Registration 7042386917, Kingdom of Saudi Arabia. The legal name, brand and CR number are shown together in the footer of glioagency.org and in its privacy policy. Our email domain is glioagency.org. We are a digital marketing agency that manages TikTok advertising for Saudi businesses; our platform at glioagency.org reads reporting data and, only after a client's approval, changes campaign status or budgets on the ad accounts our clients authorise."
- After approval the portal shows the **App ID** and **Secret**. Put them in Vercel as `TIKTOK_APP_ID` (Config) and `TIKTOK_APP_SECRET` (**Secret**); never in chat, code or logs.
- **Connection flow (built 2026-11-22, ADR-016):** client page → "Connect TikTok" → TikTok authorization → `/integrations/tiktok/callback` → accounts attached to the client, token in Supabase Vault → **the last 30 days are synced right away** (ADR-030; if that fails the accounts stay connected and the page says why) → the daily job keeps the last 7 days fresh; "Sync TikTok data" syncs any other period.
- **Disconnect (ADR-034):** TikTok accounts card → "Disconnect" (owners/managers) → confirm. The account stays (status disconnected, history and reports kept); its credential is removed; open change requests are cancelled; the token is revoked at TikTok (`/oauth2/revoke_token/`) and deleted from Vault unless another connected account shares it. "Connect TikTok" again reactivates it. Audit `ad_account.disconnected` (metadata `token`: revoked / kept_shared / revoke_failed). To delete the data too, delete the client.
- **Several ad accounts on one TikTok login (ADR-032):** after TikTok's approval, GLIO shows "Choose the ad accounts": accounts already on this client are ticked, accounts on another client can't be chosen, nothing is attached until "Connect the chosen accounts". The choice expires after 30 minutes (the daily job deletes expired ones and their tokens). One authorised account is attached directly. Logs: `tiktok_connect_cancelled`.
- **Today so far (ADR-033):** a provisional panel at the top of the client page (clients with a connected, non-demo TikTok account). Opening the page refreshes today from TikTok when the stored figures are older than 10 minutes (bounded to 8 s; the rest finishes in the background); "Refresh" forces it (at most once a minute); the page re-renders itself every 10 minutes while open. Per campaign: spend, purchase value, ROAS, conversions, clicks for the day so far; per hour: spend, clicks, conversions (TikTok has no hourly purchase value), with yesterday's hours (fetched once after midnight) as a dashed line. Stored in `metric_intraday` + `sync_runs` kind `intraday`; never in reports, emails, share links or reconciliation. Purged after 14 days with their raw responses. Logs: `intraday_refresh_failed`; Diagnostics lists "Today refreshes" failures separately.
- **What the client page shows before figures exist:** not connected → "Connect TikTok"; connected but never synced → "Sync this period"; synced but no activity in the period → "No ad activity", with the last sync time. Each connected account shows its last sync time, or the last failure with its hint. Logs: `tiktok_first_sync_failed`.
- **Before the first real connection:**
  1. Check Vault in the Supabase SQL editor: `select exists (select 1 from pg_extension where extname = 'supabase_vault') as vault_on;` expect `true`. If `false`, enable it under Database → Extensions (supabase_vault). **Checked 2026-11-22 on the Frankfurt project: `true`.**
  2. Add `TIKTOK_APP_ID` (Config) and `TIKTOK_APP_SECRET` (Secret) in Vercel, then redeploy.
  3. Connect one real account, sync a short period, and compare the dashboard with TikTok Ads Manager (spend, impressions, clicks, conversions per day; the reconciliation badge should say "Matches the platform"). The API details were checked against TikTok's docs on 2026-11-24 (ADR-028); the two remaining `TODO(verify)` items in `packages/connectors/src/tiktok/api.ts` (totals row for an inactive range, advertiser/info id limit) are settled on this first account.
- TikTok error codes: `tiktok_40001`/`40102`/`40104`/`40105`/`40106` = authorisation expired or revoked (connect again); `tiktok_40016`/`40100`/`40133`/`5xxxx`/`60001` = throttled or TikTok down (retried, then try later); `tiktok_40119` = developer and advertiser not the same company.
- **Purchase value and ROAS (ADR-031):** the sync also fetches `total_complete_payment_rate` (Ads Manager "Purchase value (website)") and, only for the archive, `complete_payment_roas`. ROAS = purchase value / spend. Rows synced before 2026-11-25 have no purchase value: until those days are synced again, ROAS for a period that includes them shows "Not provided by platform for some days". Fix: client page → choose the period → "Sync TikTok data" (note: it syncs the dates on screen; after this change, "Last 90 days" → Sync once). Tiles then say "Missing for some days: sync this period" instead of "Not provided".
- Error codes on the client page: `TIKTOK_NOT_CONFIGURED` (Vercel variables missing), `TIKTOK_CANCELLED` (not approved on TikTok), `TIKTOK_NO_ACCOUNTS`, `3F000` / `42883` (Vault not enabled), `tiktok_<n>` (TikTok API error code).

## Apply migrations to Supabase

Migrations live in `supabase/migrations/` and are applied in filename order. They are **not** applied automatically by merging.

1. Review the SQL.
2. Apply it with the Supabase CLI (`supabase db push`) or by pasting it into the Supabase SQL editor.
3. Run the diagnostic below and confirm the expected result. "Success. No rows returned" only means the statement ran; the diagnostic proves the schema changed.

### Diagnostic for 20261116000001_tenancy

```sql
select
  (select count(*) from pg_tables where schemaname = 'public'
     and tablename in ('workspaces','clients','memberships','ad_accounts',
                       'ad_account_credentials','approval_requests','audit_log')) as tables,      -- expect 7
  (select bool_and(rowsecurity) from pg_tables where schemaname = 'public'
     and tablename in ('workspaces','clients','memberships','ad_accounts',
                       'ad_account_credentials','approval_requests','audit_log')) as rls_on,      -- expect true
  (select count(*) from pg_policies where schemaname = 'public') as policies,                    -- expect 20
  (select count(*) from pg_trigger where tgname like 'audit_log_no_%') as audit_triggers;        -- expect 3
```

### Diagnostic for 20261117000001_service_role_grants

```sql
select
  has_table_privilege('service_role', 'public.ad_account_credentials', 'select')
    and has_table_privilege('service_role', 'public.audit_log', 'insert')
    and not has_table_privilege('service_role', 'public.audit_log', 'delete')  as server_grants_ok,  -- expect true
  not has_table_privilege('anon', 'public.clients', 'select')
    and not has_table_privilege('authenticated', 'public.ad_account_credentials', 'select') as locked_down;  -- expect true
```

### Diagnostic for 20261118000001_sync_and_metrics

```sql
select
  (select count(*) from pg_tables where schemaname = 'public'
     and tablename in ('sync_runs','raw_platform_payloads','metric_daily'))                 as m2_tables,       -- expect 3
  (select bool_and(rowsecurity) from pg_tables where schemaname = 'public'
     and tablename in ('sync_runs','raw_platform_payloads','metric_daily'))                 as m2_rls_on,       -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                            as policies,        -- expect 23
  (select count(*) from pg_trigger where tgname like 'raw_payloads_no_%')                  as raw_triggers,    -- expect 3
  has_table_privilege('authenticated', 'public.metric_daily', 'select')
    and not has_table_privilege('authenticated', 'public.metric_daily', 'insert')
    and has_table_privilege('service_role', 'public.metric_daily', 'insert')               as metrics_server_write_only; -- expect true
```

### Diagnostic for 20261119000001_reconciliation

```sql
select
  to_regclass('public.reconciliation_checks') is not null
    and to_regclass('public.reconciliation_latest') is not null                                   as m3_objects,     -- expect true
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'reconciliation_checks') as m3_rls_on, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                   as policies,       -- expect 24
  (select count(*) from pg_trigger where tgname like 'reconciliation_checks_no_%')               as log_triggers,   -- expect 3
  (select coalesce(array_to_string(reloptions, ','), '') like '%security_invoker=true%'
     from pg_class where oid = 'public.reconciliation_latest'::regclass)                          as view_uses_rls;  -- expect true
```

### Diagnostic for 20261120000001_reports_and_commentary

```sql
select
  to_regclass('public.ai_commentary') is not null
    and to_regclass('public.report_snapshots') is not null                                   as m5_tables,        -- expect true
  (select bool_and(rowsecurity) from pg_tables where schemaname = 'public'
     and tablename in ('ai_commentary', 'report_snapshots'))                                as m5_rls_on,        -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                            as policies,         -- expect 26
  (select count(*) from pg_trigger
     where tgname like 'ai_commentary_no_%' or tgname like 'report_snapshots_no_%')        as record_triggers;  -- expect 6
```

### Diagnostic for 20261122000001_report_emails

```sql
select
  to_regclass('public.report_schedules') is not null
    and to_regclass('public.report_deliveries') is not null                                  as m6_tables,      -- expect true
  (select bool_and(rowsecurity) from pg_tables where schemaname = 'public'
     and tablename in ('report_schedules', 'report_deliveries'))                            as m6_rls_on,      -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                            as policies,       -- expect 31
  (select count(*) from pg_trigger where tgname like 'report_deliveries_no_%')             as log_triggers;   -- expect 3
```

### Diagnostic for 20261122000002_approvals

```sql
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'approval_requests'
     and column_name in ('ad_account_id', 'before_state', 'after_state', 'undo_of', 'expires_at'))      as new_columns,      -- expect 5
  to_regclass('public.client_guardrails') is not null                                                    as guardrails_table, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                         as policies,         -- expect 34
  has_function_privilege('authenticated', 'public.decide_approval(uuid, boolean, text)', 'execute')
    and not has_table_privilege('authenticated', 'public.approval_requests', 'update')                  as decisions_locked; -- expect true
```

### Diagnostic for 20261123000001_notifications

```sql
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
          and table_name = 'approval_requests' and column_name = 'notified_at')               as notified_column,  -- expect true
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'notification_settings') as settings_rls, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                as policies;         -- expect 38
```

### Diagnostic for 20261123000002_invitations

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'invitations')     as invitations_rls,  -- expect true
  to_regprocedure('public.accept_invitation(text)') is not null
    and to_regprocedure('public.invitation_preview(text)') is not null                             as functions,        -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                    as policies,         -- expect 41
  not has_table_privilege('authenticated', 'public.invitations', 'delete')                           as no_delete;        -- expect true
```

### Diagnostic for 20261124000001_suggestion_settings

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'suggestion_settings') as settings_rls, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                         as policies;     -- expect 45
```

### Diagnostic for 20261124000002_report_shares

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'report_shares') as shares_rls, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                   as policies;   -- expect 48
```

### Diagnostic for 20261124000003_report_unsubscribes

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'report_unsubscribes') as unsub_rls,   -- expect true
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'report_deliveries'
          and column_name = 'unsubscribe_token_hash')                                                    as token_column, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                         as policies;     -- expect 49
```

### Diagnostic for 20261124000004_retention

```sql
select
  exists (select 1 from pg_proc where proname = 'purge_expired_data')               as purge_fn,          -- expect true
  has_table_privilege('service_role', 'public.report_deliveries', 'DELETE')           as server_can_delete, -- expect false
  (select count(*) from pg_policies where schemaname = 'public')                      as policies;          -- expect 49
```

### Diagnostic for 20261125000001_purchase_value

```sql
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'metric_daily'
          and column_name = 'purchase_value_minor')                                               as value_column, -- expect true
  (select pg_get_constraintdef(oid) like '%purchase_value%' from pg_constraint
    where conname = 'reconciliation_checks_metric_check')                                         as recon_metric, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                  as policies;     -- expect 49
```

### Diagnostic for 20261126000001_pending_connections

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'pending_ad_connections') as pending_rls,   -- expect true
  has_table_privilege('authenticated', 'public.pending_ad_connections', 'SELECT')                           as users_can_read, -- expect false
  (select count(*) from pg_policies where schemaname = 'public')                                            as policies;       -- expect 49
```

### Diagnostic for 20261126000002_intraday

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'metric_intraday')   as intraday_rls,  -- expect true
  (select pg_get_constraintdef(oid) like '%intraday%' from pg_constraint
    where conname = 'sync_runs_kind_check')                                                            as intraday_kind, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                       as policies;      -- expect 50
```

### Diagnostic for 20261127000001_client_economics

```sql
select
  (select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'client_economics') as economics_rls, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                      as policies;      -- expect 54
```

### Diagnostic for 20261127000002_account_deletion

```sql
select
  (select count(*) from pg_constraint where confrelid = 'auth.users'::regclass
     and connamespace = 'public'::regnamespace)                                              as fks_to_users,       -- expect 3 (all ON DELETE CASCADE)
  has_column_privilege('service_role', 'public.invitations', 'revoked_at', 'UPDATE')         as server_can_cancel,  -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                              as policies;           -- expect 54
```

### Diagnostic for 20261127000003_revenue_sources

```sql
select
  (select count(*) from information_schema.columns where table_schema = 'public'
     and column_name in ('app_purchase_value_minor', 'shop_revenue_minor'))                 as new_columns,    -- expect 4
  exists(select 1 from information_schema.columns where table_schema = 'public'
     and table_name = 'client_economics' and column_name = 'value_sources')                 as sources_column, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                             as policies;       -- expect 54
```

### Diagnostic for 20261127000004_store_sales

```sql
select
  (select count(*) from pg_tables where schemaname = 'public'
     and tablename in ('store_connections', 'store_credentials', 'store_payloads', 'store_sales_daily') and rowsecurity) as store_tables_rls, -- expect 4
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'store_credentials')                  as credential_policies, -- expect 0
  (select count(*) from pg_policies where schemaname = 'public')                                                     as policies;            -- expect 57
```

### Diagnostic for 20261127000005_snapchat

```sql
select
  pg_get_constraintdef(oid) like '%snapchat%'                       as picker_allows_snapchat, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')    as policies                -- expect 57
from pg_constraint where conname = 'pending_ad_connections_platform_check';
```

### Diagnostic for 20261129000001_adgroup_budgets

```sql
select
  (select pg_get_constraintdef(oid) like '%adgroup.budget%' from pg_constraint where conname = 'approval_requests_kind_check')        as kind_ok,   -- expect true
  (select pg_get_constraintdef(oid) like '%adgroup%' from pg_constraint where conname = 'approval_requests_target_type_check')       as target_ok, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                                    as policies;  -- expect 57
```

### Diagnostic for 20261130000001_meta

```sql
select
  (select pg_get_constraintdef(oid) like '%meta%' from pg_constraint where conname = 'pending_ad_connections_platform_check') as picker_ok, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                              as policies;   -- expect 57
```

### Diagnostic for 20261130000002_token_expiry

```sql
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ad_account_credentials' and column_name = 'expiry_notified_at') as credentials_ok, -- expect true
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pending_ad_connections' and column_name = 'token_expires_at')    as picker_ok,      -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                                                                   as policies;       -- expect 57
```

### Diagnostic for 20261201000001_google_ads

```sql
select
  (select pg_get_constraintdef(oid) like '%google_ads%' from pg_constraint where conname = 'pending_ad_connections_platform_check') as picker_ok, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                                    as policies;  -- expect 57
```

### Diagnostic for 20261205000001_onboarding

```sql
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'client_onboarding') as onboarding_ok, -- expect true
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'onboarding_items')  as items_ok,      -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                       as policies;      -- expect 65
```

### Diagnostic for 20261208000001_two_step

```sql
select
  (select public.session_mfa_ok())                                                                    as check_ok, -- expect true
  (select count(*) from pg_policies where schemaname = 'public' and policyname = 'two_step_required') as two_step, -- expect 30
  (select count(*) from pg_proc where proname in ('decide_approval', 'accept_invitation')
                                  and prosrc like '%session_mfa_ok()%')                                as guarded,  -- expect 2
  (select count(*) from pg_policies where schemaname = 'public')                                       as policies; -- expect 95
```

### Diagnostic for 20261209000001_require_two_step

```sql
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'workspaces'
                                                     and column_name = 'require_two_step')            as column_ok, -- expect true
  (select prosrc like '%require_two_step%' from pg_proc where proname = 'ws_role')                      as gate_ok,   -- expect true
  (select count(*) from pg_proc where proname in ('set_workspace_two_step', 'two_step_requiring_workspaces')) as functions, -- expect 2
  (select count(*) from pg_policies where schemaname = 'public')                                        as policies;  -- expect 95
```

### Diagnostic for 20261209000002_client_alerts

```sql
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'client_alerts') as table_ok,  -- expect true
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'notification_settings'
                                                     and column_name = 'alerts_email')                             as column_ok, -- expect true
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'client_alerts')                    as alert_policies, -- expect 2
  (select count(*) from pg_policies where schemaname = 'public')                                                    as policies;  -- expect 97
```

### Diagnostic for 20261210000001_store_alerts

```sql
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'client_alerts'
                                                     and column_name = 'store_connection_id')                     as column_ok,    -- expect true
  (select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'client_alerts'
                                                      and column_name = 'ad_account_id')                          as ad_optional,  -- expect YES
  (select count(*) from pg_constraint where conrelid = 'public.client_alerts'::regclass
     and conname in ('client_alerts_store_fkey', 'client_alerts_store_kind_date_key', 'client_alerts_kind_check'))  as constraints,  -- expect 3
  (select count(*) from pg_policies where schemaname = 'public')                                                  as policies;     -- expect 97
```

### Diagnostic for 20261210000002_break_even_alerts

```sql
select
  (select pg_get_constraintdef(oid) like '%below_break_even%' from pg_constraint
    where conrelid = 'public.client_alerts'::regclass and conname = 'client_alerts_kind_check') as kind_ok,  -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                              as policies; -- expect 97
```

### Diagnostic for 20261210000003_store_break_even_alerts

```sql
select
  (select pg_get_constraintdef(oid) like '%store_below_break_even%' from pg_constraint
    where conrelid = 'public.client_alerts'::regclass and conname = 'client_alerts_kind_check') as kind_ok,  -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                              as policies; -- expect 97
```

### Diagnostic for 20261210000004_alert_settings

```sql
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'client_alert_settings') as table_ok,  -- expect true
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'client_alert_settings')                    as setting_policies, -- expect 5
  (select relrowsecurity from pg_class where oid = 'public.client_alert_settings'::regclass)                                as rls_on,    -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                            as policies;  -- expect 102
```

### Diagnostic for 20261210000005_orders_dropped

```sql
select
  (select pg_get_constraintdef(oid) like '%orders_dropped%' from pg_constraint
    where conrelid = 'public.client_alerts'::regclass and conname = 'client_alerts_kind_check')                         as alerts_ok,   -- expect true
  (select pg_get_constraintdef(oid) like '%orders_dropped%' from pg_constraint
    where conrelid = 'public.client_alert_settings'::regclass and conname = 'client_alert_settings_disabled_kinds_check') as settings_ok, -- expect true
  (select count(*) from pg_policies where schemaname = 'public')                                                       as policies;    -- expect 102
```

### WhatsApp alerts setup (ADR-071)

1. In Meta Business Suite (business.facebook.com) for GLIO's business: WhatsApp Accounts → create a WhatsApp Business account, add a phone number that isn't used in the WhatsApp app, verify it, and set the display name "GLIO". Add a payment method (messages are charged per message).
2. WhatsApp Manager → Message templates → Create template: category **Utility**, name `glio_alerts`, language **Arabic**, body:
   `GLIO: {{1}} في مساحة العمل {{2}}. افتح GLIO لرؤية التفاصيل: https://www.glioagency.org`
   Samples: {{1}} = `3 تنبيهات جديدة تحتاج انتباهك`, {{2}} = `وكالة تجريبية`. Submit and wait for "Active".
3. Business settings → Users → System users: add a system user (Admin), assign it the WhatsApp account (full control) and the app, and generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`, no expiry.
4. Vercel → Settings → Environment Variables (Production): `WHATSAPP_ACCESS_TOKEN` (Sensitive) and `WHATSAPP_PHONE_NUMBER_ID` (WhatsApp Manager → Phone numbers → the number's id, digits only). Redeploy.
5. On Your account → Emails: tick "Alerts on WhatsApp", enter your number, save, press "Send a test message". Errors show a code: WHATSAPP_TEMPLATE_MISSING = template not approved yet or another name/language; WHATSAPP_TOKEN_EXPIRED = new token; WHATSAPP_UNDELIVERABLE = the number isn't on WhatsApp.

### Diagnostic for 20261211000001_whatsapp_alerts

```sql
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'notification_settings'
     and column_name in ('alerts_whatsapp', 'whatsapp_number', 'whatsapp_test_at'))                                as new_columns,  -- expect 3
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'client_alert_deliveries'
     and column_name = 'channel')                                                                                   as channel_ok,   -- expect true
  has_column_privilege('authenticated', 'public.notification_settings', 'whatsapp_test_at', 'UPDATE')               as user_can_reset_test, -- expect false
  (select count(*) from pg_policies where schemaname = 'public')                                                    as policies;     -- expect 104
```

### Diagnostic for 20261211000002_clear_alert_contacts

```sql
select
  exists (select 1 from pg_trigger where tgname = 'memberships_clear_alert_contacts' and not tgisinternal) as trigger_ok,  -- expect true
  has_function_privilege('authenticated', 'public.clear_alert_contacts()', 'execute')                      as users_can_call, -- expect false
  (select count(*) from pg_policies where schemaname = 'public')                                          as policies;   -- expect 104
```

### Diagnostic for 20261211000003_salla_store

```sql
select
  (select pg_get_constraintdef(oid) from pg_constraint
    where conrelid = 'public.store_connections'::regclass and conname = 'store_connections_platform_check') as platform_check, -- expect CHECK ((platform = ANY (ARRAY['zid'::text, 'salla'::text])))
  exists (select 1 from pg_constraint where conrelid = 'public.store_connections'::regclass
    and conname = 'store_connections_client_id_key')                                                     as one_store_per_client, -- expect true
  exists (select 1 from pg_constraint where conrelid = 'public.store_connections'::regclass
    and conname = 'store_connections_client_id_platform_key')                                            as old_key_left,  -- expect false
  (select count(*) from (select client_id from public.store_connections group by client_id having count(*) > 1) x) as clients_with_two_stores, -- expect 0
  (select count(*) from pg_policies where schemaname = 'public')                                          as policies;      -- expect 104
```

### Diagnostic for 20261210000006_alert_deliveries

```sql
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'client_alert_deliveries') as table_ok,  -- expect true
  (select relrowsecurity from pg_class where oid = 'public.client_alert_deliveries'::regclass)                               as rls_on,    -- expect true
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'client_alert_deliveries')                   as delivery_policies, -- expect 2
  (select count(*) from pg_policies where schemaname = 'public')                                                           as policies;  -- expect 104
```

### Diagnostic for 20261211000004_security_hardening

```sql
select
  (select open_signup from public.platform_config)                                                     as open_signup,     -- expect false
  (select relrowsecurity from pg_class where oid = 'public.platform_config'::regclass)                 as config_rls_on,   -- expect true
  has_table_privilege('authenticated', 'public.platform_config', 'select')                              as users_read_config, -- expect false
  has_table_privilege('authenticated', 'public.ad_accounts', 'insert')
    or has_table_privilege('authenticated', 'public.ad_accounts', 'delete')                             as users_write_ad_accounts, -- expect false
  has_table_privilege('authenticated', 'public.clients', 'delete')
    or has_table_privilege('authenticated', 'public.workspaces', 'delete')                              as users_delete_clients_or_ws, -- expect false
  (select count(*) from pg_trigger where tgname like '%\_stamp' and not tgisinternal)                    as stamp_triggers,  -- expect 7
  (select count(*) from pg_policies where schemaname = 'public')                                         as policies;        -- expect 99
```

**Invite-only (ADR-076).** New people join through an invitation from an existing owner (Team page): the invite link
leads to sign-up with that email. To let anyone sign up and create a workspace again, run in the SQL editor
`update public.platform_config set open_signup = true, updated_at = now();` (and `false` to close it again).
Send limits: 20 invites per workspace a day (same email again after 10 minutes); "Send report now" once per client
every 10 minutes and 200 manual report emails per workspace a day. Approvals: a budget can rise at most the
client's per-change limit (default 50%) in total within 24 hours; undo works for 30 days.

### Diagnostic for 20261217000001_zid_app_market

```sql
select
  (to_regclass('public.zid_market_stores') is not null and to_regclass('public.zid_pending_installs') is not null
     and to_regclass('public.workspace_billing') is not null)                                          as tables_exist,        -- expect true
  (select bool_and(relrowsecurity) from pg_class
    where oid in ('public.zid_market_stores'::regclass, 'public.zid_pending_installs'::regclass, 'public.workspace_billing'::regclass)) as rls_on, -- expect true
  has_table_privilege('authenticated', 'public.zid_pending_installs', 'select')
    or has_table_privilege('authenticated', 'public.zid_market_stores', 'select')                       as users_read_zid,      -- expect false
  has_table_privilege('authenticated', 'public.workspace_billing', 'insert')                            as users_write_billing, -- expect false
  (select count(*) from public.store_credentials c join public.store_connections s on s.id = c.connection_id
    where s.platform = 'zid' and c.zid_app is distinct from 'private')                                  as zid_unmarked,        -- expect 0
  (select count(*) from pg_policies where schemaname = 'public')                                        as policies;            -- expect 103
```

## Migration log

Supabase org GLIO MARKETING, free plan.

| Project | Migration | Applied | How | Diagnostic |
|---|---|---|---|---|
| "glio marketing", **Frankfurt (`eu-central-1`)**, current | 20261116000001_tenancy | 2026-11-16 | SQL editor | combined check below ✔ |
| "glio marketing", Frankfurt, current | 20261117000001_service_role_grants | 2026-11-16 | SQL editor | 7 / true / 20 / 3 / true / true ✔ |
| "glio marketing", Frankfurt, current | 20261118000001_sync_and_metrics | 2026-11-16 | SQL editor (statements as in the file, comments omitted) | 3 / true / 23 / 3 / true ✔ |
| "glio marketing", Frankfurt, current | 20261119000001_reconciliation | 2026-11-16 | SQL editor (statements as in the file, comments omitted) | true / true / 24 / 3 / true ✔ |
| "glio marketing", Frankfurt, current | 20261120000001_reports_and_commentary | 2026-11-17 | SQL editor | true / true / 26 / 6 ✔ |
| "glio marketing", Frankfurt, current | 20261122000001_report_emails | 2026-11-22 | SQL editor (statements as in the file, comments omitted) | true / true / 31 / 3 ✔ |
| "glio marketing", Frankfurt, current | 20261122000002_approvals | 2026-11-22 | SQL editor (statements as in the file, comments omitted) | 5 / true / 34 / true ✔ |
| "glio marketing", Frankfurt, current | 20261123000001_notifications | 2026-11-23 | SQL editor (statements as in the file, comments omitted) | true / true / 38 ✔ |
| "glio marketing", Frankfurt, current | 20261123000002_invitations | 2026-11-23 | SQL editor (statements as in the file, comments omitted) | true / true / 41 / true ✔ |
| "glio marketing", Frankfurt, current | 20261124000001_suggestion_settings | 2026-11-24 | SQL editor (statements as in the file, comments omitted) | true / 45 ✔ |
| "glio marketing", Frankfurt, current | 20261124000002_report_shares | 2026-11-24 | SQL editor (statements as in the file, comments omitted) | true / 48 ✔ |
| "glio marketing", Frankfurt, current | 20261124000003_report_unsubscribes | 2026-11-24 | SQL editor (statements as in the file, comments omitted) | true / true / 49 ✔ |
| "glio marketing", Frankfurt, current | 20261124000004_retention | 2026-11-24 | SQL editor (statements as in the file, comments omitted) | true / false / 49 ✔ |
| "glio marketing", Frankfurt, current | 20261125000001_purchase_value | 2026-11-25 | SQL editor (statements as in the file, comments omitted) | true / true / 49 ✔ |
| "glio marketing", Frankfurt, current | 20261126000001_pending_connections | 2026-11-26 | SQL editor (statements as in the file, comments omitted) | true / false / 49 ✔ |
| "glio marketing", Frankfurt, current | 20261126000002_intraday | 2026-11-26 | SQL editor (statements as in the file, comments omitted) | true / true / 50 ✔ |
| "glio marketing", Frankfurt, current | 20261127000001_client_economics | 2026-11-26 | SQL editor (statements as in the file, comments omitted) | true / 54 ✔ |
| "glio marketing", Frankfurt, current | 20261127000002_account_deletion | 2026-11-26 | SQL editor (statements as in the file, comments omitted) | 3 / true / 54 ✔ |
| "glio marketing", Frankfurt, current | 20261127000003_revenue_sources | 2026-11-27 | SQL editor (statements as in the file, comments omitted) | 4 / true / 54 ✔ |
| "glio marketing", Frankfurt, current | 20261127000004_store_sales | 2026-11-27 | SQL editor (statements as in the file, comments omitted) | 4 / 0 / 57 ✔ |
| "glio marketing", Frankfurt, current | 20261127000005_snapchat | 2026-11-27 | SQL editor (statements as in the file, comments omitted) | true / 57 ✔ |
| "glio marketing", Frankfurt, current | 20261129000001_adgroup_budgets | 2026-11-29 | SQL editor (statements as in the file, comments omitted) | true / true / 57 ✔ |
| "glio marketing", Frankfurt, current | 20261130000001_meta | 2026-11-30 | SQL editor (statements as in the file, comments omitted) | true / 57 ✔ |
| "glio marketing", Frankfurt, current | 20261130000002_token_expiry | 2026-11-30 | SQL editor (statements as in the file, comments omitted) | true / true / 57 ✔ |
| "glio marketing", Frankfurt, current | 20261201000001_google_ads | 2026-12-01 | SQL editor (statements as in the file, comments omitted) | true / 57 ✔ |
| "glio marketing", Frankfurt, current | 20261205000001_onboarding | 2026-12-05 | SQL editor (statements as in the file, comments omitted) | true / true / 65 ✔ |
| "glio marketing", Frankfurt, current | 20261208000001_two_step | 2026-12-08 | SQL editor (statements as in the file, comments omitted) | true / 30 / 2 / 95 ✔ |
| "glio marketing", Frankfurt, current | 20261209000001_require_two_step | 2026-12-08 | SQL editor (statements as in the file, comments omitted) | true / true / 2 / 95 ✔ |
| "glio marketing", Frankfurt, current | 20261209000002_client_alerts | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / true / 2 / 97 ✔ |
| "glio marketing", Frankfurt, current | 20261210000001_store_alerts | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / YES / 3 / 97 ✔ |
| "glio marketing", Frankfurt, current | 20261210000002_break_even_alerts | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / 97 ✔ |
| "glio marketing", Frankfurt, current | 20261210000003_store_break_even_alerts | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / 97 ✔ |
| "glio marketing", Frankfurt, current | 20261210000004_alert_settings | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / 5 / true / 102 ✔ |
| "glio marketing", Frankfurt, current | 20261210000005_orders_dropped | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / true / 102 ✔ |
| "glio marketing", Frankfurt, current | 20261210000006_alert_deliveries | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | true / true / 2 / 104 ✔ |
| "glio marketing", Frankfurt, current | 20261211000001_whatsapp_alerts | 2026-12-09 | SQL editor (statements as in the file, comments omitted) | 3 / true / false / 104 ✔ |
| "glio marketing", Frankfurt, current | 20261211000002_clear_alert_contacts | 2026-12-10 | SQL editor (statements as in the file, comments omitted) | true / false / 104 ✔ |
| "glio marketing", Frankfurt, current | 20261211000003_salla_store | 2026-12-10 | SQL editor, **before the file was committed** (the statements as in the file). Production already had `unique (client_id)` and no `unique (client_id, platform)` when checked, unlike the repo's 0020; the file is written to work on both | constraint listing: `store_connections_client_id_key UNIQUE (client_id)`, `store_connections_platform_check` zid/salla, no `client_id_platform_key`; 0 clients with two stores ✔. Full diagnostic above, 2026-12-10: platform_check zid/salla, one_store_per_client true, old_key_left false, clients_with_two_stores 0, policies 104 ✔ |
| "glio marketing", Frankfurt, current | 20261211000004_security_hardening | 2026-12-12 | SQL editor (the whole file) | Diagnostic above: open_signup false, config_rls_on true, users_read_config false, users_write_ad_accounts false, users_delete_clients_or_ws false, stamp_triggers 7, policies 99 ✔ |
| "glio marketing", Frankfurt, current | 20261217000001_zid_app_market | 2026-12-17 | SQL editor (the whole file; a second Run gave "relation zid_market_stores already exists", which changed nothing) | Diagnostic above: tables_exist true, rls_on true, users_read_zid false, users_write_billing false, zid_unmarked 0, policies 103 ✔ |
| "glio marketing", Tokyo (`ap-northeast-1`), **retired**, to be deleted | 20261116000001_tenancy | 2026-11-16 | SQL editor | 7 / true / 20 / 3 ✔ |

Frankfurt project created with "Automatically expose new tables" off and "Enable automatic RLS" on (ADR-007).

Migrations applied through the SQL editor are not recorded in the Supabase CLI's migration history. If we switch to `supabase db push` later, first mark these as applied with `supabase migration repair --status applied <version>` (check the CLI docs at that time) so they are not run twice.

## AI commentary (Claude)

Report commentary uses Claude (`claude-opus-5-5` by default) through `ClaudeCommentaryModel`. The server needs `ANTHROPIC_API_KEY` in its environment. Without a configured model, reports use the deterministic template. Tests never call the API.

## Secrets

Never commit keys. Supabase keys and platform credentials are configured per environment, never pasted into chat or code.
