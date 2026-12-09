import { type AlertItem, type RenderedNotification, SCOPE_LABELS, escapeHtml, isolateHtml } from "@glio/reports";
import { type AlertKind, alertLine, alertTitle } from "./alerts";
import { dict } from "./i18n";

/**
 * "Needs attention" email (ADR-063): Arabic first, then English. One card per alert (client, channel,
 * account, what was found from the stored figures), linking to the client's page. Everything escaped.
 */
export function renderAlertsEmail(args: { workspaceId: string; workspaceName: string; items: AlertItem[]; appUrl: string; contactEmail: string }): RenderedNotification {
  const base = args.appUrl.replace(/\/$/, "");
  const ws = args.workspaceName.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 80);
  const subject = `${dict.en.emailAlertsSubject} · ${ws}`.slice(0, 200);
  const tone: Record<AlertKind, string> = { sync_failing: "#b42318", delivery_stopped: "#d97706", spend_spike: "#d97706" };

  const section = (lang: "ar" | "en") => {
    const t = dict[lang];
    const dir = lang === "ar" ? "rtl" : "ltr";
    const align = lang === "ar" ? "right" : "left";
    const rows = args.items.map((i) => {
      const platform = SCOPE_LABELS[i.platform]?.[lang] ?? i.platform;
      return {
        head: `${i.client_name} · ${platform}`, account: i.account_name ?? i.external_id,
        title: alertTitle(i.kind, t), line: alertLine(i, lang, t), color: tone[i.kind],
        link: `${base}/w/${i.workspace_id}/c/${i.client_id}#alerts`,
      };
    });
    const html = `
<div dir="${dir}" style="text-align:${align}">
<h2 style="margin:0 0 6px;font-size:18px">${escapeHtml(t.alertsTitle)}</h2>
<p style="margin:0 0 14px;color:#56606b">${escapeHtml(t.emailAlertsIntro)}</p>
${rows.map((r) => `<div style="border:1px solid #e3e8f0;border-${align}:4px solid ${r.color};border-radius:10px;padding:12px 14px;margin:0 0 10px">
<div style="font-size:12px;color:#56606b"><bdi>${escapeHtml(r.head)}</bdi> · <bdi>${escapeHtml(r.account)}</bdi></div>
<div style="font-weight:700;margin:4px 0;color:${r.color}">${escapeHtml(r.title)}</div>
<div style="font-size:14px;color:#334155;line-height:1.6">${isolateHtml(r.line)}</div>
<p style="margin:10px 0 0"><a href="${escapeHtml(r.link)}" style="color:#2563eb;font-weight:600">${escapeHtml(t.emailAlertsButton)}</a></p>
</div>`).join("")}
</div>`;
    const text = [t.alertsTitle, t.emailAlertsIntro, "",
      ...rows.flatMap((r) => [`- ${r.head}: ${r.account}`, `  ${r.title}: ${r.line}`, `  ${t.emailAlertsButton}: ${r.link}`])].join("\n");
    return { html, text };
  };
  const ar = section("ar");
  const en = section("en");
  const contact = `<a href="mailto:${escapeHtml(args.contactEmail)}" style="color:#56606b">${escapeHtml(args.contactEmail)}</a>`;
  const footerHtml = `<div dir="rtl" style="text-align:right">${escapeHtml(dict.ar.emailAlertsFooter)} ${contact}</div>`
    + `<div dir="ltr" style="text-align:left;margin-top:6px">${escapeHtml(dict.en.emailAlertsFooter)} ${contact}</div>`;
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
    text: `${ar.text}\n\n---\n\n${en.text}\n\n${dict.ar.emailAlertsFooter} ${args.contactEmail}\n${dict.en.emailAlertsFooter} ${args.contactEmail}`,
  };
}
