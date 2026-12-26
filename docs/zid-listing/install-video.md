# Install video for Zid's review

Zid asked (live test, 2026-12-22) for a video of the whole installation process, sent to their email. Record it only after the "today so far" fix (ADR-080) and the order events (ADR-081) are live on www.glioagency.org and the Webhooks scope is added to the app.

Target length: 6–10 minutes, one take, no editing needed. Show the screen only; voice is optional.

## Before recording

1. **The Webhooks scope must be saved.** Partners Dashboard → GLIO Marketing → General settings → Scopes: **Webhooks = Read and Write**, then **Save scopes**, then refresh the page and check it stayed. (On 2026-12-26 the scope was selected but not saved: the install got a token without it and Vercel logged `zid_order_webhooks_failed` / `ZID_SCOPE_MISSING`.)
2. **A clean browser window.** Use a new Chrome profile or a guest window: no bookmarks bar, no other tabs, and **not signed in to GLIO**. That keeps WAKE UP, other workspaces and personal email off the video. Sign in to the Partners Dashboard in that window before you press Record, so no password is on the video.
3. **A new GLIO account for the video:** `info+zidvideo@glioagency.org`. Mail to it arrives in the info@ inbox, so you can open the confirmation link. Never show the inbox list on screen, only the confirmation email.
   GLIO is invite-only: sign-up works only in **the same browser window that clicked Activate** on a store GLIO doesn't know yet (it holds the install's one-time key for 7 days). Signing up on glioagency.org directly, in another window, or after reinstalling on a store that already has a workspace shows "GLIO is invite-only for now" and sends no email (Vercel logs `sign_up_not_invited`). Use a plus address not used before (`info+zidvideo2@…`, `info+zidvideo3@…`); all arrive in info@.
4. **Checkout details:** the storefront checkout shows the customer's name, email, phone and address on screen and on the order confirmation. Use a test name and email (for example "Test Customer"); don't linger on the confirmation page's contact details.
5. **Screen recording on the Mac:** press Cmd+Shift+5 → "Record Selected Portion" (the browser window only) → Record. Stop with the stop button in the menu bar.
6. Close Slack, WhatsApp and mail notifications (Focus → Do Not Disturb).

What a new development store already has (seen on 2026-12-26, store 3322342): a product **Sony A7S III** (10,000 SAR, unlimited, published) and **5 sample orders** of it, SAR 50,075 in all. No product needs adding. Checkout offers card, Mada, Amex and **bank transfer**, no cash on delivery: use bank transfer (the order is created unpaid, no money moves). Zid then offers a charity donation: close it. While one bank-transfer order is unpaid, Zid refuses a second checkout for the same customer ("لا يمكن تنفيذ هذه العملية لوجود عملية دفع قائمة"), so the video uses **one order and its status changes**.

## Recording (in this order)

Zid's email of 2026-12-23 asks the video to show, on a development store: **an event in the store (creating an order, changing its status) reaching the app right away**, and **store data syncing into the app, then a change in the store appearing in the app**. Steps 8 to 10 are those two points: take your time on them.

1. **New development store.** Partners Dashboard → **Development Store** → create **GLIO Video Store**.
2. **Install from the Partners Dashboard** (the app isn't listed in the App Market while it is returned): All Apps → GLIO Marketing → **App details** tab → **Development store** section → **GLIO Video Store** → Install.
3. **Activate.** Open the store's dashboard → apps icon → **My apps** → GLIO Marketing (under Deactivated apps) → **Activate**. Zid's dialog lists **Store Core Details (Read), Orders (Read), Webhooks (Read & Write)**: show it, click **Activate application**.
4. **Zid's permission page** (oauth.zid.sa) lists reading orders and details, reading webhooks, creating/reading/deleting the app's own webhooks, and basic store information: show it, click **Install the app**.
5. **GLIO setup page:** "Zid store connected — GLIO setup required" → **Create a GLIO account** with `info+zidvideo@glioagency.org` and a password.
6. **Confirm the email:** open only the confirmation email (not the inbox list), click the link, back to the setup page.
7. **Create the workspace.** GLIO syncs the store and opens its page. Scroll to **Store sales**: **Today so far: Orders 5, SAR 50,075** (Zid's sample orders; 0 if the store was created on an earlier day) and "Selected period (finished days)". (Store data syncing into the app.)
8. **Event: new order.** In another tab, open the storefront (store menu at the top right → Store URL), add the Sony camera to the cart → Complete the order → **bank transfer** → Pay now → close the donation offer. Back in GLIO, wait 10–15 seconds and **refresh the page** (don't press Sync): **Today so far: Orders 6**, net sales up by the order (10,020 with delivery), and "updated automatically by Zid's event: new order". Hold 3–4 seconds.
9. **Event: status change.** Zid dashboard → house icon → Orders → open the new order → Order status **Preparing**. Back in GLIO, refresh: "updated automatically by Zid's event: order status changed" with the new time.
10. **A change in the store appears in the app.** Change the same order's status to **Cancelled** (check the badge at the top changes). Back in GLIO, refresh: **Orders 5**, "Cancelled orders 1", "order status changed". Hold 3–4 seconds.
11. **Open GLIO from Zid:** Zid dashboard → My apps → GLIO Marketing → **Open App** → GLIO opens.

Stop the recording.

If an event step doesn't update after 30 seconds and a refresh, stop: don't send a video with a failure in it. First check the order's status really changed in Zid (on 2026-12-26 a cancellation hadn't been saved), then check the Vercel logs for `zid_order` (`zid_order_webhooks` after Activate; `zid_order_event` per delivery).

Verified on store 3322342 (2026-12-26): subscription after reinstall 11:48; Preparing → Today so far 6 orders, SAR 60,095 at 11:57; Cancelled → 5 orders, SAR 50,075, "Cancelled orders 1" at 12:04. The **new order** event (step 8) wasn't seen live yet, because that store's first order came before its subscription.

## Sending it

- The file will be too large for an email attachment. Upload it to Google Drive (info@glioagency.org) with "Anyone with the link can view", or to YouTube as **Unlisted**, and email the link.
- Reply to Zid's email with the reasons ("Following our previous email, these are the reasons the app did not pass testing"), then click **Resubmit for review** in the app's Publish tab.

Short email (English; send an Arabic version too if the thread was in Arabic):

> Subject: Re: GLIO Marketing (app 9406)
>
> Hello,
>
> Thank you for the review. We fixed both points:
>
> 1. Events: GLIO now subscribes each store to Zid's order events (new order, status change, payment status, refund). Each event updates the store's figures in GLIO within seconds.
> 2. Synchronization: GLIO shows the store's orders as soon as they are placed ("Today so far"), and a change in the store (for example a cancellation) appears in GLIO straight away.
>
> The video shows, on a new development store: installation and activation, account creation, the first sync, a new order reaching GLIO, a status change, and a cancellation appearing in GLIO.
>
> Video: <link>
>
> We will resubmit the app for review now.
>
> Best regards,
> GLIO

## Don't

- Don't show WAKE UP's dashboard or workspace, the GLIO admin pages, Vercel, Supabase or any key.
- Don't sign in with your own GLIO account on the recording.
- Don't use WAKE UP's live store.
