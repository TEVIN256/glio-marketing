# Compliance posture

What is implemented, and what is not yet. Keep this honest: "planned" means not built.

## PDPL (Saudi Personal Data Protection Law)

| Item | Status |
|---|---|
| Client onboarding checklist | Built (ADR-049): GLIO team only (client viewers see nothing, RLS). The store-page check fetches only the client's public page (https, public IPs, size/time limits) and stores tag ids, never page content. No client documents are stored in GLIO. |
| Role: business/agency = controller, Glio = processor | **Assumed; needs a legal opinion** |
| Hosting region | Development project in **Frankfurt (`eu-central-1`)**, free plan. **Not in Saudi Arabia**: acceptable for synthetic test data only; a residency decision under PDPL (and a paid plan) is required before real customer data |
| Tenant isolation enforced by the database (RLS on every table) | Implemented (migration 0001), tested |
| Platform credentials kept server-only | Implemented (migration 0001), tested |
| Append-only audit log | Implemented (migration 0001), tested. Since ADR-076 a user can add only the app's own entry kinds, as themselves and dated now; changes made directly through the database (outside the app) aren't audited yet (BACKLOG) |
| Raw platform responses stored unchanged as evidence for every number | Implemented (migration 0003), immutable, tested |
| Reconciliation of stored totals against platform totals, drift > 0.5% flagged and logged | Implemented (migration 0004), checks append-only, tested on synthetic data |
| Proof of what a client was shown (report snapshots + commentary, permanent) | Implemented (migration 0005), tested |
| AI commentary data sent outside KSA | **Aggregated figures and the reporting period only** go to the Claude API: channel totals, and since 2026-12-07 the top campaigns' totals identified only by rank and channel, and the store's period totals (no client, store or campaign names, no platform ids, no raw payloads, no order data, no credentials). Whether this is acceptable under PDPL is part of the pending legal opinion. Without an API key configured, no data is sent and the template is used |
| Platform tokens never stored in application tables, logs or error messages | Implemented and tested. Tokens are stored encrypted in **Supabase Vault** (same Frankfurt project), referenced by `secret_ref`; replaced tokens are deleted (ADR-016) |
| Advertiser consent for ad account access | Each advertiser authorises their own accounts on the platform's OAuth page (TikTok; Google Ads, read-only use of the `adwords` scope (Google's only Ads scope), refresh token in Vault, Limited Use statement in the privacy policy, OAuth app not yet verified, ADR-048; Meta, read-only `ads_read` through Facebook Login for Business, the client business chooses the ad accounts and can remove GLIO under Connected apps, ADR-046; Snapchat, read-only use, ADR-041: Snap's only scope also allows changes, GLIO never uses them and the RUNBOOK advises a read-only role; the refresh token is kept in Vault, access tokens live 1 hour in memory); when several accounts are authorised, the owner/manager chooses which ones to attach (others are never stored; their token is deleted if unused); connections are audited (`ad_account.connected`). Owners/managers disconnect an account from inside GLIO, which revokes the token at TikTok when no other connected account shares it (ADR-034) |
| Audit entry for every read of client data | Implemented (ADR-036): client dashboard `client.viewed`, report page `report.viewed`, figure source page `figure.viewed`, share-link opens `report.share_viewed` (which link and when; no IP or device). Owners/managers read it on the Activity page, and per report in "Who viewed this report" (ADR-040, same data, no new collection); the log is append-only |
| Public privacy policy and terms (glioagency.org/privacy, /terms), Arabic and English | Published text written to match what is built (data collected, TikTok data use, AI, providers, rights). **Not legally reviewed.** Since 2026-11-24 the legal entity is named next to the brand (footer, about, privacy and terms intros) with the CR number, so platform reviews (TikTok rejected a profile whose company name didn't match the site) and readers can identify the controller; contact is email only. Must be updated whenever providers, data or retention change |
| Report email recipients (people's email addresses, per client) | Stored in `report_schedules` (RLS: the client's team reads, owners/managers edit); every email logged in `report_deliveries` (no email body stored, only the snapshot id). Emails say why the person receives them. Each email has its own unsubscribe link and a one-click `List-Unsubscribe` header (RFC 8058); unsubscribes are honoured on every send, listed to the team, audited, and only the person can undo them: from the same link within 24 hours, later by writing from that address to support (ADR-077). The link's page shows the address partly hidden |
| Team access | Owners invite by email; invite links store only a hash, expire in 7 days and only work for the invited (confirmed) email; joins, role changes and removals audited |
| Approval notification emails | Only to owners/managers of the workspace, one email per person, opt-out per workspace on the Approvals page; content limited to the pending changes and their reasons |
| Report share links (reports readable without an account) | Read-only, one snapshot per link, expire (max 366 days, default 30), revocable by owners/managers; only a hash of the secret is stored; pages are `noindex` and send no referrer; creation and revocation audited; views counted without IP or device (link previews by chat apps and crawlers are audited but not counted, ADR-077) |
| Automated suggestions | Deterministic rules propose changes with the evidence attached; they never execute; audited as agent actions |
| Changes to ad campaigns | Campaign status/daily budget and, when the budget is on the only active ad group, that ad group's daily budget (scheduled from the next day, ADR-045). Only after an owner/manager approves (database-enforced decision function), executed by one audited executor with per-client safety limits, before/after state stored, undo for 30 days |
| Data retention policy | Implemented (migration 0013, ADR-029) and published in the privacy policy: client data kept while the client exists; invitations deleted 90 days after closing; report delivery log (recipient emails) deleted after 24 months; unsubscribes kept while the client exists; the daily job runs the purge. The audit log is never deleted (append-only); its retention period still needs a legal opinion. Provider backups may hold deleted data for a limited time |
| Client data deletion | Implemented (ADR-029): owners delete a client from its page (typed name to confirm); every row with the client's id is removed in one transaction (tested over all tables), its platform tokens are deleted from Vault, and the audit log records the deletion (name and counts only). Owners delete a whole workspace (Team page, typed name) and every user deletes their own account (Your account page, typed email; blocked while sole owner of a workspace); tokens are revoked at TikTok and deleted from Vault; history keeps only the former member's bare id (ADR-037) |
| Store sales (Zid, read-only) | Built (migration 0020, ADR-039); **verified on WAKE UP's real store** (30 days: orders exact, sales within SAR 0.30 of Zid's dashboard). The store owner approves on Zid's OAuth page (scopes `orders.read`, `third_store_details_read`); tokens in Vault only. Orders contain customer names, phones, emails and addresses: these are dropped in the connector before anything is stored (tested); kept per order: id, created time, status, payment status, total, currency, sales channel, plus daily totals. Owners/managers disconnect from GLIO (sales and tokens deleted, audited); uninstalling in Zid withdraws access at the source. Privacy policy updated |
| Store sales (Salla, read-only) | Built (migration 0038, ADR-073); **not yet run against a Salla store** (demo-store check pending, RUNBOOK). The store owner approves on Salla's OAuth page (Custom Mode; scopes `orders.read` plus the store-details scope, and `offline_access`); tokens in Vault only, never logged; refreshed weekly under a row lock (Salla's refresh tokens are single use). Salla's order list contains customer names, mobiles, emails, gender, birthday, city, item names and payment references: these are dropped in the connector before anything is stored (tested); kept per order: id, reference, date and time zone, status, total, currency, exchange rate, refund amounts, sales channel, plus daily totals. One store per client. Owners/managers disconnect from GLIO (sales and tokens deleted, audited); uninstalling in Salla withdraws access at the source. Not confirmed with Salla: whether a private app may use Custom Mode on a live store. Privacy policy names Salla (2026-12-10) |
| Daily alerts on WhatsApp (team members only) | Built (ADR-071), **off until the owner sets up the WhatsApp Business account and template**. Each owner/manager turns it on for themselves per workspace on Your account and enters their own number (stored in `notification_settings`, readable only by that person; kept only while it's on; cleared when they stop being an owner/manager there and deleted when they leave the workspace or delete their account, ADR-072). The message goes through Meta (WhatsApp Cloud API) and carries only the number of new alerts and the workspace name: no client names, figures or platform ids, so a mistyped number leaks nothing about a client. Who got which alert on which channel is in `client_alert_deliveries` (deleted with the alert). The privacy policy names Meta (WhatsApp Business) as a provider (2026-12-09) |
| Consent records for WhatsApp marketing messages | Not built: GLIO sends no WhatsApp marketing; alerts go only to team members who opt in themselves |

## ZATCA (e-invoicing)

| Item | Status |
|---|---|
| Glio's own subscription invoices | Planned via a ZATCA-certified provider; no payment flow built |
| Agency client invoices | Glio will only track and remind; invoices stay in the agency's accounting tool |

## Browser security

| Item | Status |
|---|---|
| Script policy (CSP) | Implemented (ADR-078): a fresh nonce per page; the browser runs only GLIO's own scripts (no inline or third-party scripts; injected ones are blocked, tested in a browser); GLIO pages can't be framed; the browser connects to GLIO only. No analytics or tracking scripts on GLIO's own site or app |
| Other headers | `X-Frame-Options: DENY`, `nosniff`, `strict-origin-when-cross-origin`, HSTS (2 years), Permissions-Policy without camera, microphone, location or payment (ADR-076) |

## Authentication

| Item | Status |
|---|---|
| Email + password sign-up with email confirmation | Implemented (Supabase Auth). **Invite-only since ADR-076**: GLIO's sign-up page accepts only an email with an open invitation, and only someone who already owns a workspace can create one (database). An account made directly at Supabase Auth, around the page, can see and create nothing. Invites are limited to 20 per workspace a day |
| Two-step sign-in (authenticator app, TOTP) | Implemented (ADR-058), **optional per person**: anyone can turn it on from "Your account", with up to two devices (main and backup). Enforced by the database, not only the pages: a session that hasn't entered the code reads and changes nothing (restrictive policy on every table, checked in approving changes and accepting invitations; tested). Owners and managers see who has it on (Team page). Turning it on, adding/removing a device and turning it off are audited. Lost-device recovery is a manual support step after confirming identity (RUNBOOK). Since ADR-059 an owner can **require it for the workspace's owners and managers** (Team page; only from a session that entered a code; audited): until they set it up and enter a code, the database gives them no role in that workspace and the app sends them to set it up. Off by default. Recovery codes not offered (Supabase's feature is experimental) |
| Session cookies refreshed server-side; signed-out users redirected | Implemented |

## Money

- Glio never holds ad spend; the platform charges the business's own card.
- Amounts are stored in minor units (halalas for SAR) as integers; conversion from platform decimals is exact and a value that would need rounding is rejected (tested). Each ad account keeps its own currency; no currency conversion.

## Localisation and accessibility

| Item | Status |
|---|---|
| Arabic-first, right-to-left UI | Implemented for login, workspaces, clients, dashboard, reports and figure detail (server-rendered RTL, logical CSS, isolated numbers) |
| Asia/Riyadh default timezone, Hijri display option | Implemented: Riyadh time by default; per-person date display (Gregorian, Gregorian with Hijri, or Hijri Umm al-Qura) on the dashboard, pages and report slides (ADR-060). Display only; emails still Gregorian |
| WCAG AA, keyboard navigation, Arabic screen-reader labels | Partial: AA colour contrast, visible focus outlines, labelled form fields and figure links; no formal audit yet |
