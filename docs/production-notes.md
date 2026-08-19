# ملاحظات الإنتاج والخطوات التالية

هذا الملف مرجع لأي جلسة تطوير لاحقة (خصوصًا عبر Claude Code) — يلخّص كل قرار معماري
اتُّخذ خلال التصميم، وما تم تنفيذه فعليًا في هذا الـ Scaffold، وما تبقى.

---

## 1) القرارات المعمارية الثابتة (لا تُغيَّر بدون سبب قوي)

- **Tech Stack**: Next.js 14 (Frontend) + NestJS (Backend) + PostgreSQL + Redis + BullMQ
- **قاعدة البيانات**: نمط Base Table + Translation Table لكل محتوى متعدد اللغات (courses, chapters...)
- **المصادقة مزدوجة تمامًا**: `/auth/staff/*` (دعوة فقط، لا تسجيل ذاتي أبدًا) مقابل `/auth/public/*`
  (تسجيل ذاتي + OTP إلزامي، طلاب ومدربون فقط)
- **المدرب**: بعد OTP يبقى `instructor_profiles.account_status = 'active_pending_approval'`
  حتى موافقة إدارية صريحة — لا ينشر أي دورة قبلها
- **RBAC ديناميكي بالكامل من DB** — لا صلاحيات مُثبَّتة بالكود، كل شيء عبر
  `roles` / `permissions` / `role_permissions` + `PermissionsGuard`
- **العملة**: USD كمصدر حقيقة وحيد، تحويل تلقائي للعرض، **تجميد سعر الصرف** عند إنشاء أي `payment_plan`
- **التعثر عن السداد**: مهلة سماح 7 أيام → حجب جزئي (المحتوى المُكمَل يبقى متاحًا، الجديد يُحجب)
- **الموافقة المزدوجة على مستحقات المدربين**: إلزامية لأي `payout` ≥ 500$ (شخصان مختلفان إلزاميًا)
- **عمولة بوابة الدفع تُخصم أولًا** من المبلغ الإجمالي، ثم يُقسَّم الصافي بين المدرب والمنصة
- **حماية الفيديو**: نهج متدرج — Signed URLs + Overlay Watermark فقط في MVP،
  DRM الكامل (Widevine/FairPlay) لاحقًا للمحتوى عالي القيمة فقط
- **الأمان السلوكي (تسريب فيديو/تواصل)**: تنبيه بشري فقط عبر `security_review_cases`،
  **بدون أي إجراء تلقائي** على حساب المستخدم
- **الذكاء الاصطناعي**: توجيه متعدد النماذج حسب الحساسية (Haiku للمهام البسيطة/الحجم الكبير،
  Sonnet للمتوسطة، Opus للحرجة كبنك الأسئلة والتسعير) + حدود استخدام مرنة بالكامل من لوحة الإدارة
  (لا أرقام ثابتة بالكود) + RAG محصور بمحتوى الدورة فقط للطالب

---

## 2) المُنفَّذ فعليًا في هذا الـ Scaffold

- Prisma Schema: `User`, `AuthProvider`, `UserDevice`, `OtpVerification`, `Role`,
  `Permission`, `RolePermission`, `UserRole`, `StaffInvitation`, `ActivityLog`,
  `InstructorProfile`, `Course` + `CourseTranslation`, `Chapter`, `Lesson`, `Enrollment`,
  `CustomRequest` + ملفاتها وسجل حالتها، `RequestStatusTransition`
- **النظام المالي (جديد)**: `ExchangeRate`/`CurrentExchangeRate`, `PaymentGateway`,
  `SavedPaymentMethod`, `PaymentPlan` + `Installment` + `PaymentPlanAdjustment`,
  `Payment`, `Refund`, `CommissionPolicy`, `InstructorCommissionAgreement`,
  `InstructorEarning`, `InstructorPayout`, `InstructorDeduction`, `DualApprovalThreshold`
- **الأمان (جديد)**: `VideoPlaybackSession`, `VideoSecurityEvent`, `SecurityReviewCase`,
  `Message`, `CommunicationViolation`
