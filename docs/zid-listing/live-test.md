# Zid live testing session: run sheet

Zid's "Testing | Subscription Apps" call for GLIO Marketing (app 9406): Tuesday 2026-12-22, 13:00–13:30 Riyadh, Google Meet (link in the booking email at info@glioagency.org). Zid's reviewers check the items in Zid's docs "Submit your app for review" and "Test your app" (both summarised below). Keep this page open during the call.

## Opening (30 seconds)

- العربية: «جليو منصة سعودية لتقارير الإعلانات. يربط التاجر متجره في زد وحسابات إعلاناته في تيك توك وسناب شات، فيرى مبيعاته اليومية بجانب إنفاقه الإعلاني والعائد الحقيقي ونقطة التعادل، مع تنبيهات يومية وتقارير أسبوعية وشهرية. الوصول إلى المتجر قراءة فقط: الطلبات وبيانات المتجر الأساسية.»
- English: "GLIO is a Saudi ad-reporting platform. A merchant connects their Zid store and their TikTok and Snapchat ad accounts, and sees daily sales next to ad spend, real return on ad spend and break-even, with daily alerts and weekly and monthly reports. Store access is read-only: orders and basic store details."

## The evening before / morning of

- Sign in ahead of time, in Chrome, to: the Zid Partner Dashboard, the GLIO Test Store merchant dashboard, and GLIO (the test store's GLIO account). Keep phone and authenticator at hand in case any of them asks for a code.
- Find the Meet link in the booking email; test camera and microphone (Meet → "Test your setup").

## 30 minutes before

- Laptop on power, Chrome updated, other tabs closed (no client data, no Vercel, no Supabase, no secrets on screen). Share **one window**, not the whole screen.
- Window 1, Zid: Partner Dashboard → GLIO Marketing (9406), and in a second tab the **GLIO Test Store** (3316101) merchant dashboard → Apps.
- Window 2, GLIO: https://www.glioagency.org, signed in as the GLIO Test Store account; switch the language to match the call (Arabic by default).
- Check https://www.glioagency.org/support opens.
- Decide the install demo:
  - **Changed 2026-12-22: keep GLIO Marketing installed** (no pre-uninstall). Show Open App → the store page; uninstall/reinstall only if the reviewers ask (passed 2026-12-18), or they install on their own test store.
  - **A. Reinstall (dropped):** uninstall GLIO Marketing from GLIO Test Store about 10 minutes before the call. On the call: Install → permission page → "Your store is reconnected" → the store page. Shows the full install path with no account creation step.
  - **B. New merchant:** only if they ask to see sign-up. Needs a store GLIO has never seen; their own test store is best (they install, create a GLIO account with their email, confirm it, create the workspace).

## Demo order (about 15 minutes)

1. **Listing.** Zid App Market → GLIO Marketing: names, description, screenshots, plan جليو الشهري (299 SAR, 14-day trial).
2. **Before installing, show the uninstalled state:** in GLIO the store reads "needs reconnecting" and the workspace's plan reads ended (that is the uninstall handling).
3. **Install.** Select the plan (trial) → **Activate** → Zid's permission page straight away (no GLIO sign-up or login before it) → shows the two scopes: *Store Core Details: read* and *Orders: read*.
4. **Back in GLIO.** Reconnect page (A) or the setup page "Zid store connected — GLIO setup required" (B): create account or sign in → *Create the workspace*. The store is identified by OAuth; the merchant never types a store ID, URL or token.
5. **Store page.** Daily Zid sales for the last 30 days, orders, refunds; Arabic/English switch; Asia/Riyadh days.
6. **Open app.** From the Zid dashboard, *Open app* → https://www.glioagency.org/app → the merchant's workspace (sign-in screen first if the session expired).
7. **Support.** Sidebar "Support" → https://www.glioagency.org/support (FAQ, email). Footer links: privacy, terms.
8. **Uninstall** (if asked): Zid → Apps → uninstall → GLIO shows the store as "needs reconnecting" and the workspace's plan as ended; GLIO's keys for the store are deleted. Install again → reconnected without any step in GLIO.
9. **Webhook log.** Partner Dashboard → GLIO Marketing → Webhooks: install / uninstall / subscription events answered 200.

## Likely questions and short answers

- **Why these scopes?** GLIO only reads order totals to show daily store sales next to ad spend and real ROAS. It never writes to the store. Customer names, phones, emails and addresses are removed before saving.
- **Subscription events?** All 10 are subscribed: application authorized, install, uninstall; subscription active, warning, suspended, expired, renew, upgrade, refunded. Suspended, expired, refunded, uninstalled, or an end date more than a day past pauses the merchant's GLIO workspace; renewing in Zid brings it back. Events are read by `event_name`. Each event updates the store's one record (keyed by store), so a repeated event doesn't create a duplicate.
- **Trial ending?** At the end of the 14 days Zid charges or ends the subscription; GLIO follows the event (active/renew keeps access, expired/suspended pauses).
- **Upgrade / downgrade?** One plan today, which gives the full product; an upgrade event is recorded and access continues.
- **Declined permission?** Zid doesn't call GLIO; trying again works and doesn't create a duplicate store.
- **Webhook security?** Secret in the `X-Glio-Webhook-Secret` header, never in the URL; without it the endpoint answers 401.
- **Token refresh?** GLIO refreshes the Zid tokens itself on a schedule, well before they expire; the merchant does nothing.
- **Price elsewhere?** GLIO's website shows no separate self-serve price; it says the plan is billed through Zid at the App Market price.
- **VAT?** The merchant price includes Zid's 15% VAT; GLIO is not VAT-registered and its partnership details say so.
- **Ad accounts (TikTok, Snapchat, Google)?** The merchant connects their own ad accounts inside GLIO with the platform's sign-in; reviewers don't need one to test the Zid side. Google Ads connection works but Google's sign-in shows its "unverified app" notice; Google's app verification has started (domain, branding and scope done) and is completed with the first Google Ads client.
- **AI?** AI commentary isn't part of the listing.
- **Store page shows few or no sales?** The development store has few test orders; on a real store the page fills from the last 30 days of orders right after install.
- **Who are you?** GLIO, run by Sutoor AlMustaqbaliyya Agency For Commercial Services (Khobar); partnership, agreement and bank details are in the Partner Dashboard.
- **Support channel?** https://www.glioagency.org/support and info@glioagency.org. If they want it in the listing's Support channel URL field: Withdraw to edit → App details → Support & Policies → that URL → Save → resubmit.

## If something fails on the call

Note the step, the time and the message on screen, say we'll fix and resubmit, and move on. Don't change settings in Zid or Vercel during the call.

## Result

- **2026-12-22, held.** Zid created a new development store during the call and installed GLIO on it. Install, the permission page, sign-up and workspace creation worked, and the first sync fetched 30 days without error. The store had no orders before that day, and GLIO showed finished days only, so the reviewers saw no data and took it as a failed sync.
- **Zid's decision:** send a video of the whole installation process to their email (instead of a second call).
- **Fix:** ADR-080, "today so far" on the store card, so a same-day order shows after a sync. Recording steps: `install-video.md`.
- The store was also connected in a second workspace during the call; that is allowed (ADR-079) and both connections synced.
- **2026-12-23: app status Rejected**, with Zid's email: (1) events don't reach the app (new orders, order status updates), (2) no synchronization (store data doesn't appear or update). The video must show an order event reaching the app at once, and a store change appearing in the app; reply to that email with the video link, then resubmit. Fix: ADR-081 (order events, Webhooks scope).
- **2026-12-26: order events verified** on development store 3322342 after saving the Webhooks scope and reinstalling (the first install had no Webhooks scope: `ZID_SCOPE_MISSING`). Status changes Preparing and Cancelled updated "Today so far" by themselves within seconds. Next: record the video (`install-video.md`), reply to Zid's email, resubmit.
- **2026-12-27:** install video sent (Drive, anyone with the link) in reply to the testing-issues email. Zid answered that no new version was in the queue.
- **2026-12-29: resubmitted** (Publish → Resubmit for review); status **In review**. Don't withdraw it, change scopes or uninstall GLIO from the development stores while it is in review.
- **2026-12-30: published.** Zid reviewed the video (new order reaching GLIO at once, figures updating on a status change and a cancellation) and published GLIO Marketing (9406) on the Zid App Market.
