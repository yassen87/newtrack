<?php
declare(strict_types=1);

/**
 * إعدادات الصفحة الترحيبية — مطبعة New Track (نظام بوت واتساب)
 * يمكنك تعديل رقم الواتساب أو النصوص من هنا مباشرة.
 */
$config = [
    'brand_en'         => 'New Track',
    'brand_subtitle'   => 'Printing Press',
    'brand_ar'         => 'مطبعة نيو تراك',
    // ضع رقم واتساب المطبعة بالصيغة الدولية بدون علامة + (مثال: '201000000000')
    'whatsapp_number'  => getenv('WHATSAPP_NUMBER') ?: '',
    'whatsapp_message' => 'مرحباً مطبعة New Track، أود الاستفسار عن خدمات الطباعة.',
    'bot_active'       => true,
    'timezone'         => 'Africa/Cairo',
];

date_default_timezone_set($config['timezone']);

// نقطة فحص سريعة بصيغة JSON لأدوات مراقبة السيرفر عند طلب ?status=json
if (isset($_GET['status']) && $_GET['status'] === 'json') {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'brand'   => $config['brand_en'] . ' ' . $config['brand_subtitle'],
        'service' => 'whatsapp-bot-server',
        'bot'     => $config['bot_active'] ? 'operational' : 'maintenance',
        'website' => 'under_construction',
        'time'    => date(DATE_ATOM),
    ], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
    exit;
}

header('Content-Type: text/html; charset=utf-8');
header('X-Content-Type-Options: nosniff');

// تنظيف رقم الواتساب وتجهيز الرابط المباشر
$cleanNumber = preg_replace('/\D+/', '', (string) $config['whatsapp_number']);
$encodedMsg  = rawurlencode($config['whatsapp_message']);
$hasWhatsapp = $cleanNumber !== '';
$whatsappUrl = $hasWhatsapp
    ? "https://wa.me/{$cleanNumber}?text={$encodedMsg}"
    : "https://wa.me/?text={$encodedMsg}";

$currentYear = date('Y');
$pageTitle   = "{$config['brand_ar']} ({$config['brand_en']}) — نظام بوت واتساب | الموقع قيد الإنشاء";
$pageDesc    = "هذا النطاق مخصص لتشغيل خدمة بوت واتساب مطبعة {$config['brand_en']} لاستقبال ومتابعة طلبات الطباعة. الموقع الإلكتروني الرسمي قيد الإنشاء حالياً.";
?>
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= htmlspecialchars($pageTitle, ENT_QUOTES, 'UTF-8') ?></title>
    <meta name="description" content="<?= htmlspecialchars($pageDesc, ENT_QUOTES, 'UTF-8') ?>">
    <meta name="robots" content="noindex, follow">

    <!-- معاينة الرابط عند مشاركته عبر واتساب -->
    <meta property="og:type" content="website">
    <meta property="og:locale" content="ar_AR">
    <meta property="og:title" content="<?= htmlspecialchars($pageTitle, ENT_QUOTES, 'UTF-8') ?>">
    <meta property="og:description" content="<?= htmlspecialchars($pageDesc, ENT_QUOTES, 'UTF-8') ?>">

    <!-- الخطوط: IBM Plex Sans Arabic للنصوص العربية و Plus Jakarta Sans للشعار الإنجليزي -->
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">

    <link rel="stylesheet" href="style.css">