- Auth: تسجيل ذاتي + OTP (منطق كامل، الإرسال الفعلي Stub)، دعوة موظفين + قبول + دخول منفصل،
  JWT (Access + Refresh)، `PermissionsGuard` + `@RequirePermissions`
- **المدفوعات (جديد)**: `PaymentGatewayAdapter` interface موحّد + `StripeAdapter` (فعلي عبر
  Stripe SDK، يحسب `gatewayFeeUsd` من `balance_transaction.fee` الحقيقي وليس تقديرًا) +
  `TabbyAdapter` (Stub جاهز البنية لـ BNPL) + `PaymentGatewayFactory` لاختيار الـ Adapter ديناميكيًا
- **خطط التقسيط (جديد)**: `PaymentPlansService` يُجمِّد سعر الصرف لحظة الإنشاء، يولّد الأقساط
  الشهرية تلقائيًا، ودالة `processDueInstallments()` كهيكل جاهز لـ Cron التحصيل (منطق Dunning
  الفعلي مؤجَّل - راجع القسم 3)
- **مستحقات المدربين (جديد)**: `InstructorPayoutsService` بمعادلة الاحتساب الصحيحة
  (gross → خصم عمولة البوابة → تقسيم النسبة حسب أولوية اتفاقية خاصة/عامة/سياسة افتراضية)،
  وworkflow الموافقة المزدوجة الكامل (حد 500$، منع تطابق المُوافِق الأول والثاني برمجيًا)
- Seed: كل الأدوار السبعة + الصلاحيات + سياسات العمولة الافتراضية + حد الموافقة المزدوجة
  (500$) + بوابتا Stripe وTabby + **26 قاعدة انتقال حالة كاملة للطلبات الخاصة** + أول `super_admin`
- **الطلبات الخاصة (جديد)**: `RequestTransitionService` كمحرك مركزي وحيد لتغيير أي حالة
  (يقرأ القواعد من `request_status_transitions` في DB، يدعم دور خاص `'self'` يُفسَّر كصاحب
  الطلب أو المدرب المُسند)، و`CustomRequestsService` يغطي كل المراحل: إنشاء → رفع ملفات →
  إرسال → مراجعة/توضيح → تسعير → موافقة الطالب → دفع → إسناد → إنتاج → مراجعة داخلية →
  تسليم → تأكيد/نزاع، مع Endpoints كاملة في `CustomRequestsController`
- Frontend: توجيه `next-intl` لـ 4 لغات، RTL تلقائي للعربية، middleware، صفحة رئيسية تجريبية

---

## 3) غير مُنفَّذ بعد — بالترتيب المقترح للتنفيذ

### أ) استكمال المصادقة
- [ ] تفعيل الإرسال الفعلي لـ OTP عبر **Twilio Verify** (SMS/WhatsApp حسب دولة المستخدم)
      و**SendGrid** للبريد — راجع `otp.service.ts` (موسوم `TODO(production)`)
- [ ] `passport-google-oauth20` و `passport-microsoft` Strategies + منطق **Account Linking**
      الآمن الموصوف (ربط تلقائي فقط لبريد `email_verified_at` موجود مسبقًا)
- [ ] Refresh Token rotation + endpoint `/auth/refresh`
- [ ] `user_devices` enforcement الفعلي (منع تسجيل دخول من جهاز ثانٍ متزامن)

### ب) الوحدة المالية (الأضخم)
جداول يجب إضافتها لـ `schema.prisma`: `payments`, `payment_plans`, `installments`,
`saved_payment_methods`, `payment_gateways`, `exchange_rates`, `refunds`,
`instructor_earnings`, `instructor_payouts`, `instructor_deductions`,
`instructor_commission_agreements`, `commission_policies`, `dual_approval_thresholds`

