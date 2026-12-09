import { CloudWhatsAppSender, ResendMailer, notifyClientAlerts, notifyExpiringConnections, notifyPendingApprovals } from "@glio/reports";
import { renderAlertsEmail } from "./alerts-email";
import { renderApprovalEmail } from "./approval-email";
import { renderExpiryEmail } from "./expiry-email";
import { env } from "./env";
import { describeError } from "./errors";
import { serverDb } from "./server-db";
import { whatsappAlertParams } from "./whatsapp";

/** SERVER ONLY. The WhatsApp sender (ADR-071), or null when it isn't configured. */
export function whatsappSender(): CloudWhatsAppSender | null {
  if (!env.whatsappConfigured()) return null;
  return new CloudWhatsAppSender({
    accessToken: env.whatsappAccessToken(), phoneNumberId: env.whatsappPhoneNumberId(),
    template: env.whatsappTemplate(), language: env.whatsappLanguage(), graphVersion: env.whatsappGraphVersion(),
  });
}

/**
 * SERVER ONLY. Email owners/managers about pending approval requests not yet
 * announced. Never throws: a notification problem must not break the action
 * that created the requests. Does nothing when email isn't configured (the
 * requests stay unannounced and go out once it is).
 */
export async function notifyApprovals(args: { workspaceId?: string; excludeUserId?: string } = {}) {
  if (!env.emailConfigured()) return [];
  try {
    const results = await notifyPendingApprovals(
      {
        db: serverDb(), mailer: new ResendMailer(env.resendApiKey()), from: env.reportsFrom(), replyTo: env.reportsReplyTo(),
        render: (r) => renderApprovalEmail({ ...r, appUrl: env.appUrl(), contactEmail: env.reportsReplyTo() }),
      },
      args,
    );
    if (results.length) console.info(JSON.stringify({ event: "approvals_notified", results }));
    return results;
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "approvals_notify_failed", code: d.code, error: d.message }));
    return [];
  }
}

/**
 * SERVER ONLY. Email owners/managers about ad connections whose token expires within 7 days (or has),
 * once per token (ADR-047). Never throws; does nothing when email isn't configured.
 */
export async function notifyExpiringTokens() {
  if (!env.emailConfigured()) return [];
  try {
    const results = await notifyExpiringConnections({
      db: serverDb(), mailer: new ResendMailer(env.resendApiKey()), from: env.reportsFrom(), replyTo: env.reportsReplyTo(),
      render: (r) => renderExpiryEmail({ ...r, appUrl: env.appUrl(), contactEmail: env.reportsReplyTo() }),
    });
    if (results.length) console.info(JSON.stringify({ event: "token_expiry_notified", results }));
    return results;
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "token_expiry_notify_failed", code: d.code, error: d.message }));
    return [];
  }
}

/**
 * SERVER ONLY. Email owners/managers about new daily alerts (ADR-063), once per alert, and send them on WhatsApp to
 * those who turned it on when WhatsApp is configured (ADR-071). Never throws; does nothing when email isn't
 * configured (alerts stay visible in GLIO, and recent ones go out once it is).
 */
export async function notifyAlerts(today: string) {
  if (!env.emailConfigured()) return [];
  try {
    let sender: CloudWhatsAppSender | null = null;
    try {
      sender = whatsappSender();
    } catch (err) { // misconfigured (e.g. a bad phone number id): email still goes out
      console.error(JSON.stringify({ event: "whatsapp_not_configured", code: describeError(err).code }));
    }
    const results = await notifyClientAlerts({
      db: serverDb(), mailer: new ResendMailer(env.resendApiKey()), from: env.reportsFrom(), replyTo: env.reportsReplyTo(),
      render: (r) => renderAlertsEmail({ ...r, appUrl: env.appUrl(), contactEmail: env.reportsReplyTo() }),
      ...(sender ? { whatsapp: { sender, render: whatsappAlertParams } } : {}),
    }, { today });
    if (results.length) console.info(JSON.stringify({ event: "alerts_notified", results }));
    return results;
  } catch (err) {
    const d = describeError(err);
    console.error(JSON.stringify({ event: "alerts_notify_failed", code: d.code, error: d.message }));
    return [];
  }
}
