import type { AlertItem } from "@glio/reports";
import { URGENT_ALERT_KINDS } from "./alerts";

/**
 * WhatsApp alerts (ADR-071). The approved template is in Arabic, with two body variables:
 *   "GLIO: {{1}} في مساحة العمل {{2}}. افتح GLIO لرؤية التفاصيل: https://www.glioagency.org"
 * {{1}} says how many alerts (and how many urgent), {{2}} is the workspace name. No client names or figures go to
 * WhatsApp: a mistyped number would otherwise receive a client's business details.
 */

/** "05XXXXXXXX", "5XXXXXXXX", "9665…", "009665…", "+9665…", "+44…" -> "+…" (international), or null. */
export function normalizeWhatsAppNumber(input: string): string | null {
  const raw = input.replace(/[\s\-().‎‏]/g, "").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  let n: string;
  if (/^05\d{8}$/.test(raw)) n = `+966${raw.slice(1)}`;
  else if (/^5\d{8}$/.test(raw)) n = `+966${raw}`;
  else if (/^9665\d{8}$/.test(raw)) n = `+${raw}`;
  else if (/^00[1-9]\d{7,14}$/.test(raw)) n = `+${raw.slice(2)}`;
  else if (/^\+[1-9]\d{7,14}$/.test(raw)) n = raw;
  else return null;
  // A Saudi number must be a mobile one: +966 5XXXXXXXX.
  if (n.startsWith("+966") && !/^\+9665\d{8}$/.test(n)) return null;
  return n;
}

/** Arabic count phrase: 1 / 2 / 3-10 / 11+ take different forms. */
export function alertCountPhrase(n: number): string {
  if (n === 1) return "تنبيه جديد يحتاج انتباهك";
  if (n === 2) return "تنبيهان جديدان يحتاجان انتباهك";
  if (n <= 10) return `${n} تنبيهات جديدة تحتاج انتباهك`;
  return `${n} تنبيهًا جديدًا يحتاج انتباهك`;
}

/** The template's body variables for a person's new alerts in one workspace. */
export function whatsappAlertParams(args: { workspaceName: string; items: Pick<AlertItem, "kind">[] }): string[] {
  const urgent = args.items.filter((i) => (URGENT_ALERT_KINDS as readonly string[]).includes(i.kind)).length;
  const phrase = alertCountPhrase(args.items.length) + (urgent > 0 ? ` (العاجل منها: ${urgent})` : "");
  return [phrase, args.workspaceName || "GLIO"];
}

/** The same template, for the "send a test message" button. */
export const WHATSAPP_TEST_PARAMS = (workspaceName: string) => ["رسالة تجريبية، وتنبيهات واتساب تعمل", workspaceName || "GLIO"];
