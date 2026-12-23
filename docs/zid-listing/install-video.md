# Install video for Zid's review

Zid asked (live test, 2026-12-22) for a video of the whole installation process, sent to their email. Record it only after the "today so far" fix (ADR-080) and the order events (ADR-081) are live on www.glioagency.org and the Webhooks scope is added to the app.

Target length: 6–10 minutes, one take, no editing needed. Show the screen only; voice is optional.

## Before recording

1. **A fresh development store.** In the Zid Partner Dashboard → Development stores, create a new one (for example "GLIO Video Store"). A store that never had GLIO shows the real first install. If it has no product, add one test product (any name, price 100 SAR) so you can place an order.
2. **A clean browser window.** Use a new Chrome profile or a guest window: no bookmarks bar, no other tabs, and **not signed in to GLIO**. That keeps WAKE UP, other workspaces and personal email off the video.
3. **A new GLIO account for the video:** `info+zidvideo@glioagency.org`. Mail to it arrives in the info@ inbox, so you can open the confirmation link. Never show the inbox list on screen, only the confirmation email.
4. **Screen recording on the Mac:** press Cmd+Shift+5 → "Record Selected Portion" (the browser window only) → Record. Stop with the stop button in the menu bar.
5. Close Slack, WhatsApp and mail notifications (Focus → Do Not Disturb).

## Recording (in this order)

Zid's email of 2026-12-23 asks the video to show, on a development store: **an event in the store (creating an order, changing its status) reaching the app right away**, and **store data syncing into the app, then a change in the store appearing in the app**. Steps 8 to 10 are those two points: take your time on them.

Sign in to the Partners Dashboard before you press Record, so no password is on the video.

1. **New development store.** Partners Dashboard → Development stores → create **GLIO Video Store** → open its dashboard.
2. **Test product.** Products → add **Test Product**, 100 SAR, stock 10, published.
3. **Install.** App Market → search "GLIO" (جليو) → GLIO Marketing → 14-day free trial → install → **Activate**. (If the app isn't listed in the App Market while it is returned, install it the same way you installed it on GLIO Test Store.)
4. **Zid's permission page** opens at once. Show the permissions (Orders read, Store details read, Webhooks) and approve.
5. **GLIO setup page:** "Zid store connected — GLIO setup required" → **Create a GLIO account** with `info+zidvideo@glioagency.org` and a password.
6. **Confirm the email:** open only the confirmation email (not the inbox list), click the link, back to the setup page.
7. **Create the workspace.** GLIO syncs the store and opens its page. Scroll to **Store sales**: "The store synced successfully and has no orders in this period", and **Today so far: Orders 0**. (Store data syncing into the app.)
8. **Event: new order.** In another tab, open the storefront, add Test Product to the cart, check out with cash on delivery, show the order confirmation. Back in GLIO, wait 5–10 seconds and **refresh the page** (don't press Sync): **Today so far: Orders 1**, net sales of the order, and "updated automatically by Zid's event: new order". Hold 3–4 seconds.
9. **Event: status change.** In the Zid dashboard → Orders → open the new order → change its status to **Preparing**. Back in GLIO, refresh: "updated automatically by Zid's event: order status changed" with the new time.
10. **A change in the store appears in the app.** Change the same order's status to **Cancelled** in Zid. Back in GLIO, refresh: **Today so far: Orders 0**, "Cancelled orders 1", "order status changed". Hold 3–4 seconds.
11. **Open GLIO from Zid:** Zid dashboard → My apps → GLIO Marketing → **Open App** → GLIO opens.
12. *(Optional)* Uninstall and install again: the store shows "needs reconnecting", then is active again with its history.

Stop the recording.

If an event step doesn't update after 30 seconds and a refresh, stop: don't send a video with a failure in it. Tell Claude the time, and check the Vercel logs for `zid_order_event`.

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