✅ **الأساس مُنفَّذ** (Schema + Adapter Pattern + خطط التقسيط + مستحقات المدربين بموافقة مزدوجة).
المتبقي فعليًا:
- [ ] `PayPalAdapter` و `TamaraAdapter` (البنية جاهزة عبر نفس `PaymentGatewayAdapter` interface)
- [ ] تفعيل `TabbyAdapter` فعليًا (استدعاءات Tabby Checkout API الحقيقية بدل الـ Stub)
- [ ] Cron فعلي (BullMQ) يستدعي `PaymentPlansService.processDueInstallments()` يوميًا +
      منطق Dunning الكامل (محاولات إعادة، تحديث `enrollment.access_status='restricted'`
      بعد 7 أيام مهلة، إشعارات)
- [ ] Cron فعلي يستدعي `ExchangeRateService.refreshRatesFromProvider()` كل 6-24 ساعة
      (حاليًا Stub بأسعار ثابتة - استبدلها بـ Open Exchange Rates API الفعلي)
- [ ] Cron توليد `InstructorPayout` دوري لكل مدرب حسب `payout_frequency` الخاص به
      (استدعاء `InstructorPayoutsService.generatePayoutForInstructor()`)
- [ ] ربط `confirmPaymentSuccess` بإنشاء `InstructorEarning` أيضًا لحالة `custom_request`
      (حاليًا مُفعَّل فقط لـ `course_enrollment` - راجع `payments.service.ts`)
- [ ] `express.raw()` middleware لمسار Stripe webhook تحديدًا (موثَّق كـ TODO في
      `webhooks.controller.ts`) - ضروري لتحقق التوقيع بدقة
- [ ] مستندات ضريبية تلقائية (`instructor_tax_documents`) + فواتير الطلاب (`invoices`)

### ج) الطلبات الخاصة (State Machine)
✅ **مُنفَّذ بالكامل** (26 قاعدة انتقال + State Machine Guard + كل الـ Endpoints).
المتبقي فعليًا:
- [ ] رفع الملفات عبر Presigned URLs فعلية (S3/R2) بدل استقبال `fileUrl` مباشرة
      (موسوم `TODO(production)` في `custom-requests.controller.ts`)
- [ ] ربط `onPaymentConfirmed()` فعليًا من `PaymentsService.confirmPaymentSuccess()`
      عند `relatedType='custom_request'` (حاليًا الدالة جاهزة لكن غير مُستدعاة تلقائيًا)
- [ ] ربط AI Gateway لصياغة الـ Brief عند الإنشاء واقتراح التسعير للمراجع
- [ ] تفعيل `NotificationsService` الموسوم كـ TODO في `request-transition.service.ts`
      (إشعار تلقائي لكل انتقال حسب `notification_triggers`)
- [ ] استدعاء `RefundsService` فعليًا عند `resolveDispute` بقرار `partial_refund`/`full_refund`

### د) حماية الفيديو
✅ **الأساس مُنفَّذ** (جلسات تشغيل + Signed Token + Heartbeat + تسجيل أحداث + تصعيد تلقائي
لمراجعة بشرية عبر Security Review Queue الموحّدة).
المتبقي فعليًا:
- [ ] تكامل فعلي مع Mux أو Cloudflare Stream (حاليًا `videoAssetId` يُعاد كما هو دون توليد
      Signed Playback URL فعلي مرتبط بالـ playbackToken - راجع `video-security.service.ts`)
- [ ] Overlay Watermark ديناميكي على مستوى الـ Player (Frontend - HTML/CSS overlay منفصل
      عن الفيديو، موضع/شفافية متغيّرة كل 15-20 ثانية كما صُمم)
- [ ] دمج مزود IP Geolocation فعلي (مثل MaxMind) بدل الاعتماد على عدّ IPs المميزة فقط
      (موسوم `TODO(production)` في `checkEscalation()`)
- [ ] DRM كامل (Widevine/FairPlay) لاحقًا للمحتوى عالي القيمة فقط - غير مطلوب لـ MVP

### هـ) الذكاء الاصطناعي
جداول: `ai_interactions`, `ai_usage_limits`, `ai_usage_tracking`, `ai_model_routing`,
`ai_moderation_flags`, `course_content_embeddings`, `question_bank`

