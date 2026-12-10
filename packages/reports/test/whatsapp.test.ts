import { describe, expect, it } from "vitest";
import { CloudWhatsAppSender, WHATSAPP_PARAM_MAX, type WhatsAppFetch, whatsappParam } from "../src/index.ts";

/** WhatsApp Cloud API sender (ADR-071). No network: a fake fetch. SYNTHETIC: +999 is an unassigned country code. */
const cfg = { accessToken: "test-token", phoneNumberId: "1234567890", template: "glio_alerts", language: "ar" };
const fake = (status: number, body: unknown) => {
  const calls: Array<{ url: string; init: Parameters<WhatsAppFetch>[1] }> = [];
  const f: WhatsAppFetch = async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => body };
  };
  return { f, calls };
};

describe("CloudWhatsAppSender", () => {
  it("sends the approved template with the body variables", async () => {
    const { f, calls } = fake(200, { messaging_product: "whatsapp", messages: [{ id: "wamid.TEST" }] });
    expect(await new CloudWhatsAppSender(cfg, f).send({ to: "+999000000003", params: ["3 new\nalerts", "Test Agency"] })).toEqual({ id: "wamid.TEST" });
    expect(calls[0]!.url).toBe("https://graph.facebook.com/v25.0/1234567890/messages");
    expect(calls[0]!.init.headers.Authorization).toBe("Bearer test-token");
    expect(JSON.parse(calls[0]!.init.body)).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "+999000000003", type: "template",
      template: { name: "glio_alerts", language: { code: "ar" }, components: [{ type: "body", parameters: [
        { type: "text", text: "3 new alerts" }, { type: "text", text: "Test Agency" }] }] },
    });
  });

  it("turns Meta's error codes into ours, without echoing the message", async () => {
    for (const [code, ours, retryable] of [[190, "WHATSAPP_TOKEN_EXPIRED", false], [131026, "WHATSAPP_UNDELIVERABLE", false],
      [132001, "WHATSAPP_TEMPLATE_MISSING", false], [130429, "WHATSAPP_RATE_LIMITED", true], [99999, "WHATSAPP_99999", false]] as const) {
      const { f } = fake(400, { error: { code, message: "to +999000000003 failed" } });
      const err = await new CloudWhatsAppSender(cfg, f).send({ to: "+999000000003", params: ["x", "y"] }).catch((e) => e);
      expect({ code: err.code, retryable: err.retryable }).toEqual({ code: ours, retryable });
      expect(err.message).not.toContain("+966");
    }
    const paused = fake(200, { messages: [{ id: "wamid.P", message_status: "paused" }] });
    await expect(new CloudWhatsAppSender(cfg, paused.f).send({ to: "+999000000003", params: [] })).rejects.toMatchObject({ code: "WHATSAPP_PAUSED", retryable: true });
    expect(paused.calls[0]!.init.signal).toBeInstanceOf(AbortSignal); // every request has a time limit
    const { f } = fake(200, { messages: [] });
    await expect(new CloudWhatsAppSender(cfg, f).send({ to: "+999000000003", params: [] })).rejects.toMatchObject({ code: "WHATSAPP_BAD_RESPONSE" });
  });

  it("refuses to start without a token, with a bad phone number id or version", () => {
    expect(() => new CloudWhatsAppSender({ ...cfg, accessToken: "" })).toThrow(/not configured/);
    expect(() => new CloudWhatsAppSender({ ...cfg, phoneNumberId: "12/../x" })).toThrow(/digits/);
    expect(() => new CloudWhatsAppSender({ ...cfg, graphVersion: "latest" })).toThrow(/v25.0/);
  });

  it("body variables are one line and short", () => {
    expect(whatsappParam("  a\t\tb \n c  ")).toBe("a b c");
    expect(whatsappParam("x".repeat(500))).toHaveLength(WHATSAPP_PARAM_MAX);
  });
});
