import type { Metadata } from "next";
import { isolateNumbers } from "@/components/ReportView";
import { getLang } from "@/lib/i18n";
import { COMPANY, fill, site } from "@/lib/site";

export const metadata: Metadata = { title: "Support | الدعم · GLIO" };

/** Public support page (the Zid App Market listing's support channel): how to reach us, and common questions. */
export default async function SupportPage() {
  const lang = await getLang();
  const s = site[lang];
  const mail = `mailto:${COMPANY.email}?subject=${encodeURIComponent(s.supportEmailSubject)}&body=${encodeURIComponent(s.supportEmailBody)}`;
  return (
    <article className="policy stack">
      <h1>{s.supportTitle}</h1>
      <p>{fill(s.supportIntro, lang)}</p>
      <p>
        <a className="button primary" href={mail}>{s.supportCta}</a>{" "}
        <a className="email-link" href={`mailto:${COMPANY.email}`} dir="ltr">{COMPANY.email}</a>
      </p>
      <section>
        <p>{s.supportIncludeTitle}</p>
        <ul>
          {s.supportInclude.map((x) => <li key={x}>{x}</li>)}
        </ul>
      </section>
      <h2>{s.supportFaqTitle}</h2>
      {s.supportFaq.map((q) => (
        <section key={q.heading}>
          <h3>{q.heading}</h3>
          {q.paragraphs.map((p) => <p key={p}>{isolateNumbers(fill(p, lang))}</p>)}
        </section>
      ))}
      <p className="muted">
        <a href="/privacy">{s.navPrivacy}</a> · <a href="/terms">{s.navTerms}</a>
      </p>
    </article>
  );
}