</head>
<body>
    <!-- ملمس الورق الطباعي الخفيف -->
    <svg class="paper-grain" aria-hidden="true" width="100%" height="100%">
        <filter id="print-paper-noise">
            <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch" />
        </filter>
        <rect width="100%" height="100%" filter="url(#print-paper-noise)" />
    </svg>

    <div class="page-wrapper">
        <!-- ترويسة المطبعة وحالة خدمة البوت -->
        <header class="masthead" id="site-masthead">
            <div class="brand">
                <span class="registration-mark" aria-hidden="true" title="علامة ضبط الطباعة">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                        <circle cx="12" cy="12" r="6.5"></circle>
                        <line x1="12" y1="2" x2="12" y2="22"></line>
                        <line x1="2" y1="12" x2="22" y2="12"></line>
                    </svg>
                </span>
                <div class="brand-titles">
                    <span class="brand-en" dir="ltr"><?= htmlspecialchars($config['brand_en'], ENT_QUOTES, 'UTF-8') ?></span>
                    <span class="brand-ar"><?= htmlspecialchars($config['brand_ar'], ENT_QUOTES, 'UTF-8') ?></span>
                </div>
            </div>

            <div class="service-meta" id="bot-service-status" role="status">
                <?php if ($config['bot_active']): ?>
                    <span class="status-led" aria-hidden="true"></span>
                    <span>خادم بوت واتساب: نشط</span>
                <?php else: ?>
                    <span>خادم بوت واتساب: قيد الصيانة</span>
                <?php endif; ?>
            </div>
        </header>

        <!-- البطاقة الرئيسية بتصميم مستوحى من فرخ الطباعة -->
        <main id="main-content">
            <section class="press-sheet" aria-labelledby="welcome-title">
                <!-- علامات القص الطباعية في الزوايا الأربع -->
                <span class="crop-mark crop-tl" aria-hidden="true"></span>
                <span class="crop-mark crop-tr" aria-hidden="true"></span>
                <span class="crop-mark crop-bl" aria-hidden="true"></span>
                <span class="crop-mark crop-br" aria-hidden="true"></span>

                <div class="sheet-header-row">
                    <span class="sheet-kicker">منصة الربط والخدمات الرقمية</span>
                    <div class="cmyk-bar" aria-hidden="true" title="CMYK">
                        <span class="cmyk-swatch c"></span>
                        <span class="cmyk-swatch m"></span>
                        <span class="cmyk-swatch y"></span>
                        <span class="cmyk-swatch k"></span>
                    </div>
                </div>

                <h1 class="hero-heading" id="welcome-title">الموقع الإلكتروني قيد الإنشاء</h1>

                <p class="hero-lead">
                    مرحباً بكم في الخادم الرسمي الخاص بـ <strong><?= htmlspecialchars($config['brand_ar'], ENT_QUOTES, 'UTF-8') ?> (<span class="en-inline" dir="ltr"><?= htmlspecialchars($config['brand_en'], ENT_QUOTES, 'UTF-8') ?></span>)</strong>.
                    هذا الرابط مخصّص لتشغيل وربط <strong>نظام بوت واتساب</strong> الخاص بالمطبعة لخدمة العملاء واستقبال طلبات الطباعة آلياً، بينما يجري العمل حالياً على تطوير وإطلاق موقعنا الإلكتروني الكامل قريباً.
                </p>

                <div class="spec-strip">
                    <div class="spec-item">
                        <div class="spec-label">
                            <svg class="spec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
                            </svg>
                            <span>نظام بوت واتساب المطبعة</span>
                        </div>
                        <p class="spec-desc">
                            يعمل هذا الخادم كحلقة وصل آلية لمعالجة الرسائل، الرد الفوري على الاستفسارات، ومتابعة حالة أوامر الطباعة عبر واتساب.
                        </p>
                    </div>

                    <div class="spec-item">
                        <div class="spec-label">
                            <svg class="spec-icon icon-ink" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <polyline points="6 9 6 2 18 2 18 9"></polyline>
                                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                                <rect x="6" y="14" width="12" height="8"></rect>
                            </svg>
                            <span>البوابة الإلكترونية قريباً</span>
                        </div>
                        <p class="spec-desc">
                            نجهز حالياً واجهة متكاملة لاستعراض منتجات وخدمات الطباعة وطلب عروض الأسعار مباشرة عبر المتصفح.
                        </p>
                    </div>
                </div>

                <div class="action-row">
                    <?php if ($hasWhatsapp): ?>
                        <a
                            href="<?= htmlspecialchars($whatsappUrl, ENT_QUOTES, 'UTF-8') ?>"
                            class="btn-whatsapp"
                            id="whatsapp-cta-btn"
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
                            </svg>
                            <span>تواصل مع بوت مطبعة New Track عبر واتساب</span>
                        </a>
                    <?php else: ?>
                        <button
                            type="button"
                            class="btn-whatsapp"
                            id="whatsapp-cta-btn"
                            aria-controls="whatsapp-config-hint"
                            aria-expanded="false"
                        >
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
                            </svg>
                            <span>تواصل عبر واتساب المطبعة</span>
                        </button>
                    <?php endif; ?>

                    <span class="server-note">للاستفسارات وطلبات الطباعة، نسعد بخدمتكم عبر واتساب</span>
                </div>

                <?php if (!$hasWhatsapp): ?>
                    <div class="config-toast" id="whatsapp-config-hint" role="region" aria-live="polite">
                        للتواصل المباشر، يرجى مراسلة الرقم الرسمي لمطبعة <strong>New Track</strong> على واتساب
                        (لتفعيل التحويل المباشر في هذا الزر، أضف رقم الواتساب في متغير <code dir="ltr">whatsapp_number</code> أعلى ملف <code dir="ltr">index.php</code>).
                    </div>
                    <script>
                        (function () {
                            var btn = document.getElementById('whatsapp-cta-btn');
                            var hint = document.getElementById('whatsapp-config-hint');
                            if (btn && hint) {
                                btn.addEventListener('click', function () {
                                    var isShown = hint.classList.toggle('is-visible');
                                    btn.setAttribute('aria-expanded', isShown ? 'true' : 'false');
                                });
                            }
                        })();
                    </script>
                <?php endif; ?>
            </section>
        </main>

        <!-- التذييل -->
        <footer class="colophon" id="site-footer">
            <span>© <?= htmlspecialchars($currentYear, ENT_QUOTES, 'UTF-8') ?> <?= htmlspecialchars($config['brand_ar'], ENT_QUOTES, 'UTF-8') ?> — جميع الحقوق محفوظة</span>
            <span class="colophon-en" dir="ltr"><?= htmlspecialchars($config['brand_en'] . ' ' . $config['brand_subtitle'], ENT_QUOTES, 'UTF-8') ?> · WhatsApp Bot Service</span>
        </footer>
    </div>
</body>
</html>
