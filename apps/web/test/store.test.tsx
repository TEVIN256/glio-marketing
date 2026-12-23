import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StoreCard } from "@/components/app/StoreCard";
import { dict } from "@/lib/i18n";
import { type StoreView, trackingVerdict } from "@/lib/store";

describe("tracking check", () => {
  const base = { storeGrossMinor: 1_000_000n, storeOrders: 40, tiktokSpendMinor: 200_000n };
  it("flags double counting when TikTok claims more than the whole store sold", () => {
    expect(trackingVerdict({ ...base, tiktokWebValueMinor: 1_200_000n })).toBe("double_counting");
    expect(trackingVerdict({ ...base, tiktokWebValueMinor: 1_040_000n })).toBe("consistent"); // within 5% timing tolerance
  });
  it("flags a missing pixel when the store sells and ads run but TikTok records almost nothing", () => {
    expect(trackingVerdict({ ...base, tiktokWebValueMinor: 5_000n })).toBe("pixel_missing");
    expect(trackingVerdict({ ...base, storeOrders: 10, tiktokWebValueMinor: 5_000n })).toBe("consistent"); // too few orders to judge
  });
  it("says so when there isn't enough to compare", () => {
    expect(trackingVerdict({ ...base, tiktokSpendMinor: 0n, tiktokWebValueMinor: 1n })).toBe("not_enough_data");
    expect(trackingVerdict({ ...base, tiktokWebValueMinor: null })).toBe("not_enough_data");
    expect(trackingVerdict({ ...base, storeOrders: 3, tiktokWebValueMinor: 1n })).toBe("not_enough_data");
  });
});

const noop = async () => {};
const props = { ws: "w", client: "c", period: { from: "2026-01-01", to: "2026-01-30" }, actions: { connect: noop, sync: noop, disconnect: noop } };
const view: StoreView = {
  connection: { id: "s1", platform: "zid", name: "Test Store", externalStoreId: "42", currency: "SAR", status: "active", lastErrorCode: null, lastSyncedAt: null },
  daysWithData: 30, periodDays: 30, currency: "SAR", orders: 120, grossMinor: 3_600_000n, refundedMinor: 100_000n, netMinor: 3_500_000n,
  cancelledOrders: 4, partiallyRefundedOrders: 0, adSpendMinor: 1_000_000n, tiktokSpendMinor: 800_000n, tiktokWebValueMinor: 1_800_000n, tracking: "consistent",
  today: null,
};

describe("StoreCard", () => {
  it("offers Connect to managers when no store is connected", () => {
    const html = renderToStaticMarkup(<StoreCard view={null} t={dict.en} lang="en" canManage {...props} />);
    expect(html).toContain(dict.en.zidConnect);
    expect(renderToStaticMarkup(<StoreCard view={null} t={dict.en} lang="en" canManage={false} {...props} />)).not.toContain("<button");
  });
  it("shows orders, net sales, overall ROAS (net ÷ spend) and the tracking verdict", () => {
    const html = renderToStaticMarkup(<StoreCard view={view} t={dict.ar} lang="ar" canManage {...props} />);
    expect(html).toContain("120");
    expect(html).toContain("35,000.00");
    expect(html).toContain("3.50×");
    expect(html).toContain(dict.ar.trackOk);
    expect(html).toContain("50%"); // TikTok credits itself with half of gross sales
  });
  it("tells viewers when the period isn't fully synced, and asks to reconnect after a refused sign-in", () => {
    const html = renderToStaticMarkup(<StoreCard view={{
      ...view, daysWithData: 12, tracking: "not_enough_data",
      connection: { ...view.connection, status: "needs_reauth", lastErrorCode: "ZID_UNAUTHORIZED" },
    }} t={dict.en} lang="en" canManage {...props} />);
    expect(html).toContain("12 of the 30 days");
    expect(html).toContain(dict.en.storeReconnect);
    expect(html).toContain("ZID_UNAUTHORIZED");
  });
  it("shows today so far as provisional, and says a synced store with no orders synced fine", () => {
    const fresh: StoreView = {
      ...view, orders: 0, grossMinor: 0n, refundedMinor: 0n, netMinor: 0n, cancelledOrders: 0, adSpendMinor: null,
      tiktokSpendMinor: null, tiktokWebValueMinor: null, tracking: "not_enough_data",
      connection: { ...view.connection, lastSyncedAt: "2026-01-31T10:00:00.000Z" },
      today: { day: "2026-01-31", checkedAt: "2026-01-31T10:00:00.000Z", currency: "SAR", orders: 1, netMinor: 11_500n, cancelledOrders: 1, zidEvent: "order.status.update" },
    };
    const html = renderToStaticMarkup(<StoreCard view={fresh} t={dict.en} lang="en" canManage {...props} />);
    expect(html).toContain(dict.en.storeTodayTitle);
    expect(html).toContain('<div class="today-value"><span class="num">1</span></div>'); // today's orders in their own box
    expect(html).toContain(dict.en.storePeriodTitle);
    expect(html).toContain("115.00");
    expect(html).toContain("Provisional");
    expect(html).toContain("updated automatically by Zid&#x27;s event: order status changed");
    expect(html).toContain("Cancelled orders <span class=\"num\">1</span>");
    expect(html).toContain("synced successfully");
    // Not before the first sync, nor when the period has orders, nor without a today check.
    const plain = renderToStaticMarkup(<StoreCard view={view} t={dict.en} lang="en" canManage {...props} />);
    expect(plain).not.toContain("synced successfully");
    expect(plain).not.toContain(dict.en.storeTodayTitle);
  });
  it("offers each store platform whose app keys are set, and only those", () => {
    const both = renderToStaticMarkup(<StoreCard view={null} t={dict.en} lang="en" canManage {...props} actions={{ ...props.actions, connectSalla: noop }} />);
    expect(both).toContain(dict.en.zidConnect);
    expect(both).toContain(dict.en.sallaConnect);
    expect(both).toContain("Salla dashboard in this browser first");
    const sallaOnly = renderToStaticMarkup(<StoreCard view={null} t={dict.ar} lang="ar" canManage {...props}
      actions={{ connectSalla: noop, sync: noop, disconnect: noop }} />);
    expect(sallaOnly).toContain(dict.ar.sallaConnect);
    expect(sallaOnly).not.toContain(dict.ar.zidConnect);
  });
  it("names a Salla store as Salla, and reconnects it through Salla", () => {
    const salla = { ...view, connection: { ...view.connection, platform: "salla" as const, externalStoreId: "1601633483", status: "needs_reauth" as const, lastErrorCode: "SALLA_UNAUTHORIZED" } };
    const html = renderToStaticMarkup(<StoreCard view={salla} t={dict.en} lang="en" canManage {...props} actions={{ sync: noop, disconnect: noop, connectSalla: noop }} />);
    expect(html).toContain("Salla 1601633483");
    expect(html).not.toContain("Zid 1601633483");
    expect(html).toContain(dict.en.storeReconnect);
    expect(html).toContain("Salla refused the store");
    // Without Salla's keys there is nothing to reconnect with: no button.
    const noKeys = renderToStaticMarkup(<StoreCard view={salla} t={dict.en} lang="en" canManage {...props} actions={{ connect: noop, sync: noop, disconnect: noop }} />);
    expect(noKeys).not.toContain(dict.en.storeReconnect);
  });
});
