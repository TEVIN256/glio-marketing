# Backlog

Builds agreed or proposed but not started. Newest decisions first within each section.
When an item is built, move its outcome to `DECISIONS.md` (ADR) and `RUNBOOK.md`, and delete it here.

## Next

- **Vercel Pro (owner, parked 2027-01-01).** Hobby is for non-commercial use only and GLIO now takes paid Zid
  subscriptions, so a pause of the project is possible. Upgrade: team GLIO MARKETING → Settings → Billing → Upgrade to Pro
  (about $20/month incl. $20 usage), set a Spend Management limit; leave variables and domains alone. Then update RUNBOOK
  ("Hobby plan"). After that: Supabase Pro for daily backups.

### Zid follow-ups (store sales live and verified on WAKE UP, 2026-11-28, ADR-039)

- When the first partial return appears, calibrate the exact refund deduction against that order (RUNBOOK).
- **Zid App Market (built 2026-12-17, ADR-079; live 2026-12-30, privacy policy section 2026-12-31).** Waiting on
  Zid's answers: revenue share, invoicing without a VAT number, Private Plans for agencies. Then: plan
  tiers if plans should differ; the Subscription Details endpoint as a cross-check; embedded app if Zid asks for it.
  A merchant whose store an agency already connected gets "reconnected" on install, not their own workspace.
- Later: per-channel attribution needs UTM data Zid's order list doesn't carry.

## Later

- **Security review follow-ups (2026-12-10, ADR-076; lower risk, not built).** Deleting a workspace while a co-owner acts at the same moment; audit entries for changes made directly
  through the database (only the app writes them today); the first authenticator device is trusted without a
  second check; Supabase Auth's own sign-up (outside GLIO's page) once the before-user-created hook can be
  verified in Supabase's docs. (Tag scan address pinning, the unsubscribe page and link-preview views: done, ADR-077; script policy: done, ADR-078.)

- **Salla (built 2026-12-10, ADR-073; review fixes ADR-074). Demo store only.** GLIO's clients sell on Zid (WAKE UP);
  Salla is connected to a Salla demo store only, to keep it working. Nothing to do until a client on Salla signs up.
  Then, before connecting their store: ask Salla Partners support whether a private app may use Custom Mode on a live
  store (RUNBOOK), and compare a few days of GLIO's figures with Salla's orders list.

- **Two-step sign-in (built 2026-12-08, ADR-058; owners can require it for owners and managers, ADR-059).** Next:
  recovery codes once Supabase's `mfa.recoveryCodes` is no longer experimental and is enabled on the project.

- **Hijri dates (built 2026-12-08, ADR-060, display only; season comparison ADR-061).** Next if asked: Hijri in
  report and approval emails (a per-recipient setting, since emails have no cookie). The owner doesn't want Hijri
  month picks or scheduling by Hijri month (2026-12-09).

- **Daily alerts (built 2026-12-09, ADR-063; store alerts ADR-064; below break-even ADR-065, overall ADR-066;
  per-client settings ADR-067; orders dropped ADR-068; review fixes ADR-069/070; WhatsApp ADR-071, waiting for the
  owner's WhatsApp Business setup).** Next if asked: per-client detail in WhatsApp (would need a verified number first).

- **Onboarding (built 2026-12-05, ADR-049; Excel handover 2026-12-07, ADR-057).** Next if useful: checks for
  GA4 property settings and Merchant Center feed via their APIs (needs extra Google scopes).

- **TikTok Reporting API v2.0.** v1.3 has no announced end date. When it gets one, move the report calls behind the
  same connector interface (ADR-028).
- **Snapchat (live and verified 2026-11-28, ADR-041); "today so far" live on WAKE UP (ADR-043).**
- **Meta (built 2026-11-30, ADR-046) — PAUSED by the owner (2026-12-05).** Where it stopped: the GLIO Meta app is not
  created yet. The owner reached WAKE UP's Business Suite (portfolio 1039252572251262) with WAKE UP's Instagram login,
  which has no ad account access and can't use Facebook Login. To resume: log in with the Facebook profile that runs
  WAKE UP's ads in Ads Manager, confirm the ad account, then create the app (RUNBOOK "Meta Marketing API app"). Checked 2026-12-10 with the "Wake Up" Facebook
  profile: it sees the business portfolio "wakeuproastery" with **0 ad accounts** and only a personal ad account that
  has never run an ad, so WAKE UP's Meta ads (if any) are run from another login or business. Ask WAKE UP who runs
  them; if none, Meta waits for a client that advertises there. Next: "today so far" from
  `hourly_stats_aggregated_by_advertiser_time_zone`; Advanced access for `ads_read` after Business Verification.
- **Google Ads (built 2026-12-01, ADR-048, waiting for Explorer access and a client with Google Ads spend).** Next: OAuth
  app verification (sensitive scope, demo video) before 100 users; "today so far" (`segments.hour`).
