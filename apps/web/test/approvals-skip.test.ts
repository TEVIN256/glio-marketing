import { describe, expect, it } from "vitest";
import { decodeSkipped } from "@/lib/approvals";

const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

describe("why no suggestion (URL list)", () => {
  it("decodes names, reasons and the 7-day numbers; drops anything unexpected", () => {
    const list = decodeSkipped(enc([
      ["Test Campaign A", "within_range", "SAR", "123450", "12.5", 96],
      ["Test Campaign B", "no_conversions_below_pause_spend", "SAR", "5000", "0", null],
      ["Old format", "not_running"],
      ["Bad", "made_up_reason", "SAR", "1", "1", 1],
      ["Bad numbers", "within_range", "SAR", "12a", "1", 1],
    ]));
    expect(list).toEqual([
      { name: "Test Campaign A", reason: "within_range", detail: { currency: "SAR", spendMinor: 123450n, conversions: "12.5", cpaPct: 96 } },
      { name: "Test Campaign B", reason: "no_conversions_below_pause_spend", detail: { currency: "SAR", spendMinor: 5000n, conversions: "0", cpaPct: null } },
      { name: "Old format", reason: "not_running", detail: null },
      { name: "Bad numbers", reason: "within_range", detail: null },
    ]);
    expect(decodeSkipped("not-base64-json")).toEqual([]);
  });
});