✅ **الأساس مُنفَّذ** (AI Gateway مركزي + حدود مرنة من DB + توجيه متعدد النماذج + سلاسل fallback
فعلية Opus→Sonnet وSonnet→Haiku مضبوطة في الـ Seed + موافقة إلزامية على بنك الأسئلة قبل ظهوره
للطلاب).
المتبقي فعليًا:
- [ ] **الأهم**: تفعيل `pgvector` extension على PostgreSQL (`CREATE EXTENSION vector;`)
      ثم إضافة عمود `embedding vector(1536)` عبر migration خام (Prisma لا يدعم النوع
      مباشرة)، وبناء خط أنابيب RAG الفعلي: تفريغ نصي (Transcript) → تقطيع → embeddings
      (Anthropic/OpenAI embeddings API) → بحث تشابه (HNSW index). حاليًا `retrieveContextStub()`
      في `course-assistant.service.ts` مجرد Placeholder
- [ ] حساب `costUsd` الفعلي في `ai-gateway.service.ts` (حاليًا مُثبَّت على 0 - يحتاج جدول
      أسعار لكل نموذج لضرب التوكنز به)
- [ ] `AiModerationFlag` + كشف Prompt Injection قبل إرسال أي Prompt لـ Claude
- [ ] لوحة إدارة AI Usage (واجهة Frontend لتعديل `ai_usage_limits`/`ai_model_routing` مباشرة)
- [ ] ربط ميزة `contact_leak_detection` فعليًا بـ Layer 2 في `messages.service.ts`
      (البنية جاهزة في `ai_model_routing` لكن الاستدعاء الفعلي غير مُفعَّل بعد)

### و) الرقابة على التواصل
✅ **Layer 1 (Regex) مُنفَّذ بالكامل** + `security_review_cases` موحّدة مع الفيديو + تصعيد تراكمي.
المتبقي فعليًا:
- [ ] Layer 2: استدعاء AI Gateway (Haiku) للتصنيف السياقي عند ثقة منخفضة فقط (كلمات مفتاحية
      "بوابة" بدون تطابق Regex واضح) - موسوم `TODO(production)` في `messages.service.ts`
- [ ] Layer 3: OCR للصور المرفقة (Tesseract/Google Vision) - غير مُنفَّذ بعد
- [ ] `warning_sent` تلقائي عند 3-4 مخالفات (حاليًا يُسجَّل فقط، التصعيد الفعلي عند 5+)

### ز) التقارير
✅ **الأساس مُنفَّذ** (7 تقارير أساسية + نمط الاستعلامات الآمنة + حقن النطاق التلقائي من JWT).
المتبقي فعليًا:
- [ ] Read Replica منفصلة (أو الاكتفاء بالوضع الحالي على القاعدة الأساسية للمرحلة الأولى)
- [ ] تصدير PDF فعلي عبر Puppeteer + قوالب Handlebars (RTL/LTR ديناميكي حسب locale) -
      موسوم `TODO(production)` في `reports.service.ts` (حاليًا يُرجع JSON مباشرة فقط)
- [ ] `report_schedules` Cron فعلي (إرسال دوري تلقائي عبر البريد)
- [ ] Materialized Views للتقارير الثقيلة متكررة الطلب (مثل `course_performance_summary`)
- [ ] QR Code للتحقق العام من الشهادات/كشوف الأداء الأكاديمي

---

## 4) تنبيه أمني دائم

أي جدول/Endpoint جديد يُضاف مستقبلًا يجب أن يمر عبر نفس الأنماط المُتَّبعة هنا:
- لا صلاحيات مُثبَّتة — تُضاف عبر `permissions` + `role_permissions` في الـ seed
- أي نطاق بيانات شخصي (مالي/أكاديمي) يُحقن شرطه (`WHERE user_id = current_user.id`)
  من الخادم عبر الـ JWT، وليس من مدخلات الطلب أبدًا
- كل عملية حساسة (مالية، صلاحيات، حذف) تُسجَّل في `activity_logs`
