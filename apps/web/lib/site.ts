/**
 * The public company website (glioagency.org): home, privacy policy, terms, support.
 * Company facts live in COMPANY; a field left null is not shown anywhere.
 * The public brand is "GLIO"; the legal entity that owns it is named next to it
 * (footer, about, privacy and terms), so platforms (e.g. TikTok's developer review)
 * and readers can match the brand, domain and Commercial Registration.
 * Contact is email only (owner's choice): phone stays null.
 * Text is Arabic-first with an English version; both must have the same shape (tested).
 */

export const COMPANY = {
  legalNameEn: "Sutoor AlMustaqbaliyya Agency for Commercial Services",
  // TODO(owner): confirm the exact Arabic legal name as written on the Commercial Registration.
  legalNameAr: "وكالة سطور المستقبلية",
  tradeNameEn: "GLIO",
  tradeNameAr: "غليو",
  productEn: "Glio",
  productAr: "غليو",
  domain: "glioagency.org",
  email: "info@glioagency.org",
  country: { en: "Kingdom of Saudi Arabia", ar: "المملكة العربية السعودية" },
  // TODO(owner): fill in when the owner decides what to publish.
  city: null as { en: string; ar: string } | null,
  phone: null as string | null,
  crNumber: "7042386917" as string | null,
} as const;

export const POLICY_UPDATED = "2026-12-31";

type Section = { heading: string; paragraphs: string[]; bullets?: string[] };

