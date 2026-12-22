# Install video for Zid's review

Zid asked (live test, 2026-12-22) for a video of the whole installation process, sent to their email. Record it only after the "today so far" fix (ADR-080) is live on www.glioagency.org.

Target length: 4–6 minutes, one take, no editing needed. Show the screen only; voice is optional.

## Before recording

1. **A fresh development store.** In the Zid Partner Dashboard → Development stores, create a new one (for example "GLIO Video Store"). A store that never had GLIO shows the real first install. If it has no product, add one test product (any name, price 100 SAR) so you can place an order.
2. **A clean browser window.** Use a new Chrome profile or a guest window: no bookmarks bar, no other tabs, and **not signed in to GLIO**. That keeps WAKE UP, other workspaces and personal email off the video.
3. **A new GLIO account for the video:** `info+zidvideo@glioagency.org`. Mail to it arrives in the info@ inbox, so you can open the confirmation link. Never show the inbox list on screen, only the confirmation email.
4. **Screen recording on the Mac:** press Cmd+Shift+5 → "Record Selected Portion" (the browser window only) → Record. Stop with the stop button in the menu bar.
5. Close Slack, WhatsApp and mail notifications (Focus → Do Not Disturb).

## Recording (in this order)

1. **Zid App Market.** Open the new store's dashboard → App Market → search "GLIO" (جليو) → open GLIO Marketing. Show the listing for 2–3 seconds.
2. **Install.** Choose the plan (14-day free trial) and install. Click **Activate**.
3. **Zid's permission page** opens straight away. Show the two permissions (Orders read, Store details read) and approve.
4. **GLIO setup page:** "Zid store connected — GLIO setup required". Click **Create a GLIO account**, enter `info+zidvideo@glioagency.org` and a password, and submit.
5. **Confirm the email.** Open the confirmation email, click the link, and come back to the same setup page.
6. **Create the workspace** for the store. GLIO syncs the first 30 days and opens the store's page. Scroll to **Store sales**. It shows:
   - "Last synced" with the current time;
   - "The store synced successfully and has no orders in this period";
   - "Today so far: Orders 0".
7. **Place a test order.** In another tab, open the store's storefront, add the test product to the cart and check out (cash on delivery is the simplest). Show the order confirmation.
8. **Back to GLIO.** Click **Sync store sales**. Store sales now shows **"Today so far: Orders 1"** with the order's net sales and the time of the check. This is the moment the reviewers missed: keep it on screen for 3–4 seconds.
9. **Open GLIO from Zid.** In the Zid dashboard → Installed apps → GLIO Marketing → **Open App**: it opens GLIO, already signed in.
10. **Optional, uninstall and reinstall** (Zid's checklist covers it): uninstall GLIO from the store, open GLIO's store page (it shows the store needs reconnecting), reinstall and click Activate → approve → the store is active again with its history kept.

Stop the recording.

## Sending it

- The file will be too large for an email attachment. Upload it to Google Drive (info@glioagency.org) with "Anyone with the link can view", or to YouTube as **Unlisted**, and email the link.
- Reply in the same email thread as Zid's live-testing booking, so it reaches the same reviewers.

Short email (English; send an Arabic version too if the thread was in Arabic):

> Subject: GLIO Marketing (app 9406): installation video
>
> Hello,
>
> Thank you for today's live test. As agreed, here is a video of the full installation on a new development store: install and Activate, Zid's permission page, account creation, the first sync, and a test order placed the same day appearing in GLIO after "Sync store sales".
>
> Video: <link>
>
> In today's call the new store had no orders before that day, and GLIO showed completed days only, so the test order didn't appear. GLIO now also shows "Today so far" for the store, which the video shows at the end.
>
> Best regards,
> GLIO

## Don't

- Don't show WAKE UP's dashboard or workspace, the GLIO admin pages, Vercel, Supabase or any key.
- Don't sign in with your own GLIO account on the recording.
- Don't use WAKE UP's live store.
