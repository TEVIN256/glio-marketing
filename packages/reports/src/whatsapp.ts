/**
 * Sending WhatsApp messages (ADR-071) through Meta's WhatsApp Business Cloud API, over HTTP (no SDK).
 *
 * Business-started messages must use a template the business has had approved in WhatsApp Manager. GLIO uses one
 * Utility template with two body variables, positional ({{1}}, {{2}}); the wording around them lives in the
 * template, the variables come from the caller.
 *
 * Request (Meta docs, checked 2026-12-09): POST https://graph.facebook.com/{version}/{phone-number-id}/messages,
 * "Authorization: Bearer <token>", JSON { messaging_product: "whatsapp", recipient_type: "individual", to,
 * type: "template", template: { name, language: { code }, components: [{ type: "body", parameters: [{ type:
 * "text", text }] }] } }. Success: { messages: [{ id, message_status }] } (accepted, held_for_quality_assessment
 * or paused). Errors: { error: { code, message, error_data } }; the
 * codes handled are 190 (token expired), 131026 (not deliverable / not a WhatsApp number), 132000 / 132001 /
 * 132012 (template parameters / template missing or not approved), 130429 / 131056 (rate limits, retryable).
 */

export interface WhatsAppMessage {
  /** International format, e.g. +9665XXXXXXXX */
  to: string;
  /** The template's body variables, in order. */
  params: string[];
}

export interface WhatsAppSender {
  send(message: WhatsAppMessage): Promise<{ id: string }>;
}

export class WhatsAppError extends Error {
  constructor(message: string, readonly code: string, readonly retryable: boolean) {
    super(message);
    this.name = "WhatsAppError";
  }
}

export type WhatsAppFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

/** A send that takes longer is abandoned (and retried at the next run): the cron jobs have 60 s in all. */
export const WHATSAPP_TIMEOUT_MS = 10_000;

/** Graph API version used unless WHATSAPP_GRAPH_VERSION says otherwise (v25.0 is supported until 2028-07-29). */
export const WHATSAPP_DEFAULT_GRAPH_VERSION = "v25.0";
/** A body variable can't hold new lines, tabs or runs of spaces; keep it short. */
export const WHATSAPP_PARAM_MAX = 200;

/** One line, single spaces, at most WHATSAPP_PARAM_MAX characters. */
export function whatsappParam(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > WHATSAPP_PARAM_MAX ? `${one.slice(0, WHATSAPP_PARAM_MAX - 1)}…` : one;
}

const KNOWN: Record<number, { code: string; retryable: boolean }> = {
  190: { code: "WHATSAPP_TOKEN_EXPIRED", retryable: false },
  131026: { code: "WHATSAPP_UNDELIVERABLE", retryable: false },
  132000: { code: "WHATSAPP_TEMPLATE_PARAMS", retryable: false },
  132001: { code: "WHATSAPP_TEMPLATE_MISSING", retryable: false },
  132012: { code: "WHATSAPP_TEMPLATE_PARAMS", retryable: false },
  130429: { code: "WHATSAPP_RATE_LIMITED", retryable: true },
  131056: { code: "WHATSAPP_RATE_LIMITED", retryable: true },
};

export class CloudWhatsAppSender implements WhatsAppSender {
  constructor(
    private readonly cfg: { accessToken: string; phoneNumberId: string; template: string; language: string; graphVersion?: string },
    private readonly fetchImpl: WhatsAppFetch = globalThis.fetch as unknown as WhatsAppFetch,
  ) {
    if (!cfg.accessToken || !cfg.phoneNumberId) throw new WhatsAppError("WhatsApp is not configured", "WHATSAPP_NOT_CONFIGURED", false);
    if (!/^\d+$/.test(cfg.phoneNumberId)) throw new WhatsAppError("WhatsApp phone number id must be digits", "WHATSAPP_NOT_CONFIGURED", false);
    if (!/^v\d+\.\d+$/.test(cfg.graphVersion ?? WHATSAPP_DEFAULT_GRAPH_VERSION)) {
      throw new WhatsAppError("WhatsApp Graph version must look like v25.0", "WHATSAPP_NOT_CONFIGURED", false);
    }
  }

  async send(m: WhatsAppMessage): Promise<{ id: string }> {
    const version = this.cfg.graphVersion ?? WHATSAPP_DEFAULT_GRAPH_VERSION;
    let res: { status: number; json(): Promise<unknown> };
    try {
      res = await this.fetchImpl(`https://graph.facebook.com/${version}/${this.cfg.phoneNumberId}/messages`, {
        method: "POST",
        signal: AbortSignal.timeout(WHATSAPP_TIMEOUT_MS),
        headers: { Authorization: `Bearer ${this.cfg.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp", recipient_type: "individual", to: m.to, type: "template",
          template: {
            name: this.cfg.template, language: { code: this.cfg.language },
            components: [{ type: "body", parameters: m.params.map((p) => ({ type: "text", text: whatsappParam(p) })) }],
          },
        }),
      });
    } catch {
      throw new WhatsAppError("Could not reach WhatsApp", "WHATSAPP_NETWORK", true);
    }
    const body = (await res.json().catch(() => null)) as
      { messages?: Array<{ id?: unknown; message_status?: unknown }>; error?: { code?: unknown } } | null;
    if (res.status < 200 || res.status >= 300 || body?.error) {
      // Only the numeric code is kept: the message text could quote the number or the template.
      const code = typeof body?.error?.code === "number" ? body.error.code : null;
      const known = code !== null ? KNOWN[code] : undefined;
      throw new WhatsAppError(`WhatsApp returned HTTP ${res.status}${code !== null ? ` (code ${code})` : ""}`,
        known?.code ?? (code !== null ? `WHATSAPP_${code}` : `WHATSAPP_HTTP_${res.status}`),
        known?.retryable ?? (res.status === 429 || res.status >= 500));
    }
    const id = body?.messages?.[0]?.id;
    if (typeof id !== "string" || !id) throw new WhatsAppError("WhatsApp response had no message id", "WHATSAPP_BAD_RESPONSE", false);
    // "accepted" or "held_for_quality_assessment" go out; "paused" (Meta paused the template) doesn't: retry later.
    if (body?.messages?.[0]?.message_status === "paused") throw new WhatsAppError("WhatsApp paused the message", "WHATSAPP_PAUSED", true);
    return { id };
  }
}