export const site = {
  ar: {
    navHome: "الرئيسية",
    navServices: "الخدمات",
    navPlatform: "المنصة",
    navDemo: "اطلب عرضًا",
    navPrivacy: "سياسة الخصوصية",
    navTerms: "الشروط والأحكام",
    navSupport: "الدعم",
    switchLang: "English",
    signIn: "تسجيل الدخول",
    eyebrow: "عمليات إعلانية · المملكة العربية السعودية",
    heroTitle1: "لا تحتاج إلى تسويق.",
    heroTitle2a: "تحتاج إلى ",
    heroTitle2b: "نتائج.",
    heroText:
      "غليو يجمع فريقًا من مشغّلي الإعلانات مع منصة غليو: وكلاء ذكاء اصطناعي يتابعون حملاتك يوميًا، وأرقام مطابقة للمنصات الإعلانية، وتقارير عربية واضحة. أنت توافق، ونحن ننفّذ.",
    heroCta: "اطلب عرضًا توضيحيًا",
    heroSecondary: "استعرض الخدمات",
    platformsTitle: "نعمل على",
    servicesKicker: "01 / الخدمات",
    servicesTitle: "ثلاث خدمات، فريق واحد.",
    servicesIntro: "نعمل كفريق تسويقك المتكامل: نجهّز بياناتك، وندير إعلاناتك، ونحرص على أن يجدك العملاء في البحث. كمشروع إعداد لمرة واحدة، أو اشتراك شهري، أو الاثنين معًا.",
    services: [
      {
        heading: "إدارة الإعلانات المدفوعة",
        paragraphs: ["إدارة يومية للحملات على ميتا وجوجل وتيك توك وسناب شات: الاستراتيجية، والمزايدة، وإعادة الاستهداف، وتقسيم الجماهير. يتابعها مشغّل يقرأ أرقام مبيعاتك، ويساعده وكلاء غليو، ولا يُنفَّذ أي تغيير على الميزانية دون موافقتك."],
        bullets: ["Meta", "Google", "TikTok", "Snapchat"],
      },
      {
        heading: "إعداد التتبع والبيانات",
        paragraphs: ["نجهّز منظومة التحليلات والبكسلات قبل تشغيل أول إعلان: GA4 وGoogle Tag Manager وبكسلات ميتا وتيك توك وسناب، والتتبع من جهة الخادم، ومعايير UTM، وربط Search Console وMerchant Center."],
        bullets: ["GA4", "GTM", "Pixels", "Server-side"],
      },
      {
        heading: "تحسين الظهور في البحث",
        paragraphs: ["استراتيجية كلمات مفتاحية مطبّقة على صفحاتك ومنتجاتك، وبيانات منظّمة، وإعداد Search Console وMerchant Center، والظهور المحلي عبر خرائط جوجل وملف النشاط التجاري."],
        bullets: ["Keywords", "Schema", "Local SEO", "Maps"],
      },
    ] as Section[],
    platformKicker: "02 / المنصة",
    platformTitle: "منصة غليو",
    platformIntro: "المنصة التي يعمل عليها فريقنا، ومتاحة لعملائنا: نبدأ بتيك توك، وتليها سناب شات وميتا وجوجل.",
    featuresTitle: "ماذا تقدّم غليو",
    features: [
      {
        heading: "ربط حسابات الإعلانات",
        paragraphs: ["يربط صاحب الحساب الإعلاني حسابه بموافقته عبر تسجيل الدخول الرسمي للمنصة. نبدأ بتيك توك، وتليها سناب شات وميتا وجوجل."],
      },
      {
        heading: "أرقام موثوقة قابلة للتتبع",
        paragraphs: ["كل رقم في التقرير مرتبط بالاستجابة الأصلية من المنصة، ونطابق المجاميع مع المنصة وننبّه إذا تجاوز الفرق 0.5%."],
      },
      {
        heading: "تقارير عربية لكل عميل",
        paragraphs: ["ملخصات مكتوبة بالعربية والإنجليزية. الذكاء الاصطناعي يكتب التعليق فقط، ولا يضيف أي رقم غير موجود في البيانات."],
      },
      {
        heading: "موافقات وسجل تدقيق",
        paragraphs: ["لا يُنفَّذ أي تغيير على الحملات دون موافقة صريحة، وكل إجراء يُسجَّل في سجل لا يمكن تعديله."],
      },
    ] as Section[],
    howTitle: "كيف تعمل",
    howSteps: [
      "اطلب عرضًا توضيحيًا، ونراجع معك حساباتك الإعلانية وإعداد التتبع.",
      "تربط حساباتك الإعلانية بموافقتك عبر صفحة المنصة الرسمية.",
      "يتابع فريقنا ووكلاء غليو حملاتك يوميًا ويقترحون التحسينات.",
      "توافق على أي تغيير قبل تنفيذه، وتستلم تقارير عربية واضحة.",
    ],
    trustTitle: "مبادئنا",
    trust: [
      "لا نحتفظ بأموال الإعلانات: تدفع للمنصة الإعلانية مباشرة من بطاقتك.",
      "رموز الوصول إلى المنصات تبقى على الخادم ولا تظهر في المتصفح.",
      "لا نبيع البيانات ولا نستخدمها لأي غرض غير تقديم الخدمة لك.",
      "لا ننشئ صورًا أو مقاطع فيديو.",
    ],
    aboutTitle: "من نحن",
    aboutText:
      "غليو علامة تجارية تابعة لـ{legalName} (سجل تجاري {cr})، وكالة تسويق رقمي سعودية. نبني منصة غليو لتسهيل تشغيل الإعلانات ومتابعتها وإعداد تقاريرها للشركات والوكالات السعودية.",
    contactTitle: "تواصل معنا",
    contactEmail: "البريد الإلكتروني",
    contactPhone: "الهاتف",
    contactCity: "المدينة",
    contactCr: "رقم السجل التجاري",
    footerRights: "جميع الحقوق محفوظة",
    footerBrandOf: "علامة تجارية تابعة لـ{legalName}",
    updated: "آخر تحديث",
    demoKicker: "03 / عرض توضيحي",
    demoTitle: "اطلب عرضًا توضيحيًا",
    demoText: "راسلنا باسم شركتك وموقعك والمنصات الإعلانية التي تستخدمها وميزانيتك الشهرية التقريبية، وسنرتّب معك عرضًا لحساباتك.",
    demoCta: "راسلنا لطلب عرض",
    demoSubject: "طلب عرض توضيحي - غليو",
    demoBody: "الشركة:\nالموقع الإلكتروني:\nالمنصات الإعلانية:\nالميزانية الشهرية التقريبية:\n",
    privacyTitle: "سياسة الخصوصية",
    privacyIntro:
      "توضح هذه السياسة كيف تجمع {tradeName} ({legalName}، سجل تجاري {cr}) البيانات وتستخدمها وتحميها عند استخدام موقع {domain} ومنصة غليو، وفق نظام حماية البيانات الشخصية في المملكة العربية السعودية.",
    privacy: [
      {
        heading: "البيانات التي نجمعها",
        paragraphs: ["نجمع فقط ما نحتاجه لتقديم الخدمة:"],
        bullets: [
          "بيانات الحساب: البريد الإلكتروني وكلمة المرور (مشفّرة لدى مزوّد المصادقة). وإن فعّلت التحقق بخطوتين: اسم الجهاز الذي تختاره والمفتاح السري لتطبيق المصادقة، ويحفظهما مزوّد المصادقة ولا يظهر المفتاح لأحد بعد الإعداد.",
          "بيانات مساحة العمل: أسماء العملاء وأسماء أعضاء الفريق وصلاحياتهم.",
          "بيانات المنصات الإعلانية التي تربطها بموافقتك: معرّف الحساب الإعلاني واسمه وعملته، وأرقام أداء الحملات (الإنفاق، الظهور، النقرات، التحويلات) وأسماء الحملات.",
          "للمتاجر التي تثبّت غليو من سوق تطبيقات زد: رقم المتجر واسم الباقة ونوعها وحالة الاشتراك وتاريخ انتهائه.",
          "سجل تدقيق بالإجراءات المهمة داخل المنصة (مثل إنشاء تقرير أو عرض لوحة عميل).",
          "ما ترسله إلينا بالبريد الإلكتروني، مثل طلب عرض توضيحي (الاسم، الشركة، الموقع، بيانات التواصل).",
        ],
      },
      {
        heading: "بيانات تيك توك والمنصات الإعلانية",
        paragraphs: [
          "عند ربط حساب إعلاني (مثل تيك توك للأعمال)، تمنحنا المنصة رمز وصول بموافقتك. نستخدم هذا الرمز فقط لقراءة بيانات الحسابات الإعلانية التي اخترتها، ولتنفيذ التغييرات التي توافق عليها صراحة داخل غليو.",
          "نحفظ الاستجابات الأصلية من المنصة كما هي لإثبات مصدر كل رقم في التقارير. لا نبيع هذه البيانات ولا نشاركها مع معلنين آخرين، ولا نستخدمها لتدريب نماذج الذكاء الاصطناعي.",
          "يمكنك إلغاء الربط في أي وقت من داخل غليو أو من إعدادات المنصة الإعلانية، وعندها نتوقف عن جلب البيانات.",
        ],
      },
      {
        heading: "بيانات إعلانات جوجل",
        paragraphs: [
          "عند ربط حساب إعلانات جوجل بموافقة صاحبه، تمنح جوجل غليو صلاحية Google Ads. نستخدمها فقط لقراءة أرقام الحملات (التكلفة ومرات الظهور والنقرات والإحالات الناجحة وقيمتها) للحسابات التي يختارها صاحب الحساب، ولا ننشئ أو نعدّل أو نحذف أي حملة أو إعلان أو ميزانية.",
          "استخدام غليو للمعلومات المستلمة من واجهات Google API ونقلها إلى أي تطبيق آخر يلتزم بسياسة بيانات المستخدم لخدمات Google API، بما في ذلك متطلبات الاستخدام المحدود. لا نبيع هذه البيانات، ولا نستخدمها للإعلانات، ولا لتدريب نماذج الذكاء الاصطناعي؛ وملخصات التقارير لا تستخدم إلا الأرقام الإجمالية للفترة كما هو موضح في قسم «الذكاء الاصطناعي».",
          "يمكنك فصل الحساب في أي وقت من داخل غليو فتُحذف مفاتيح الوصول، ولإلغاء الإذن نهائيًا: myaccount.google.com ← الأمان ← الاتصالات بتطبيقات وخدمات الجهات الخارجية ← GLIO ← إزالة. ولطلب حذف البيانات المزامنة راسلنا على {email}.",
        ],
      },
      {
        heading: "بيانات إعلانات ميتا (فيسبوك وإنستغرام)",
        paragraphs: [
          "عند ربط نشاط تجاري في ميتا بموافقة مسؤوله، يمنح ميتا غليو صلاحية ads_read على الحسابات الإعلانية التي يختارها النشاط فقط. نقرأ بها أرقام الحملات (الإنفاق ومرات الظهور والنقرات والمشتريات وقيمتها)، ولا نغيّر أي شيء في ميتا.",
          "لا نقرأ بيانات الأشخاص الذين شاهدوا الإعلانات، ولا نبيع بيانات ميتا أو نشاركها، ولا نستخدمها إلا لعرض التقارير لصاحب الحساب ومن يدعوه.",
          "يمكنك فصل الحساب في أي وقت من داخل غليو فتُحذف مفاتيح الوصول، ولإلغاء الإذن نهائيًا: إعدادات النشاط التجاري في ميتا ← عمليات الدمج ← التطبيقات المتصلة ← أزل GLIO. ولطلب حذف البيانات المزامنة راسلنا على {email}.",
        ],
      },
      {
        heading: "بيانات المتجر الإلكتروني (زد وسلة)",
        paragraphs: [
          "عند ربط متجر في زد أو سلة بموافقة صاحبه، نقرأ تفاصيل المتجر وقائمة الطلبات فقط (قراءة دون تعديل) لنعرض ما باعه المتجر فعلًا بجانب نتائج الإعلانات.",
          "نحذف بيانات العملاء (الأسماء والجوالات والبريد والعناوين) قبل الحفظ، ونحفظ لكل طلب رقمه ووقته وحالته وإجماليه وعملته ومصدره فقط (وفي سلة أيضًا سعر الصرف ومبالغ الاسترداد إن وُجدت)، ومنها مجاميع يومية.",
          "يمكنك فصل المتجر في أي وقت من داخل غليو فتُحذف مبيعاته ومفاتيح الوصول، ولإلغاء الإذن نهائيًا ألغِ تثبيت التطبيق من لوحة تحكم المتجر في زد أو سلة.",
        ],
      },
      {
        heading: "تثبيت غليو من سوق تطبيقات زد",
        paragraphs: [
          "عندما يثبّت التاجر تطبيق GLIO Marketing من سوق تطبيقات زد ويوافق على صلاحياته، ترسل زد إلى غليو إشعارات عن التطبيق في ذلك المتجر: رقم المتجر واسم الباقة ونوعها وحالة الاشتراك وتاريخ انتهائه، ولا نحفظ غيرها. تتضمن هذه الإشعارات أيضًا بريد التاجر ورقم جواله، ولا نحفظهما. الدفع والفواتير تتولاهما زد، ولا يطّلع غليو على بيانات البطاقة أو الدفع.",
          "إن لم يكن لدى التاجر حساب في غليو بعد، تبقى مفاتيح الوصول إلى المتجر بانتظاره مدة أقصاها 7 أيام حتى ينشئ حسابًا أو يسجّل الدخول، ويحتفظ المتصفح الذي ثبّت منه بمفتاح لمرة واحدة يربط التثبيت بحسابه. يُحذف التثبيت غير المكتمل ومفاتيحه بعد 7 أيام، أو فورًا عند إلغاء تثبيت التطبيق.",
          "بصلاحية الإشعارات (Webhooks) يطلب غليو من زد إشعاره عند إنشاء طلب أو تغيّر حالته أو حالة دفعه أو استرداده، لتتحدث أرقام المتجر خلال ثوانٍ. يتضمن إشعار زد الطلب كاملًا ومعه بيانات العميل، ولا يقرأ غليو منه إلا تاريخ الطلب، ثم يعيد قراءة طلبات ذلك اليوم كما هو موضح أعلاه (بعد حذف بيانات العملاء). لا يُحفظ الإشعار نفسه ولا يُسجَّل.",
          "إلغاء تثبيت التطبيق في زد ينهي وصول غليو إلى المتجر: تُحذف مفاتيح الوصول وتتوقف المزامنة وتحذف زد إشعارات الطلبات، وتتوقف مساحة العمل مؤقتًا عند انتهاء الباقة. ويبقى سجل مبيعات المتجر في مساحة العمل حتى يفصل مالكها المتجر أو يحذف العميل أو مساحة العمل.",
        ],
      },
      {
        heading: "كيف نستخدم البيانات",
        paragraphs: ["نستخدم البيانات لعرض الأداء وإعداد التقارير ومطابقتها مع المنصة، وإرسال التنبيهات والتقارير التي تطلبها، وحماية الحسابات ومنع إساءة الاستخدام، والوفاء بالالتزامات النظامية."],
      },
      {
        heading: "الذكاء الاصطناعي",
        paragraphs: [
          "لكتابة ملخص التقرير قد نرسل إلى مزوّد الذكاء الاصطناعي (Anthropic) الأرقام الإجمالية للفترة فقط، دون أسماء العملاء أو الحسابات أو البيانات الأصلية أو رموز الوصول. يتحقق النظام من أن كل رقم في الملخص مطابق للأرقام الأصلية.",
        ],
      },
      {
        heading: "مزوّدو الخدمة",
        paragraphs: ["نعتمد على مزوّدين موثوقين لتشغيل الخدمة، ويعالجون البيانات نيابة عنا فقط:"],
        bullets: [
          "Supabase: قاعدة البيانات والمصادقة (خوادم في فرانكفورت، الاتحاد الأوروبي، خلال المرحلة الحالية).",
          "Vercel: استضافة الموقع والمنصة.",
          "Cloudflare: خدمة أسماء النطاقات.",
          "Google Workspace: البريد الإلكتروني.",
          "Resend: إرسال رسائل GLIO (تأكيد الحساب واستعادة كلمة المرور، والتقارير، والإشعارات، والدعوات).",
          "Anthropic: كتابة ملخصات التقارير (أرقام إجمالية فقط).",
          "Meta (واتساب للأعمال): إرسال التنبيهات اليومية على واتساب لأعضاء الفريق الذين يفعّلونها بأنفسهم ويُدخلون أرقامهم. تذكر الرسالة عدد التنبيهات واسم مساحة العمل فقط، ويُحذف الرقم عند إيقافها أو حذف الحساب.",
        ],
      },
      {
        heading: "مدة الاحتفاظ والحذف",
        paragraphs: [
          "نحتفظ ببيانات العميل (الحسابات الإعلانية المربوطة، والبيانات المتزامنة، والتقارير، وإعدادات الرسائل) ما دام العميل موجودًا في المنصة. يستطيع مالك مساحة العمل حذف العميل أو مساحة العمل كاملة في أي وقت، فتُحذف فورًا كل البيانات ورموز الوصول إلى الحسابات الإعلانية (وتُلغى لدى المنصة). ويستطيع كل مستخدم حذف حسابه من صفحة «حسابك»، فيُحذف بريده وكلمة المرور وأجهزة التحقق بخطوتين وعضوياته.",
          "تُحذف الدعوات (وفيها البريد الإلكتروني للمدعو) بعد 90 يومًا من قبولها أو إلغائها أو انتهاء صلاحيتها، ويُحذف سجل إرسال التقارير (وفيه بريد المستلم) بعد 24 شهرًا. تبقى قائمة من ألغوا الاشتراك في الرسائل ما دام العميل موجودًا حتى نحترم اختيارهم.",
          "يُحتفظ بسجل التدقيق (من فعل ماذا ومتى) لأغراض الأمان والامتثال ولا يُعدَّل. قد تبقى البيانات المحذوفة في النسخ الاحتياطية لدى مزوّدينا لمدة محدودة حتى تُستبدل.",
        ],
      },
      {
        heading: "حقوقك",
        paragraphs: ["يحق لك طلب الاطلاع على بياناتك أو تصحيحها أو حذفها، أو سحب موافقتك على ربط أي حساب إعلاني. راسلنا على {email} وسنرد خلال المدة النظامية."],
      },
      {
        heading: "الأمان",
        paragraphs: ["تُعزل بيانات كل مساحة عمل على مستوى قاعدة البيانات، وتبقى رموز الوصول على الخادم فقط، وتُنقل البيانات عبر اتصال مشفّر."],
      },
      {
        heading: "التواصل",
        paragraphs: ["لأي سؤال عن الخصوصية: {email}."],
      },
    ] as Section[],
    supportTitle: "الدعم",
    supportIntro: "نساعدك في تثبيت جليو من متجر تطبيقات زد، وربط حساباتك الإعلانية، وفهم أرقامك. راسلنا على {email} وسنرد عليك بالبريد.",
    supportCta: "راسل فريق الدعم",
    supportEmailSubject: "طلب دعم: جليو",
    supportEmailBody: "اسم المتجر:\nرقم المتجر في زد:\nما الذي حدث:\n",
    supportIncludeTitle: "ليسهل علينا مساعدتك، اذكر في رسالتك:",
    supportInclude: ["اسم متجرك ورقمه في زد", "ما الذي حاولت فعله وما الذي ظهر لك", "صورة للشاشة إن أمكن"],
    supportFaqTitle: "أسئلة شائعة",
    supportFaq: [
      {
        heading: "كيف أثبّت جليو على متجري في زد؟",
        paragraphs: ["من متجر تطبيقات زد افتح «جليو» (GLIO Marketing) واشترك، ثم وافق على الصلاحيات. تنتقل بعدها إلى صفحة إعداد جليو: أنشئ حسابك أو سجّل الدخول، فتُنشأ مساحة عملك وتُربط مبيعات متجرك تلقائيًا."],
      },
      {
        heading: "كيف تعمل التجربة المجانية والفوترة؟",
        paragraphs: ["تبدأ بتجربة مجانية مدتها 14 يومًا، ثم يُحسب الاشتراك الشهري عبر زد بالسعر الظاهر في متجر التطبيقات. الدفع والفواتير تتم في زد، ولا يرى جليو بيانات بطاقتك."],
      },
      {
        heading: "لم تصلني رسالة تأكيد البريد",
        paragraphs: ["تحقّق من مجلد الرسائل غير المرغوب فيها. إذا كان لبريدك حساب في جليو من قبل فلن تصلك رسالة جديدة: سجّل الدخول بدلًا من إنشاء حساب. ويمكنك طلب الرسالة مرة أخرى من صفحة تسجيل الدخول («إعادة إرسال رسالة التأكيد»)."],
      },
      {
        heading: "تظهر لي رسالة «لا يوجد تثبيت مفتوح من زد»",
        paragraphs: ["أكمل الإعداد في المتصفح نفسه الذي فتحت منه التطبيق من زد. إذا انتقلت إلى متصفح أو جهاز آخر، افتح التطبيق مرة أخرى من «تطبيقاتي» في زد."],
      },
      {
        heading: "لماذا تختلف مبيعاتي في جليو عن لوحة زد؟",
        paragraphs: ["يحسب جليو الطلبات بحسب يوم إنشاء الطلب بتوقيت متجرك، بالإجمالي الذي يذكره زد (شامل الضريبة والشحن). الطلبات الملغاة لا تُحتسب، والاسترداد الكامل يُخصم في يوم الطلب. تُحدَّث المبيعات كل صباح، ويمكنك تحديثها فورًا بزر «مزامنة مبيعات المتجر»."],
      },
      {
        heading: "كيف أربط حساباتي الإعلانية؟",
        paragraphs: ["من صفحة متجرك في جليو اختر المنصة الإعلانية وسجّل الدخول إليها ووافق على الصلاحيات. يقرأ جليو أرقام الإعلانات، ولا يغيّر أي حملة أو ميزانية دون موافقتك."],
      },
      {
        heading: "تظهر رسالة «لم تتحقق Google من هذا التطبيق» عند ربط إعلانات جوجل",
        paragraphs: [
          "لم يُكمل جليو بعدُ إجراءات التحقق من التطبيقات لدى جوجل، لذلك تعرض جوجل هذه الشاشة التحذيرية. جليو يقرأ أرقام حملاتك فقط (التكلفة ومرات الظهور والنقرات والإحالات الناجحة وقيمتها)، ولا ينشئ أو يعدّل أو يحذف أي شيء في إعلانات جوجل.",
          "للمتابعة تأكد أن اسم التطبيق GLIO، ثم اضغط «الإعدادات المتقدمة» (Advanced) ثم رابط المتابعة إلى GLIO، ووافق على الصلاحية. ويمكنك إلغاء وصول جليو في أي وقت: افصل الحساب من داخل جليو، أو من myaccount.google.com ← الأمان ← الاتصالات بتطبيقات وخدمات الجهات الخارجية ← GLIO ← إزالة.",
        ],
      },
      {
        heading: "كيف ألغي الاشتراك؟",
        paragraphs: ["ألغِ الاشتراك أو احذف التطبيق من «تطبيقاتي» في زد. تتوقف مزامنة مبيعات المتجر، وتتوقف مساحة العمل عند انتهاء الاشتراك. وإذا ثبّتّ التطبيق مرة أخرى يعود الربط تلقائيًا."],
      },
      {
        heading: "بياناتي وحذفها",
        paragraphs: ["يقرأ جليو مبيعات متجرك فقط ولا يعدّل متجرك أو طلباتك، ولا نحفظ بيانات عملائك (الأسماء والجوالات والعناوين). لحذف بياناتك راسلنا على {email}. التفاصيل في سياسة الخصوصية."],
      },
    ] as Section[],
    termsTitle: "الشروط والأحكام",
    termsIntro:
      "تنظّم هذه الشروط استخدامك لموقع {domain} ومنصة غليو المقدَّمة من {tradeName} ({legalName}، سجل تجاري {cr}). باستخدامك الخدمة فإنك توافق على هذه الشروط.",
    terms: [
      {
        heading: "الخدمة",
        paragraphs: ["غليو أداة لعرض أداء الإعلانات الرقمية وإعداد التقارير واقتراح التحسينات وتنفيذ ما توافق عليه منها. الخدمة في مرحلة الإطلاق الأولى وقد تتغير ميزاتها.",
          "تقدّم غليو أيضًا خدمات إدارة الإعلانات وإعداد التتبع وتحسين الظهور في محركات البحث، بموجب اتفاق مستقل مع كل عميل."],
      },
      {
        heading: "الحساب",
        paragraphs: ["أنت مسؤول عن صحة بيانات حسابك وعن الحفاظ على سرية كلمة المرور، وعن الإجراءات التي تتم من خلال حسابك."],
      },
      {
        heading: "الحسابات الإعلانية والتفويض",
        paragraphs: [
          "تربط فقط الحسابات الإعلانية التي تملكها أو لديك تفويض نظامي بإدارتها. إذا كنت وكالة، فأنت مسؤول عن الحصول على موافقة عملائك.",
          "يظل استخدامك للمنصات الإعلانية خاضعًا لشروطها وسياساتها الإعلانية.",
        ],
      },
      {
        heading: "الإنفاق الإعلاني",
        paragraphs: ["لا تحتفظ غليو بأي أموال إعلانية. تدفع للمنصة الإعلانية مباشرة، وأنت من يحدد الميزانيات. لا يُنفَّذ أي تغيير على الحملات أو الميزانيات دون موافقتك."],
      },
      {
        heading: "التقارير والذكاء الاصطناعي",
        paragraphs: ["الأرقام مصدرها المنصات الإعلانية، وقد تتأخر أو تتغير لاحقًا من جهة المنصة. الملخصات والاقتراحات للمساعدة فقط، والقرار النهائي لك."],
      },
      {
        heading: "الاستخدام المقبول",
        paragraphs: ["يُمنع استخدام الخدمة لأي نشاط مخالف للأنظمة، أو لمحاولة الوصول إلى بيانات الآخرين، أو للتأثير على عمل الخدمة."],
      },
      {
        heading: "حدود المسؤولية",
        paragraphs: ["تُقدَّم الخدمة \"كما هي\" في حدود ما يسمح به النظام. لا نتحمل مسؤولية نتائج الحملات الإعلانية أو قرارات المنصات الإعلانية."],
      },
      {
        heading: "الإيقاف والإنهاء",
        paragraphs: ["يمكنك التوقف عن استخدام الخدمة وطلب حذف بياناتك في أي وقت. يحق لنا إيقاف الحسابات التي تخالف هذه الشروط."],
      },
      {
        heading: "النظام المطبّق",
        paragraphs: ["تخضع هذه الشروط لأنظمة المملكة العربية السعودية."],
      },
      {
        heading: "التواصل",
        paragraphs: ["لأي سؤال عن هذه الشروط: {email}."],
      },
    ] as Section[],
  },
  en: {
    navHome: "Home",
    navServices: "Services",
    navPlatform: "Platform",
    navDemo: "Ask for a demo",
    navPrivacy: "Privacy policy",
    navTerms: "Terms of service",
    navSupport: "Support",
    switchLang: "العربية",
    signIn: "Sign in",
    eyebrow: "Ad operations · Saudi Arabia",
    heroTitle1: "You don't need marketing.",
    heroTitle2a: "You need ",
    heroTitle2b: "results.",
    heroText:
      "GLIO combines a team of ad operators with the Glio platform: AI agents that watch your campaigns every day, numbers reconciled with the ad platforms, and clear Arabic reports. You approve, we execute.",
    heroCta: "Ask for a demo",
    heroSecondary: "See our services",
    platformsTitle: "Working across",
    servicesKicker: "01 / Services",
    servicesTitle: "Three services, one team.",
    servicesIntro: "We work as your full marketing team: we wire your data, run your ads, and make sure customers find you in search. As a one-time setup project, a monthly retainer, or both.",
    services: [
      {
        heading: "Paid ads management",
        paragraphs: ["Daily campaign management across Meta, Google, TikTok and Snapchat: strategy, bidding, retargeting and audience segmentation. Run by an operator who reads your sales numbers, helped by Glio's agents, and no budget change happens without your approval."],
        bullets: ["Meta", "Google", "TikTok", "Snapchat"],
      },
      {
        heading: "Tracking + data setup",
        paragraphs: ["Your analytics and pixel stack wired before the first ad runs: GA4, Google Tag Manager, Meta, TikTok and Snap pixels, server-side tagging, UTM standards, Search Console and Merchant Center."],
        bullets: ["GA4", "GTM", "Pixels", "Server-side"],
      },
      {
        heading: "SEO + visibility",
        paragraphs: ["Keyword strategy implemented across your pages and products, structured data, Search Console and Merchant Center set up, and local visibility through Google Maps and your Business Profile."],
        bullets: ["Keywords", "Schema", "Local SEO", "Maps"],
      },
    ] as Section[],
    platformKicker: "02 / Platform",
    platformTitle: "The Glio platform",
    platformIntro: "The platform our team works on, and that our clients can use: TikTok first, followed by Snapchat, Meta and Google.",
    featuresTitle: "What Glio does",
    features: [
      {
        heading: "Connect ad accounts",
        paragraphs: ["Account owners connect their ad accounts with their consent through the platform's official sign-in. We start with TikTok, followed by Snapchat, Meta and Google."],
      },
      {
        heading: "Numbers you can trace",
        paragraphs: ["Every figure in a report links to the platform's original response. We reconcile totals against the platform and flag any difference above 0.5%."],
      },
      {
        heading: "Arabic reports for every client",
        paragraphs: ["Summaries written in Arabic and English. AI writes the commentary only and never adds a number that isn't in the data."],
      },
      {
        heading: "Approvals and audit log",
        paragraphs: ["No change is made to campaigns without explicit approval, and every action is recorded in a log that cannot be edited."],
      },
    ] as Section[],
    howTitle: "How it works",
    howSteps: [
      "Ask for a demo, and we review your ad accounts and tracking with you.",
      "Connect your ad accounts with your consent through each platform's official page.",
      "Our team and Glio's agents watch your campaigns daily and suggest improvements.",
      "You approve any change before it runs, and receive clear Arabic reports.",
    ],
    trustTitle: "Our principles",
    trust: [
      "We never hold ad money: you pay the ad platform directly from your own card.",
      "Platform access tokens stay on the server and never reach the browser.",
      "We don't sell data or use it for anything other than providing the service to you.",
      "We don't generate images or videos.",
    ],
    aboutTitle: "About us",
    aboutText:
      "GLIO is a trading name of {legalName} (Commercial Registration {cr}), a Saudi digital marketing agency. We are building the Glio platform to make running, monitoring and reporting on ads easier for Saudi businesses and agencies.",
    contactTitle: "Contact us",
    contactEmail: "Email",
    contactPhone: "Phone",
    contactCity: "City",
    contactCr: "Commercial Registration No.",
    footerRights: "All rights reserved",
    footerBrandOf: "a trading name of {legalName}",
    updated: "Last updated",
    demoKicker: "03 / Demo",
    demoTitle: "Ask for a demo",
    demoText: "Email us your company name, website, the ad platforms you use and your approximate monthly budget, and we'll set up a demo on your accounts.",
    demoCta: "Email us for a demo",
    demoSubject: "Demo request - GLIO",
    demoBody: "Company:\nWebsite:\nAd platforms:\nApproximate monthly budget:\n",
    privacyTitle: "Privacy policy",
    privacyIntro:
      "This policy explains how {tradeName} ({legalName}, Commercial Registration {cr}) collects, uses and protects data when you use {domain} and the Glio platform, in line with the Saudi Personal Data Protection Law (PDPL).",
    privacy: [
      {
        heading: "Data we collect",
        paragraphs: ["We collect only what we need to provide the service:"],
        bullets: [
          "Account data: your email address and password (hashed by our authentication provider). If you turn on two-step sign-in: the device name you choose and your authenticator app's secret key, kept by our authentication provider; the key is not shown to anyone after setup.",
          "Workspace data: client names, team members' names and their roles.",
          "Ad platform data you connect with your consent: the ad account ID, name and currency, campaign names, and campaign performance figures (spend, impressions, clicks, conversions).",
          "For stores that install Glio from the Zid App Market: the store number and the app's plan name and type, subscription status and end date.",
          "An audit log of important actions in the platform (such as creating a report or viewing a client dashboard).",
          "What you send us by email, such as a demo request (name, company, website, contact details).",
        ],
      },
      {
        heading: "TikTok and other ad platform data",
        paragraphs: [
          "When you connect an ad account (for example TikTok for Business), the platform grants us an access token with your consent. We use it only to read data from the ad accounts you selected, and to make changes you explicitly approve inside Glio.",
          "We store the platform's original responses unchanged to prove where every reported figure comes from. We do not sell this data, share it with other advertisers, or use it to train AI models.",
          "You can disconnect at any time from inside Glio or from the ad platform's settings, after which we stop fetching data.",
        ],
      },
      {
        heading: "Google Ads data",
        paragraphs: [
          "When an account owner connects Google Ads with their consent, Google grants Glio the Google Ads permission. We use it only to read campaign figures (cost, impressions, clicks, conversions and conversion value) for the accounts the owner selects, and never create, change or delete any campaign, ad or budget.",
          "Glio's use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements. We don't sell this data, use it for advertising, or use it to train AI models; report summaries use only the aggregated period figures described under “Artificial intelligence”.",
          "You can disconnect the account inside Glio at any time, which deletes its access keys; to withdraw the permission completely: myaccount.google.com → Security → Third-party apps & services → GLIO → Remove. To have synced data deleted, email us at {email}.",
        ],
      },
      {
        heading: "Meta ad data (Facebook and Instagram)",
        paragraphs: [
          "When a business connects Meta with an admin's consent, Meta grants Glio the ads_read permission on the ad accounts that business selects, and nothing else. We use it to read campaign figures (spend, impressions, clicks, purchases and purchase value) and never change anything on Meta.",
          "We don't read data about the people who saw the ads, we don't sell or share Meta data, and we use it only to show reports to the account owner and the people they invite.",
          "You can disconnect the account inside Glio at any time, which deletes its access keys; to withdraw the permission completely: Meta Business settings → Integrations → Connected apps → remove GLIO. To have synced data deleted, email us at {email}.",
        ],
      },
      {
        heading: "Online store data (Zid and Salla)",
        paragraphs: [
          "When a store owner connects their Zid or Salla store with their consent, we read only the store's details and its order list (read-only, no changes) to show what the store actually sold next to advertising results.",
          "Customer details (names, phone numbers, emails and addresses) are removed before anything is saved. For each order we keep only its number, time, status, total, currency and sales channel (for Salla also the exchange rate and any refund amounts), and daily totals computed from them.",
          "You can disconnect the store from inside Glio at any time, which deletes its sales and access keys; to withdraw access completely, also uninstall the app in the store's Zid or Salla dashboard.",
        ],
      },
      {
        heading: "Installing Glio from the Zid App Market",
        paragraphs: [
          "When a merchant installs GLIO Marketing from the Zid App Market and approves its permissions, Zid sends Glio notices about the app on that store: the store number, the plan name and type, the subscription status and its end date. We keep only these. The notices also contain the merchant's email and phone number; we don't store them. Payment and invoices are handled by Zid: Glio never sees card or payment details.",
          "If the merchant doesn't have a Glio account yet, the store's access keys wait for up to 7 days while they create one or sign in, and the browser they installed from keeps a one-time key that links the installation to their account. An unfinished installation and its keys are deleted after 7 days, or at once if the app is uninstalled.",
          "With the Webhooks permission, Glio asks Zid to notify it when an order is created or its status, payment status or refund changes, so the store's figures update within seconds. Zid's notification contains the whole order, including customer details; Glio reads only the order's date, then reads that day's orders again as described above (customer details removed). The notification itself is neither stored nor logged.",
          "Uninstalling the app in Zid ends Glio's access to the store: its access keys are deleted, syncing stops, Zid removes the order notifications, and the workspace pauses when the plan ends. The store's sales history stays in the workspace until its owner disconnects the store, deletes the client or deletes the workspace.",
        ],
      },
      {
        heading: "How we use data",
        paragraphs: ["We use data to show performance, prepare and reconcile reports, send the alerts and reports you ask for, secure accounts and prevent abuse, and meet legal obligations."],
      },
      {
        heading: "Artificial intelligence",
        paragraphs: [
          "To write a report summary we may send our AI provider (Anthropic) the aggregated figures for the period only, never client or account names, raw platform data or access tokens. The system checks that every number in the summary matches the original figures.",
        ],
      },
      {
        heading: "Service providers",
        paragraphs: ["We rely on trusted providers to run the service; they process data only on our behalf:"],
        bullets: [
          "Supabase: database and authentication (servers in Frankfurt, EU, during the current phase).",
          "Vercel: hosting for the website and platform.",
          "Cloudflare: domain name service.",
          "Google Workspace: email.",
          "Resend: sending GLIO emails (account confirmation and password reset, reports, notifications and invitations).",
          "Anthropic: writing report summaries (aggregated figures only).",
          "Meta (WhatsApp Business): sending the daily alerts on WhatsApp to team members who turn them on and enter their own number. The message says only how many alerts and which workspace; the number is deleted when they turn it off or delete their account.",
        ],
      },
      {
        heading: "Retention and deletion",
        paragraphs: [
          "We keep a client's data (connected ad accounts, synced data, reports and email settings) for as long as the client exists in the platform. The workspace owner can delete a client or the whole workspace at any time, which immediately deletes the data and the access tokens for its ad accounts (also revoked at the platform). Every user can delete their own account from the “Your account” page, which deletes their email, password, two-step sign-in devices and memberships.",
          "Invitations (which contain the invitee's email) are deleted 90 days after they are accepted, cancelled or expire, and the report delivery log (which contains recipients' emails) after 24 months. The list of people who unsubscribed from emails is kept while the client exists, so that their choice is respected.",
          "The audit log (who did what, and when) is kept for security and compliance and is never altered. Deleted data may remain in our providers' backups for a limited time until they are replaced.",
        ],
      },
      {
        heading: "Your rights",
        paragraphs: ["You can ask to access, correct or delete your data, or withdraw consent for any connected ad account. Email {email} and we will respond within the legal time limit."],
      },
      {
        heading: "Security",
        paragraphs: ["Each workspace's data is isolated at the database level, access tokens stay server-side only, and data travels over encrypted connections."],
      },
      {
        heading: "Contact",
        paragraphs: ["For any privacy question: {email}."],
      },
    ] as Section[],
    supportTitle: "Support",
    supportIntro: "We help you install GLIO from the Zid App Market, connect your ad accounts and understand your figures. Email us at {email} and we'll reply by email.",
    supportCta: "Email support",
    supportEmailSubject: "Support request: GLIO",
    supportEmailBody: "Store name:\nZid store number:\nWhat happened:\n",
    supportIncludeTitle: "To help us help you, include:",
    supportInclude: ["Your store's name and its Zid store number", "What you tried to do and what you saw", "A screenshot, if you can"],
    supportFaqTitle: "Frequently asked questions",
    supportFaq: [
      {
        heading: "How do I install GLIO on my Zid store?",
        paragraphs: ["In the Zid App Market, open GLIO Marketing, subscribe and approve the permissions. You then land on GLIO's setup page: create your account or sign in, and your workspace is created with your store's sales connected automatically."],
      },
      {
        heading: "How do the free trial and billing work?",
        paragraphs: ["You start with a 14-day free trial; after that the monthly plan is billed through Zid at the price shown in the App Market. Payment and invoices are handled by Zid; GLIO never sees your card details."],
      },
      {
        heading: "I didn't get the confirmation email",
        paragraphs: ["Check your spam or junk folder. If your email already has a GLIO account, no new email is sent: sign in instead of creating an account. You can also ask for it again on the sign-in page (\"Resend confirmation email\")."],
      },
      {
        heading: "I see \"There's no open Zid installation\"",
        paragraphs: ["Finish the setup in the same browser you opened the app from in Zid. If you switched to another browser or device, open the app again from My apps in Zid."],
      },
      {
        heading: "Why do my sales in GLIO differ from the Zid dashboard?",
        paragraphs: ["GLIO counts orders by the day they were placed, in your store's time zone, at the total Zid reports (including VAT and shipping). Cancelled orders are left out and full refunds are deducted on the order's day. Sales refresh every morning, and \"Sync store sales\" updates them right away."],
      },
      {
        heading: "How do I connect my ad accounts?",
        paragraphs: ["On your store's page in GLIO, choose the ad platform, sign in to it and approve the permissions. GLIO reads your ad figures and never changes a campaign or budget without your approval."],
      },
      {
        heading: "Google shows \"Google hasn't verified this app\" when I connect Google Ads",
        paragraphs: [
          "GLIO hasn't completed Google's app verification yet, so Google shows this warning screen. GLIO only reads your campaign figures (cost, impressions, clicks, conversions and conversion value) and never creates, changes or deletes anything in Google Ads.",
          "To continue, check that the app name is GLIO, then click \"Advanced\" and the link to continue to GLIO, and approve the permission. You can remove GLIO's access at any time: disconnect the account in GLIO, or go to myaccount.google.com → Security → Third-party apps & services → GLIO → Remove.",
        ],
      },
      {
        heading: "How do I cancel?",
        paragraphs: ["Cancel the subscription or remove the app from My apps in Zid. Store sales stop syncing and the workspace pauses when the plan ends. If you install the app again, the connection comes back automatically."],
      },
      {
        heading: "My data and deleting it",
        paragraphs: ["GLIO only reads your store's sales and never changes your store or orders, and we don't keep your customers' details (names, phone numbers, addresses). To delete your data, email {email}. Details are in the privacy policy."],
      },
    ] as Section[],
    termsTitle: "Terms of service",
    termsIntro:
      "These terms govern your use of {domain} and the Glio platform provided by {tradeName} ({legalName}, Commercial Registration {cr}). By using the service you agree to these terms.",
    terms: [
      {
        heading: "The service",
        paragraphs: ["Glio is a tool to view digital advertising performance, prepare reports, suggest improvements and carry out the ones you approve. The service is in its first launch phase and its features may change.",
          "Glio also provides managed advertising, tracking setup and SEO services under a separate agreement with each client."],
      },
      {
        heading: "Your account",
        paragraphs: ["You are responsible for the accuracy of your account details, for keeping your password confidential, and for actions taken through your account."],
      },
      {
        heading: "Ad accounts and authorisation",
        paragraphs: [
          "Connect only ad accounts you own or are legally authorised to manage. If you are an agency, you are responsible for obtaining your clients' consent.",
          "Your use of ad platforms remains subject to their own terms and advertising policies.",
        ],
      },
      {
        heading: "Ad spend",
        paragraphs: ["Glio never holds advertising money. You pay the ad platform directly and you set the budgets. No change to campaigns or budgets is made without your approval."],
      },
      {
        heading: "Reports and AI",
        paragraphs: ["Figures come from the ad platforms and may be delayed or later revised by the platform. Summaries and suggestions are assistance only; the final decision is yours."],
      },
      {
        heading: "Acceptable use",
        paragraphs: ["You may not use the service for any unlawful activity, to try to access other people's data, or to interfere with the service."],
      },
      {
        heading: "Limitation of liability",
        paragraphs: ["The service is provided \"as is\" to the extent permitted by law. We are not responsible for the results of ad campaigns or for decisions made by ad platforms."],
      },
      {
        heading: "Suspension and termination",
        paragraphs: ["You can stop using the service and ask us to delete your data at any time. We may suspend accounts that breach these terms."],
      },
      {
        heading: "Governing law",
        paragraphs: ["These terms are governed by the laws of the Kingdom of Saudi Arabia."],
      },
      {
        heading: "Contact",
        paragraphs: ["For any question about these terms: {email}."],
      },
    ] as Section[],
  },
};

export type SiteText = (typeof site)["en"];

/** Fill {legalName}, {tradeName}, {cr}, {domain}, {email} and {country} for the given language. */
export function fill(text: string, lang: "ar" | "en"): string {
  const values: Record<string, string> = {
    legalName: lang === "ar" ? COMPANY.legalNameAr : COMPANY.legalNameEn,
    tradeName: lang === "ar" ? COMPANY.tradeNameAr : COMPANY.tradeNameEn,
    cr: COMPANY.crNumber ?? "",
    domain: COMPANY.domain,
    email: COMPANY.email,
    country: COMPANY.country[lang],
  };
  return text.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);
}
