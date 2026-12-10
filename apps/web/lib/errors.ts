/**
 * Turn a server-side failure into a short, safe code for logs and the UI.
 * Postgres errors carry a SQLSTATE code (e.g. 28P01 = wrong password);
 * network/TLS errors carry a Node code (e.g. ENOTFOUND). Neither includes
 * credentials. The raw message is logged (it never contains the password),
 * the UI shows only the code and a hint.
 */
export function describeError(err: unknown): { code: string; message: string } {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" && /^[A-Z0-9_]{2,40}$/i.test(e.code) ? e.code : "UNKNOWN";
  const message = typeof e?.message === "string" ? e.message.replace(/postgres(ql)?:\/\/\S+/gi, "[connection string]").slice(0, 300) : String(err);
  return { code, message };
}

/** Plain-language hints for the codes we expect while setting up. */
export const ERROR_HINTS: Record<string, { ar: string; en: string }> = {
  "28P01": { ar: "كلمة مرور قاعدة البيانات في DATABASE_URL غير صحيحة.", en: "The database password in DATABASE_URL is wrong." },
  "28000": { ar: "اسم المستخدم في DATABASE_URL غير صحيح.", en: "The database user in DATABASE_URL is wrong." },
  ENOTFOUND: { ar: "عنوان قاعدة البيانات في DATABASE_URL غير صحيح.", en: "The database host in DATABASE_URL is wrong." },
  ECONNREFUSED: { ar: "تعذّر الاتصال بقاعدة البيانات (المنفذ أو العنوان).", en: "Could not connect to the database (host or port)." },
  ETIMEDOUT: { ar: "انتهت مهلة الاتصال بقاعدة البيانات.", en: "The database connection timed out." },
  SELF_SIGNED_CERT_IN_CHAIN: { ar: "مشكلة في شهادة الاتصال الآمن بقاعدة البيانات.", en: "TLS certificate problem connecting to the database." },
  ERR_INVALID_URL: { ar: "صيغة DATABASE_URL غير صحيحة.", en: "DATABASE_URL is not a valid connection string." },
  "42P01": { ar: "جدول ناقص: هل طُبّقت جميع ملفات الترحيل؟", en: "A table is missing: have all migrations been applied?" },
  "42501": { ar: "صلاحيات قاعدة البيانات غير كافية.", en: "Insufficient database privileges." },
  "3F000": { ar: "خزنة Supabase (Vault) غير مفعّلة في المشروع.", en: "Supabase Vault is not enabled in the project." },
  "42883": { ar: "خزنة Supabase (Vault) غير مفعّلة في المشروع.", en: "Supabase Vault is not enabled in the project." },
  GOOGLE_ADS_CANCELLED: { ar: "لم تتم الموافقة على الربط في جوجل.", en: "The connection wasn't approved on Google." },
  GOOGLE_ADS_SCOPE_MISSING: { ar: "لم يُمنح إذن إعلانات جوجل في شاشة الموافقة. أعد الربط واترك خيار إعلانات جوجل محددًا.", en: "The Google Ads permission wasn't granted on the consent screen. Connect again and leave Google Ads ticked." },
  GOOGLE_ADS_NOT_CONFIGURED: { ar: "مفاتيح تطبيق جوجل (GOOGLE_ADS_CLIENT_ID و GOOGLE_ADS_CLIENT_SECRET) غير مضافة في Vercel.", en: "The Google app keys (GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET) aren't set in Vercel." },
  GOOGLE_ADS_NO_ACCOUNTS: { ar: "حساب جوجل الذي سجّلت به لا يصل إلى أي حساب إعلانات جوجل مُفعّل.", en: "The Google login used can't reach any enabled Google Ads account." },
  GOOGLE_ADS_NO_REFRESH_TOKEN: { ar: "لم يمنح جوجل وصولًا دائمًا. أعد الربط ووافق على جميع الأذونات.", en: "Google didn't grant lasting access. Connect again and approve all permissions." },
  GOOGLE_ADS_TOKEN_FAILED: { ar: "فشل تبادل الرمز مع جوجل: تحقق من المفاتيح ورابط إعادة التوجيه في Google Cloud.", en: "Google's token exchange failed: check the app keys and the redirect URI in Google Cloud." },
  GOOGLE_ADS_UNAUTHORIZED: { ar: "رفضت جوجل الدخول: أعد ربط الحساب (ربما أُزيل وصول GLIO).", en: "Google refused the sign-in: reconnect the account (GLIO's access may have been removed)." },
  GOOGLE_ADS_TEST_ACCESS_ONLY: { ar: "مشروع GLIO في Google Cloud لديه وصول تجريبي فقط. انتظر اعتماد مستوى Explorer في صفحة Google Ads API.", en: "GLIO's Google Cloud project only has Test access. Wait for Explorer access on the Google Ads API page." },
  GOOGLE_ADS_FORBIDDEN: { ar: "حساب جوجل المستخدم ليس له صلاحية على حساب الإعلانات هذا.", en: "The Google login used has no access to this Google Ads account." },
  GOOGLE_ADS_ACCOUNT_NOT_ENABLED: { ar: "حساب إعلانات جوجل هذا غير مُفعّل (ملغى أو معلّق).", en: "This Google Ads account isn't enabled (cancelled or suspended)." },
  GOOGLE_ADS_RATE_LIMITED: { ar: "بلغنا حد عمليات إعلانات جوجل اليومي مؤقتًا؛ أعد المحاولة لاحقًا.", en: "Google Ads' daily operation limit was reached; try again later." },
  META_CANCELLED: { ar: "لم تتم الموافقة على الربط في ميتا.", en: "The connection wasn't approved on Meta." },
  META_NOT_CONFIGURED: { ar: "مفاتيح تطبيق ميتا (META_APP_ID و META_APP_SECRET و META_CONFIG_ID) غير مضافة في Vercel.", en: "The Meta app keys (META_APP_ID, META_APP_SECRET, META_CONFIG_ID) aren't set in Vercel." },
  META_NO_ACCOUNTS: { ar: "لم يُسنِد النشاط التجاري أي حساب إعلاني لـ GLIO أثناء الربط. أعد الربط واختر الحسابات الإعلانية.", en: "The business didn't assign any ad account to GLIO during sign-in. Connect again and select the ad accounts." },
  META_TOKEN_FAILED: { ar: "فشل تبادل الرمز مع ميتا: تحقق من المفاتيح ورابط إعادة التوجيه في إعدادات Facebook Login for Business.", en: "Meta's token exchange failed: check the app keys and the redirect URI in Facebook Login for Business settings." },
  META_UNAUTHORIZED: { ar: "رفضت ميتا الدخول: أعد ربط الحساب (ربما أُزيل التطبيق من التطبيقات المتصلة).", en: "Meta refused the sign-in: reconnect the account (the app may have been removed from Connected apps)." },
  META_FORBIDDEN: { ar: "لا يملك GLIO صلاحية على هذا الحساب الإعلاني في ميتا (قبل اعتماد ميتا للتطبيق: يلزم أن يكون لمن يربط دور في تطبيق GLIO، وأن يرى هذا الحساب الإعلاني في مدير الإعلانات).", en: "GLIO has no permission on this Meta ad account (before Meta's App Review: the person connecting needs a role on the GLIO app and must be able to open this ad account in Ads Manager)." },
  META_RATE_LIMITED: { ar: "تجاوزنا حد طلبات ميتا مؤقتًا، أعد المحاولة بعد دقائق.", en: "Meta's rate limit was reached; try again in a few minutes." },
  META_TIMEOUT: { ar: "انتهت مهلة تقرير ميتا؛ اختر فترة أقصر.", en: "Meta's report timed out; choose a shorter period." },
  SNAPCHAT_CANCELLED: { ar: "لم تتم الموافقة على الربط في سناب شات.", en: "The connection wasn't approved on Snapchat." },
  SNAPCHAT_NOT_CONFIGURED: { ar: "مفاتيح تطبيق سناب (SNAPCHAT_CLIENT_ID و SNAPCHAT_CLIENT_SECRET) غير مضافة في Vercel.", en: "The Snapchat app keys (SNAPCHAT_CLIENT_ID, SNAPCHAT_CLIENT_SECRET) aren't set in Vercel." },
  SNAPCHAT_NO_ACCOUNTS: { ar: "حساب سناب الذي سجّلت به لا يرى أي حساب إعلاني.", en: "The Snapchat login used can't see any ad account." },
  SNAPCHAT_TOKEN_FAILED: { ar: "فشل تبادل الرمز مع سناب: تحقق من المفاتيح ورابط إعادة التوجيه في Snap Business Manager.", en: "Snapchat's token exchange failed: check the app keys and redirect URI in Snap Business Manager." },
  SNAPCHAT_UNAUTHORIZED: { ar: "رفض سناب شات الدخول: أعد ربط الحساب (ربما حُذف التطبيق أو تغيّرت الصلاحيات).", en: "Snapchat refused the sign-in: reconnect the account (the app may have been removed or permissions changed)." },
  SNAPCHAT_FORBIDDEN: { ar: "ليس لحساب سناب المستخدم صلاحية على هذا الحساب الإعلاني.", en: "The Snapchat login used has no permission on this ad account." },
  SNAPCHAT_RATE_LIMITED: { ar: "تجاوزنا حد طلبات سناب مؤقتًا، أعد المحاولة بعد دقيقة.", en: "Snapchat's rate limit was reached; try again in a minute." },
  SNAPCHAT_TOO_LARGE: { ar: "رد سناب كبير جدًا؛ اختر فترة أقصر.", en: "Snapchat's response was too large; choose a shorter period." },
  ZID_CANCELLED: { ar: "لم تتم الموافقة على الربط في زد.", en: "The connection wasn't approved on Zid." },
  ZID_NOT_CONFIGURED: { ar: "مفاتيح تطبيق زد (ZID_CLIENT_ID و ZID_CLIENT_SECRET) غير مضافة في Vercel.", en: "The Zid app keys (ZID_CLIENT_ID, ZID_CLIENT_SECRET) aren't set in Vercel." },
  ZID_UNAUTHORIZED: { ar: "رفض زد تسجيل دخول المتجر: أعد ربط المتجر (ربما أُلغي تثبيت التطبيق).", en: "Zid refused the store's sign-in: reconnect the store (the app may have been uninstalled)." },
  ZID_FORBIDDEN: { ar: "صلاحية ناقصة أو بانتظار موافقة التاجر في زد (عطّل التطبيق ثم فعّله).", en: "A permission is missing or waiting for the merchant's approval in Zid (deactivate and reactivate the app)." },
  ZID_SCOPE_MISSING: { ar: "تطبيق GLIO في زد ينقصه إذن: يلزم «الطلبات: قراءة» و«بيانات المتجر الأساسية: قراءة» (Store Core Details). عدّل الأذونات في لوحة الشركاء ثم عطّل التطبيق وفعّله في متجرك.", en: "The GLIO app in Zid lacks a permission: it needs Orders: Read and Store Core Details: Read. Fix the scopes in the Partner Dashboard, then deactivate and reactivate the app in the store." },
  ZID_TOKEN_FAILED: { ar: "فشل تبادل الرمز مع زد: تحقق من المفاتيح ورابط الاستدعاء في لوحة الشركاء.", en: "Zid's token exchange failed: check the app keys and Callback URL in the Partner Dashboard." },
  ZID_RATE_LIMITED: { ar: "تجاوزنا حد طلبات زد مؤقتًا، أعد المحاولة بعد دقيقة.", en: "Zid's rate limit was reached; try again in a minute." },
  ZID_MIXED_CURRENCY: { ar: "في المتجر طلبات بأكثر من عملة؛ لا يحوّل GLIO العملات.", en: "The store has orders in more than one currency; GLIO never converts currencies." },
  SALLA_CANCELLED: { ar: "لم تتم الموافقة على الربط في سلة.", en: "The connection wasn't approved on Salla." },
  SALLA_NOT_CONFIGURED: { ar: "مفاتيح تطبيق سلة (SALLA_CLIENT_ID و SALLA_CLIENT_SECRET) غير مضافة في Vercel.", en: "The Salla app keys (SALLA_CLIENT_ID, SALLA_CLIENT_SECRET) aren't set in Vercel." },
  SALLA_UNAUTHORIZED: { ar: "رفضت سلة تسجيل دخول المتجر: أعد ربط المتجر (ربما أُلغي تثبيت التطبيق أو انتهت صلاحية الرمز).", en: "Salla refused the store's sign-in: reconnect the store (the app may have been uninstalled or the token expired)." },
  SALLA_FORBIDDEN: { ar: "رفضت سلة الوصول (غير مسموح أو حُظر مؤقتًا لكثرة الأخطاء).", en: "Salla refused access (not allowed, or blocked for a while after many errors)." },
  SALLA_SCOPE_MISSING: { ar: "تطبيق GLIO في سلة ينقصه إذن قراءة: أضف «الطلبات: قراءة» وإذن قراءة بيانات المتجر في لوحة شركاء سلة، ثم أعد ربط المتجر (اسم الإذن الناقص في سجل Vercel).", en: "The GLIO app in Salla lacks a read permission: add Orders read and the store-details read permission in the Salla Partners dashboard, then reconnect the store (the missing scope is named in the Vercel log)." },
  SALLA_TOKEN_FAILED: { ar: "فشل تبادل الرمز أو تجديده مع سلة: تحقق من المفاتيح ورابط الاستدعاء في لوحة الشركاء، ثم أعد ربط المتجر.", en: "Salla's token exchange or refresh failed: check the app keys and Callback URL in the Partners dashboard, then reconnect the store." },
  SALLA_TOKEN_UNAVAILABLE: { ar: "خدمة تسجيل الدخول في سلة مشغولة أو متوقفة مؤقتًا؛ سيعيد GLIO المحاولة في التشغيل اليومي التالي، ولا حاجة لإعادة الربط.", en: "Salla's sign-in service was busy or down; GLIO tries again on the next daily run, no reconnecting needed." },
  SALLA_NETWORK: { ar: "تعذّر الوصول إلى سلة (انقطاع أو انتهاء المهلة)؛ أعد المحاولة لاحقًا.", en: "Couldn't reach Salla (network problem or time limit); try again later." },
  SALLA_RATE_LIMITED: { ar: "تجاوزنا حد طلبات سلة مؤقتًا، أعد المحاولة بعد دقيقة.", en: "Salla's rate limit was reached; try again in a minute." },
  SALLA_MIXED_CURRENCY: { ar: "في المتجر طلب بعملة غير عملة المتجر؛ لا يحوّل GLIO العملات.", en: "The store has an order in another currency than the store's; GLIO never converts currencies." },
  SALLA_UNKNOWN_STATUS: { ar: "في سلة طلب بحالة لا يعرفها GLIO؛ لم تُحتسب الأرقام بدل التخمين. أبلغ فريق GLIO.", en: "A Salla order has a status GLIO doesn't know; figures weren't computed rather than guessed. Tell the GLIO team." },
  SALLA_BAD_DATE: { ar: "في سلة طلب بتاريخ أو منطقة زمنية غير مقروءة؛ لم تُحتسب الأرقام.", en: "A Salla order has an unreadable date or time zone; figures weren't computed." },
  SALLA_BAD_RESPONSE: { ar: "ردّت سلة بشكل غير متوقع؛ لم تُحتسب الأرقام بدل التخمين.", en: "Salla answered in an unexpected format; figures weren't computed rather than guessed." },
  STORE_UNAUTHORIZED: { ar: "رفضت منصة المتجر تسجيل الدخول: أعد ربط المتجر.", en: "The store platform refused the store's sign-in: reconnect the store." },
  STORE_CONNECTED_ELSEWHERE: { ar: "هذا المتجر مربوط بعميل آخر في مساحة العمل.", en: "This store is already connected to another client in this workspace." },
  STORE_ALREADY_CONNECTED: { ar: "لهذا العميل متجر آخر مربوط؛ افصله أولًا.", en: "This client already has a different store connected; disconnect it first." },
  STORE_NOT_FOUND: { ar: "لا يوجد متجر مربوط بهذا العميل.", en: "No store is connected to this client." },
  TIKTOK_CANCELLED: { ar: "لم تتم الموافقة على الربط في تيك توك.", en: "The connection wasn't approved on TikTok." },
  TIKTOK_NOT_CONFIGURED: { ar: "بيانات تطبيق تيك توك (TIKTOK_APP_ID و TIKTOK_APP_SECRET) غير مضبوطة في Vercel.", en: "The TikTok app credentials (TIKTOK_APP_ID, TIKTOK_APP_SECRET) are not set in Vercel." },
  RESEND_NOT_CONFIGURED: { ar: "مفتاح Resend (RESEND_API_KEY) غير مضبوط في Vercel.", en: "The Resend key (RESEND_API_KEY) is not set in Vercel." },
  RESEND_401: { ar: "مفتاح Resend غير صحيح.", en: "The Resend API key is invalid." },
  RESEND_403: { ar: "مفتاح Resend لا يملك صلاحية الإرسال من هذا النطاق.", en: "The Resend key may not send from this domain." },
  RESEND_422: { ar: "رفض Resend الرسالة: تحقق من توثيق النطاق في Resend ومن عناوين المستلمين.", en: "Resend rejected the email: check the domain is verified in Resend and the recipients are valid." },
  REPORT_PERIOD_NOT_OVER: { ar: "التقرير يغطي الأيام المكتملة فقط: اجعل تاريخ النهاية أمس أو قبله.", en: "Reports cover finished days only: set the end date to yesterday or earlier." },
  NO_RECIPIENTS: { ar: "أضف مستلمًا واحدًا على الأقل واحفظ أولًا.", en: "Add at least one recipient and save first." },
  GUARDRAIL_MAX_INCREASE: { ar: "الزيادة أكبر من الحد المسموح في التغيير الواحد (حدود الأمان).", en: "The increase is above the per-change limit (safety limits)." },
  GUARDRAIL_MAX_DAILY_BUDGET: { ar: "الميزانية أعلى من الحد الأقصى اليومي لهذا العميل (حدود الأمان).", en: "The budget is above this client's maximum daily budget (safety limits)." },
  BUDGET_CHANGED: {
    ar: "تغيّرت الميزانية في المنصة بعد أن أعدّ GLIO هذا الاقتراح، فلم يُنفَّذ حتى لا يُلغي ذلك التغيير. سيقترح GLIO من جديد بناءً على الميزانية الحالية.",
    en: "The budget was changed in the platform after GLIO made this suggestion, so it wasn't applied (it would undo that change). GLIO will suggest again from the current budget.",
  },
  BUDGET_LOCK_TIME: { ar: "لا يقبل تيك توك تغيير الميزانية بين 23:55 و00:00؛ حاول بعد منتصف الليل.", en: "TikTok doesn't accept budget changes between 23:55 and 00:00; try after midnight." },
  ADGROUP_NOT_FOUND: { ar: "لم يُعثر على المجموعة الإعلانية في الحملة.", en: "The ad group wasn't found in the campaign." },
  BUDGET_NOT_DAILY: { ar: "هذه الحملة لا تستخدم ميزانية يومية.", en: "This campaign doesn't use a daily budget." },
  ACCOUNT_NOT_ACTIVE: { ar: "الحساب الإعلاني غير نشط.", en: "The ad account isn't active." },
  UNDO_NOT_LATEST: { ar: "يوجد تغيير أحدث على هذه الحملة؛ تراجع عنه أولًا.", en: "A newer change to this campaign is in effect; undo that one first." },
  UNDO_IN_PROGRESS: { ar: "يوجد تراجع قيد التنفيذ لهذا التغيير.", en: "An undo for this change already exists." },
  "55000": { ar: "تم البتّ في هذا الطلب مسبقًا.", en: "This request was already decided." },
  tiktok_40001: { ar: "انتهى أو أُلغي تفويض تيك توك لهذا الحساب. اضغط «ربط تيك توك» مرة أخرى.", en: "TikTok's authorisation for this account expired or was revoked. Press \"Connect TikTok\" again." },
  tiktok_40102: { ar: "انتهى أو أُلغي تفويض تيك توك لهذا الحساب. اضغط «ربط تيك توك» مرة أخرى.", en: "TikTok's authorisation for this account expired or was revoked. Press \"Connect TikTok\" again." },
  tiktok_40104: { ar: "انتهى أو أُلغي تفويض تيك توك لهذا الحساب. اضغط «ربط تيك توك» مرة أخرى.", en: "TikTok's authorisation for this account expired or was revoked. Press \"Connect TikTok\" again." },
  tiktok_40105: { ar: "انتهى أو أُلغي تفويض تيك توك لهذا الحساب. اضغط «ربط تيك توك» مرة أخرى.", en: "TikTok's authorisation for this account expired or was revoked. Press \"Connect TikTok\" again." },
  tiktok_40106: { ar: "انتهى أو أُلغي تفويض تيك توك لهذا الحساب. اضغط «ربط تيك توك» مرة أخرى.", en: "TikTok's authorisation for this account expired or was revoked. Press \"Connect TikTok\" again." },
  tiktok_40016: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_40100: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_40133: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_50000: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_50002: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_51305: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_60001: { ar: "تيك توك مشغول أو يحدّ عدد الطلبات مؤقتًا. حاول بعد بضع دقائق.", en: "TikTok is busy or temporarily limiting requests. Try again in a few minutes." },
  tiktok_40119: { ar: "حسب تيك توك، حساب المطوّر وحساب المعلن ليسا للشركة نفسها.", en: "TikTok says the developer and the advertiser are not the same company." },
  TIKTOK_NO_ACCOUNTS: { ar: "لم يُختر أي حساب إعلاني في تيك توك، أو لا يوجد حساب مربوط.", en: "No TikTok ad account was authorised, or none is connected." },
};

/** The hint for an error code, also when it is wrapped (SYNC_tiktok_40105, REFRESH_tiktok_40100). */
export function hintFor(code: string | undefined | null, lang: "ar" | "en"): string | null {
  if (!code) return null;
  const bare = code.replace(/^(SYNC_|REFRESH_)/, "");
  return (ERROR_HINTS[code] ?? ERROR_HINTS[bare])?.[lang] ?? null;
}
