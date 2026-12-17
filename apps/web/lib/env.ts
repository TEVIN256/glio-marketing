/**
 * Environment access. Values are read when used (not at import), so the app
 * builds without secrets present.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name} (see apps/web/.env.example)`);
  return value;
}

export const env = {
  supabaseUrl: () => required("NEXT_PUBLIC_SUPABASE_URL"),
  supabasePublishableKey: () => required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
  /** SERVER ONLY: direct Postgres connection for server-side writes. */
  databaseUrl: () => required("DATABASE_URL"),
  anthropicConfigured: () => Boolean(process.env.ANTHROPIC_API_KEY),
  /** Supabase secret API key (SERVER ONLY): used only to delete a person's sign-in record. */
  supabaseSecretKey: () => process.env.SUPABASE_SECRET_KEY ?? "",
  accountDeletionConfigured: () => Boolean(process.env.SUPABASE_SECRET_KEY),
  demoMode: () => process.env.GLIO_DEMO_MODE === "1",
  /** Comma-separated emails of the people who run this GLIO install (ADR-076). Not secret, but private. */
  operatorEmails: () => process.env.GLIO_OPERATOR_EMAILS ?? "",
  /** TikTok Marketing API app (developer portal). The secret is SERVER ONLY. */
  tiktokAppId: () => required("TIKTOK_APP_ID"),
  tiktokAppSecret: () => required("TIKTOK_APP_SECRET"),
  tiktokConfigured: () => Boolean(process.env.TIKTOK_APP_ID && process.env.TIKTOK_APP_SECRET),
  /** Must match the "Advertiser redirect URL" registered with TikTok exactly. */
  tiktokRedirectUri: () => process.env.TIKTOK_REDIRECT_URI || "https://www.glioagency.org/integrations/tiktok/callback",
  /** Snapchat Marketing API app (Snap Business Manager → Business Details → OAuth apps). The secret is SERVER ONLY. */
  snapchatClientId: () => required("SNAPCHAT_CLIENT_ID"),
  snapchatClientSecret: () => required("SNAPCHAT_CLIENT_SECRET"),
  snapchatConfigured: () => Boolean(process.env.SNAPCHAT_CLIENT_ID && process.env.SNAPCHAT_CLIENT_SECRET),
  /** Must match the OAuth app's redirect URI in Snap Business Manager exactly. */
  snapchatRedirectUri: () => process.env.SNAPCHAT_REDIRECT_URI || "https://www.glioagency.org/integrations/snapchat/callback",
  /**
   * Meta app (developers.facebook.com, Facebook Login for Business). META_CONFIG_ID is the login
   * configuration (system-user token, ads_read). The secret is SERVER ONLY.
   */
  metaAppId: () => required("META_APP_ID"),
  metaAppSecret: () => required("META_APP_SECRET"),
  metaConfigId: () => required("META_CONFIG_ID"),
  metaConfigured: () => Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET && process.env.META_CONFIG_ID),
  /** Must be listed in the Meta app's Facebook Login for Business → Settings → Valid OAuth Redirect URIs. */
  metaRedirectUri: () => process.env.META_REDIRECT_URI || "https://www.glioagency.org/integrations/meta/callback",
  /** Google Cloud project "GLIO" OAuth client (Google Auth Platform → Clients → GLIO web). The secret is SERVER ONLY. */
  googleAdsClientId: () => required("GOOGLE_ADS_CLIENT_ID"),
  googleAdsClientSecret: () => required("GOOGLE_ADS_CLIENT_SECRET"),
  googleAdsConfigured: () => Boolean(process.env.GOOGLE_ADS_CLIENT_ID && process.env.GOOGLE_ADS_CLIENT_SECRET),
  /** Must be listed in the OAuth client's Authorized redirect URIs exactly. */
  googleAdsRedirectUri: () => process.env.GOOGLE_ADS_REDIRECT_URI || "https://www.glioagency.org/integrations/google/callback",
  /** Zid Partner app (read-only store sales). The secret is SERVER ONLY. */
  zidClientId: () => required("ZID_CLIENT_ID"),
  zidClientSecret: () => required("ZID_CLIENT_SECRET"),
  zidConfigured: () => Boolean(process.env.ZID_CLIENT_ID && process.env.ZID_CLIENT_SECRET),
  /** Must match the app's Callback URL in Zid's Partner Dashboard exactly. */
  zidRedirectUri: () => process.env.ZID_REDIRECT_URI || "https://www.glioagency.org/integrations/zid/callback",
  /**
   * The Zid App Market app (ADR-079): a second, public app. Its keys are separate from the private app's
   * (WAKE UP's tokens were issued by the private one and refresh with its keys). Same Callback URL.
   */
  zidMarketClientId: () => required("ZID_MARKET_CLIENT_ID"),
  zidMarketClientSecret: () => required("ZID_MARKET_CLIENT_SECRET"),
  zidMarketConfigured: () => Boolean(process.env.ZID_MARKET_CLIENT_ID && process.env.ZID_MARKET_CLIENT_SECRET),
  /** Sent by Zid in the X-Glio-Webhook-Secret header of App Market events (set in the Partner Dashboard). */
  zidWebhookSecret: () => process.env.ZID_WEBHOOK_SECRET ?? "",
  /** Salla Partners app (read-only store sales, ADR-073). The secret is SERVER ONLY. */
  sallaClientId: () => required("SALLA_CLIENT_ID"),
  sallaClientSecret: () => required("SALLA_CLIENT_SECRET"),
  sallaConfigured: () => Boolean(process.env.SALLA_CLIENT_ID && process.env.SALLA_CLIENT_SECRET),
  /** Must match the app's Callback URL in the Salla Partners dashboard exactly. */
  sallaRedirectUri: () => process.env.SALLA_REDIRECT_URI || "https://www.glioagency.org/integrations/salla/callback",
  /** Report emails (Resend). The key is SERVER ONLY. */
  resendApiKey: () => process.env.RESEND_API_KEY ?? "",
  emailConfigured: () => Boolean(process.env.RESEND_API_KEY),
  reportsFrom: () => process.env.REPORTS_FROM || "GLIO Reports <reports@glioagency.org>",
  reportsReplyTo: () => process.env.REPORTS_REPLY_TO || "info@glioagency.org",
  appUrl: () => (process.env.APP_URL || "https://www.glioagency.org").replace(/\/$/, ""),
  /** WhatsApp alerts (ADR-071), Meta's WhatsApp Business Cloud API. The token is SERVER ONLY (Vercel, Sensitive). */
  whatsappAccessToken: () => process.env.WHATSAPP_ACCESS_TOKEN ?? "",
  whatsappPhoneNumberId: () => process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
  whatsappConfigured: () => Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
  whatsappTemplate: () => process.env.WHATSAPP_TEMPLATE || "glio_alerts",
  whatsappLanguage: () => process.env.WHATSAPP_TEMPLATE_LANGUAGE || "ar",
  whatsappGraphVersion: () => process.env.WHATSAPP_GRAPH_VERSION || undefined,
  /** Vercel sends it as "Authorization: Bearer <CRON_SECRET>" to cron routes. SERVER ONLY. */
  cronSecret: () => process.env.CRON_SECRET ?? "",
};
