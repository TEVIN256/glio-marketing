import { type ExpiringConnection, type RenderedNotification, SCOPE_LABELS, escapeHtml } from "@glio/reports";
import { dict } from "./i18n";
import { riyadhDateTime } from "./sync-status";

/**
 * "Reconnect before it stops" email (ADR-047): Arabic first, then English. Lists each ad account
 * whose token expires soon (or has), with the Riyadh date, and links to that client's page, where
 * "Connect … again" renews it. Everything escaped.
 */
export function renderExpiryEmail(args: { workspaceId: string; workspaceName: string; items: ExpiringConnection[]; appUrl: string; contactEmail: string }): RenderedNotification {
  const base = args.appUrl.replace(/\/$/, "");
  const ws = args.workspaceName.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 80);
  const subject = `GLIO: أعد ربط الحساب الإعلاني قبل أن يتوقف · Reconnect an ad account before it stops · ${ws}`.slice(0, 200);
  const now = Date.now();

  const section = (lang: "ar" | "en") => {
    const t = dict[lang];
    const dir = lang === "ar" ? "rtl" : "ltr";
    const align = lang === "ar" ? "right" : "left";
    const rows = args.items.map((i) => {
      const platform = SCOPE_LABELS[i.platform]?.[lang] ?? i.platform;
      const when = riyadhDateTime(i.expires_at);
      const line = (new Date(i.expires_at).getTime() <= now ? t.emailExpiryExpired : t.emailExpirySoon).replace("{date}", when);
      return {
        head: `${i.client_name} · ${platform}`, account: i.account_name ?? i.external_id, line,
        link: `${base}/w/${i.workspace_id}/c/${i.client_id}#${i.platform}`,
      };
    });
    const html = `
<div dir="${dir}" style="text-align:${align}">
<h2 style="margin:0 0 6px;font-size:18px">${escapeHtml(t.emailExpiryTitle)}</h2>
<p style="margin:0 0 14px;color:#56606b">${escapeHtml(t.emailExpiryIntro)}</p>
${rows.map((r) => `<div style="border:1px solid #e3e8f0;border-${align}:4px solid #d97706;border-radius:10px;padding:12px 14px;margin:0 0 10px">
<div style="font-size:12px;color:#56606b"><bdi>${escapeHtml(r.head)}</bdi></div>
<div style="font-weight:700;margin:4px 0"><bdi>${escapeHtml(r.account)}</bdi></div>
<div style="font-size:14px;color:#334155">${escapeHtml(r.line)}</div>
<p style="margin:10px 0 0"><a href="${escapeHtml(r.link)}" style="color:#2563eb;font-weight:600">${escapeHtml(t.emailExpiryButton)}</a></p>
</div>`).join("")}
</div>`;
    const text = [t.emailExpiryTitle, t.emailExpiryIntro, "",
      ...rows.flatMap((r) => [`- ${r.head}: ${r.account}`, `  ${r.line}`, `  ${t.emailExpiryButton}: ${r.link}`])].join("\n");
    return { html, text };
  };
  const ar = section("ar");
  const en = section("en");
  const contact = `<a href="mailto:${escapeHtml(args.contactEmail)}" style="color:#56606b">${escapeHtml(args.contactEmail)}</a>`;
  const footerHtml = `<div dir="rtl" style="text-align:right">${escapeHtml(dict.ar.emailApprovalsFooter)} ${contact}</div>`
    + `<div dir="ltr" style="text-align:left;margin-top:6px">${escapeHtml(dict.en.emailApprovalsFooter)} ${contact}</div>`;
  const html = `<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;background:#f3f5f8;font-family:Tahoma,Arial,'Segoe UI',sans-serif;color:#1b1f23">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#050b18;padding:18px 28px;text-align:right"><span style="color:#fff;font-weight:800;font-size:20px;letter-spacing:1px">GLIO<span style="color:#60a5fa">.</span></span></td></tr>
<tr><td style="padding:24px 28px">${ar.html}<hr style="border:0;border-top:1px solid #e3e8f0;margin:24px 0">${en.html}</td></tr>
<tr><td style="padding:14px 28px;background:#f8fafc;color:#56606b;font-size:12px">${footerHtml}</td></tr>
</table></td></tr></table></body></html>`;
  return {
    subject, html,
    text: `${ar.text}\n\n---\n\n${en.text}\n\n${dict.ar.emailApprovalsFooter} ${args.contactEmail}\n${dict.en.emailApprovalsFooter} ${args.contactEmail}`,
  };
}
