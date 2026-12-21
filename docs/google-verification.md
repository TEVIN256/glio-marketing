# Google OAuth app verification (Google Ads)

Why: the OAuth app **GLIO** (Cloud project `glio-516320`) is published to production but not verified, so Google shows the "Google hasn't verified this app" screen when someone connects Google Ads, and the app has the unverified-app user cap. The only scope is `https://www.googleapis.com/auth/adwords` (sensitive; it is the Google Ads API's only scope). Sensitive scopes need no security assessment (CASA is for restricted scopes).

Source: developers.google.com → Identity → OAuth 2.0 → Production readiness (sensitive-scope verification, brand verification, policy compliance), read 2026-12-19. Google says sensitive-scope review "can take up to 10 days"; brand verification takes minutes (automated) or 2–3 business days (manual). Branding can't be changed while verification is in progress.

## Already in place (checked 2026-12-19)

- Home page https://www.glioagency.org: public, describes GLIO, links /privacy and /terms (both 200), Arabic with an English switch.
- Privacy policy, "Google Ads data" section (Arabic and English): read-only use, the figures read, the Limited Use statement ("Glio's use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements"), no sale, no advertising, no AI training, how to revoke and delete.
- Authorized domain glioagency.org; redirect URI `https://www.glioagency.org/integrations/google/callback` (HTTPS).
- DNS has a `google-site-verification` TXT record. Search Console must show **info@glioagency.org as an owner** of the domain property `glioagency.org` (the account that submits must be an Owner or Editor of the project and a verified owner of the domain).

## Steps (owner, in Google Cloud console, project GLIO)

1. **Search Console** (search.google.com/search-console, signed in as info@glioagency.org): the domain property `glioagency.org` is listed and verified. If not, add it; Google gives a TXT value to add in DNS (adding a TXT record leaves the email records alone).
2. **Google Auth Platform → Branding:** app name `GLIO`, user support email info@glioagency.org, home page `https://www.glioagency.org`, privacy `https://www.glioagency.org/privacy`, terms `https://www.glioagency.org/terms`, authorized domain `glioagency.org`, developer contact info@glioagency.org. Logo optional; add it now or never during review (a later change needs brand re-verification). If a logo is used: `docs/google-verification-logo-120.png` (the Zid icon scaled to 120×120 px).
3. **Data Access:** only `.../auth/adwords`. Remove anything else.
4. **Clients:** only "GLIO web". Delete any test client.
5. **Verification Center → Prepare for verification / Submit:** brand first, then data access, using the justification and the video below.
6. Answer Google's emails at info@glioagency.org quickly; they usually ask for small fixes.

## Scope justification (paste)

> GLIO (www.glioagency.org) is a read-only ad reporting platform for businesses and agencies in Saudi Arabia. When an advertiser clicks "Connect Google Ads" in GLIO and consents, GLIO uses the https://www.googleapis.com/auth/adwords scope to call the Google Ads API: customers:listAccessibleCustomers and GoogleAdsService search on customer, customer_client and campaign, so the user can choose which Google Ads accounts to connect. For the selected accounts only, GLIO reads daily campaign metrics (cost, impressions, clicks, conversions and conversion value). GLIO shows these figures next to the advertiser's store sales on the client page, to calculate real return on ad spend and break-even, and in daily alerts and weekly and monthly reports. GLIO never creates, changes or deletes campaigns, ads, budgets or any other Google Ads data. A narrower scope is not possible: adwords is the only OAuth scope the Google Ads API offers, and there is no read-only Google Ads scope.

Documentation links (up to three): `https://www.glioagency.org/privacy`, `https://developers.google.com/google-ads/api/docs/oauth/overview`, `https://www.glioagency.org/support`.

## Demo video (English, unlisted YouTube)

Record the screen in one take, about 2–3 minutes, with GLIO switched to **English** and a browser window wide enough to show the **address bar** the whole time. Use the agency's own Google Ads account, connected to a GLIO client named "GLIO Demo". The account picker lists every account the Google login can reach: if that includes client accounts, pick only the agency's own on camera and don't zoom in on the others; don't show emails or passwords. Do a dry run first (connect once, compare 7 days of figures with the Google Ads UI: this is also GLIO's first real-account Google Ads test), then record.

1. Open https://www.glioagency.org, show the home page and the Privacy link (scroll to "Google Ads data" for a few seconds).
2. Sign in to GLIO (the password typed off screen or masked), open the test client.
3. Click **Connect Google Ads**.
4. Google's sign-in and consent screen: pause so the **app name GLIO** and the **address bar with `client_id=…apps.googleusercontent.com`** are readable. Show the Google Ads permission Google lists, then click Continue / Allow. Until the data-access review passes, Google first shows its "hasn't verified this app" screen; that is expected in the video: click Advanced → Go to glioagency.org and keep going.
5. Back in GLIO: the account picker lists the Google Ads accounts; select one and save.
6. The client page: the Google Ads card with the connected account, the read-only note, and the campaign figures (cost, impressions, clicks, conversions, conversion value) after the sync. Point out that GLIO only reads figures.
7. Show **Disconnect** on the Google Ads card (no need to click it), and say that access can also be removed in the Google Account.

Upload to YouTube Studio as **Unlisted** and paste the link in the verification form.

## Status

- 2026-12-19: kit prepared; not submitted.
- 2026-12-21: Search Console domain property `glioagency.org` added and **auto-verified** (existing `google-site-verification` TXT record, "Domain name provider"). Keep that record.
- 2026-12-21: Branding verified (automated) and **published**, no logo (a logo can be added after data-access verification; it needs brand re-verification).
- 2026-12-21: Data Access: `.../auth/adwords` declared as the only scope (sensitive, "approval required"), justification saved. Demo video still to record.
