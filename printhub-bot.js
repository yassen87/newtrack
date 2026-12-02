'use strict';

const fs = require('fs');
const path = require('path');
const dns = require('dns');
const mysql = require('mysql2/promise');

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const PRINT_TYPES = {
  1: 'ان دور',
  2: 'اوت دور',
  3: 'كاتر',
  4: '5 متر',
  5: 'تشغيل خارجي',
  6: 'طباعة UV',
  7: 'ليزر',
  8: 'رولاند',
};

const ORDER_STATUSES = {
  1: 'جديد',
  2: 'قيد الطباعة',
  3: 'مكتمل وجاهز للاستلام ✅',
  4: 'تم التسليم ✅',
};

const ITEM_STATUSES = {
  1: '⏳ انتظار',
  2: '🖨️ جاري الطباعة',
  3: '✅ منتهي',
};

let pool = null;

function isDbConfigured() {
  return Boolean(process.env.DB_HOST && process.env.DB_DATABASE && process.env.DB_USERNAME);
}

function getPool() {
  if (!isDbConfigured()) return null;
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || '3306', 10),
      database: process.env.DB_DATABASE,
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD || '',
      family: 4,
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 0,
      connectTimeout: 8000,
      charset: 'utf8mb4',
    });
  }
  return pool;
}

async function checkDbStatus() {
  if (!isDbConfigured()) {
    return { configured: false, connected: false, error: 'بيانات قاعدة البيانات (DB_HOST / DB_USERNAME / DB_DATABASE) غير مضبوطة في .env' };
  }
  try {
    const db = getPool();
    await db.query('SELECT 1');
    return { configured: true, connected: true, error: null };
  } catch (err) {
    return { configured: true, connected: false, error: err.message };
  }
}

/* =========================================================================
 * Phone Matching & Client Lookup
 * ========================================================================= */
function extractLast10Digits(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length < 8) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

async function findRegisteredClient(rawPhone) {
  const db = getPool();
  if (!db) return null;

  const last10 = extractLast10Digits(rawPhone);
  if (!last10) return null;

  const cleanSqlExpr = (col) =>
    `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${col}, ''), '+', ''), ' ', ''), '-', ''), '(', ''), ')', '')`;

  const [rows] = await db.query(
    `SELECT id, first_name, last_name, full_name, phone, whatsapp, balance, created_at
     FROM users
     WHERE deleted_at IS NULL
       AND (
         RIGHT(${cleanSqlExpr('whatsapp')}, 10) = ?
         OR RIGHT(${cleanSqlExpr('phone')}, 10) = ?
       )
     LIMIT 1`,
    [last10, last10]
  );

  if (!rows || rows.length === 0) return null;
  const user = rows[0];
  user.display_name =
    (user.full_name && String(user.full_name).trim()) ||
    `${user.first_name || ''} ${user.last_name || ''}`.trim() ||
    'عميلنا العزيز';

  return user;
}

/* =========================================================================
 * Natural Arabic / Egyptian Dialect Intent Detection
 * (بدون قوائم — يكتشف سؤال العميل الطبيعي تلقائياً)
 * ========================================================================= */
function normalizeArabic(text) {
  return String(text || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // حذف التشكيل والتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function detectIntents(rawText) {
  const text = normalizeArabic(rawText);
  if (!text) {
    return { asksOrderStatus: false, asksStatement: false, isSalam: false, isGreeting: false };
  }

  const salamKeywords = [
    'سلام عليكم',
    'السلام عليكم',
    'سلامو عليكو',
    'سلام عليكو',
    'السلامو عليكم',
    'سلامو عليكم',
  ];

  const greetingKeywords = [
    'صباح الخير',
    'صباح النور',
    'صباح الورد',
    'مساء الخير',
    'مساء النور',
    'مساء الورد',
    'مسا الخير',
    'ازيك',
    'عامل ايه',
    'عاملين ايه',
    'اخبارك',
    'اهلا',
    'مرحبا',
    'هاي',
    'الو',
    'hello',
    'hi',
  ];

  const orderStatusKeywords = [
    'خلصت',
    'خلص',
    'خلصان',
    'خلصوا',
    'خلصو',
    'انتهي',
    'انتهت',
    'جهزت',
    'جهز',
    'جاهز',
    'جاهزه',
    'جاهزين',
    'الشغل',
    'شغلي',
    'شغلانه',
    'الشغلانه',
    'شغلانتي',
    'اوامر الشغل',
    'امر الشغل',
    'اوامر شغل',
    'امر شغل',
    'اوامير',
    'اوامر',
    'طلبي',
    'طلباتي',
    'الطلب',
    'الطلبات',
    'وصل لفين',
    'وصلت لفين',
    'وصلتو لفين',
    'وصلتوا لفين',
    'اخبار الشغل',
    'اخبار الطلب',
    'فين الشغل',
    'فين الطلب',
    'حاله الشغل',
    'حاله الطلب',
    'حاله المشروع',
    'حاله الطباعه',
    'حالته ايه',
    'اطبع',
    'اتطبع',
    'انطبع',
    'مطبوع',
    'بيطبع',
    'بتطبع',
    'في الطباعه',
    'جاري الطباعه',
    'استلم',
    'الاستلام',
    'ميعاد الاستلام',
    'order',
    'orders',
    'status',
    'ready',
    'printing',
  ];

  const statementKeywords = [
    'كشف حساب',
    'كشف الحساب',
    'كشف',
    'حسابي',
    'الحساب',
    'حسابنا',
    'حساباتي',
    'الحسابات',
    'رصيدي',
    'الرصيد',
    'عليا كام',
    'علي كام',
    'عليه كام',
    'علينا كام',
    'ليا كام',
    'ليه كام',
    'المديونيه',
    'مديونيه',
    'المتبقي',
    'باقي كام',
    'الباقي',
    'فاتوره',
    'الفاتوره',
    'فواتير',
    'فواتيري',
    'balance',
    'statement',
    'account',
    'invoice',
  ];

  const asksOrderStatus = orderStatusKeywords.some((kw) => text.includes(kw));
  const asksStatement = statementKeywords.some((kw) => text.includes(kw));
  const isSalam = salamKeywords.some((kw) => text.includes(normalizeArabic(kw)));
  const isGreeting = isSalam || greetingKeywords.some((kw) => text.includes(normalizeArabic(kw)));

  return { asksOrderStatus, asksStatement, isSalam, isGreeting };
}

/* =========================================================================
 * Welcome Message (ترحيب بشري طبيعي بدون ذكر قدرات أو قوائم البوت)
 * ========================================================================= */
function buildWelcomeReply(client, { isSalam = false } = {}) {
  if (isSalam) {
    return [
      `وعليكم السلام ورحمة الله وبركاته أ/ *${client.display_name}* 🌸`,
      'أهلاً بك في *مطبعة نيو تراك*، سيرد عليك أحد ممثلي خدمة العملاء حالاً.',
    ].join('\n');
  }

  return [
    `أهلاً أ/ *${client.display_name}* في *مطبعة نيو تراك* 🖨️`,
    'تم استلام رسالتك، وسيرد عليك أحد ممثلي خدمة العملاء في أقرب وقت.',
  ].join('\n');
}

/* =========================================================================
 * Order Status Query & Formatter
 * ========================================================================= */
function formatNum(val) {
  const n = Number(val || 0);
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

function formatMoney(val) {
  return Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDateOnly(val) {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val).slice(0, 10);
  return d.toISOString().slice(0, 10);
}

async function buildOrderStatusReply(client, { isSalam = false } = {}) {
  const db = getPool();
  if (!db) return null;

  const greetingHeader = isSalam
    ? `وعليكم السلام ورحمة الله وبركاته أ/ *${client.display_name}* 🌸`
    : `🖨️ *مطبعة نيو تراك* — أهلاً أ/ *${client.display_name}*`;

  // جلب أوامر الشغل المفتوحة (غير المسلمة بعد)
  const [activeOrders] = await db.query(
    `SELECT id, total_price, discount, final_price, amount_paid, remaining_amount, status, created_at
     FROM orders
     WHERE user_id = ? AND status < 4
     ORDER BY id DESC
     LIMIT 8`,
    [client.id]
  );

  if (!activeOrders || activeOrders.length === 0) {
    // التحقق من آخر أمر تم تسليمه
    const [lastDelivered] = await db.query(
      `SELECT id, status, created_at
       FROM orders
       WHERE user_id = ? AND status = 4
       ORDER BY id DESC
       LIMIT 3`,
      [client.id]
    );

    if (lastDelivered && lastDelivered.length > 0) {
      const recentList = lastDelivered
        .map((o) => `• أمر *#${o.id}* (${formatDateOnly(o.created_at)}) — تم التسليم ✅`)
        .join('\n');

      return [
        greetingHeader,
        'لا توجد أوامر قيد الطباعة حالياً، وآخر أوامرك:',
        recentList,
      ].join('\n');
    }

    return [
      greetingHeader,
      'لا توجد أوامر شغل قيد التنفيذ حالياً، وسيرد عليك أحد ممثلي خدمة العملاء قريباً.',
    ].join('\n');
  }

  const orderIds = activeOrders.map((o) => o.id);
  const [items] = await db.query(
    `SELECT oi.id, oi.order_id, oi.serial_number, oi.title, oi.print_type,
            oi.height, oi.width, oi.quantity, oi.status, m.title AS material_title
     FROM order_items oi
     LEFT JOIN materials m ON m.id = oi.material_id
     WHERE oi.order_id IN (?)
     ORDER BY oi.order_id DESC, oi.serial_number ASC, oi.id ASC`,
    [orderIds]
  );

  const itemsByOrder = {};
  for (const it of items) {
    if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
    itemsByOrder[it.order_id].push(it);
  }

  const lines = [
    greetingHeader,
    'حالة أوامر الشغل الحالية:',
  ];

  for (const order of activeOrders) {
    const orderItems = itemsByOrder[order.id] || [];
    const totalCount = orderItems.length;
    const finishedCount = orderItems.filter((i) => Number(i.status) >= 3).length;

    lines.push(
      `\n📋 *أمر #${order.id}* (${ORDER_STATUSES[Number(order.status)] || '-'}` +
        (totalCount > 0 ? ` — منجز ${finishedCount}/${totalCount}` : '') +
        ')'
    );

    for (const item of orderItems) {
      const pt = PRINT_TYPES[Number(item.print_type)] || '-';
      const st = ITEM_STATUSES[Number(item.status)] || 'قيد المتابعة';
      lines.push(`• *${item.title || 'صنف'}* (${pt} × ${formatNum(item.quantity)}) — ${st}`);
    }
  }

  return lines.join('\n');
}

/* =========================================================================
 * Account Statement Query + PDF Generation via Chromium
 * ========================================================================= */
async function fetchStatementRows(client) {
  const db = getPool();
  if (!db) return [];

  const [orderRows] = await db.query(
    `SELECT o.created_at, o.id AS order_id,
            (SELECT GROUP_CONCAT(oi.title SEPARATOR ' ، ') FROM order_items oi WHERE oi.order_id = o.id) AS title,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count,
            o.final_price AS total,
            NULL AS amount
     FROM orders o
     WHERE o.user_id = ?`,
    [client.id]
  );

  const [financeRows] = await db.query(
    `SELECT created_at, NULL AS order_id, title, NULL AS items_count,
            NULL AS total, amount
     FROM finance_records
     WHERE user_id = ?`,
    [client.id]
  );

  const combined = [...(orderRows || []), ...(financeRows || [])];
  combined.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return combined;
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getLogoDataUri() {
  try {
    const logoPath = path.join(__dirname, 'assets', 'logopdf.jpg');
    if (fs.existsSync(logoPath)) {
      const b64 = fs.readFileSync(logoPath).toString('base64');
      return `data:image/jpeg;base64,${b64}`;
    }
  } catch (_) {}
  return '';
}

function formatDateTimeFull(val) {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function renderStatementHtml(client, rows) {
  const now = new Date();
  const todayStr = formatDateOnly(now);

  let ordersTotal = 0;
  let paymentsTotal = 0;

  const tableRowsHtml =
    rows.length > 0
      ? rows
          .map((r) => {
            if (r.order_id) {
              const ordTotal = Number(r.total || 0);
              ordersTotal += ordTotal;
              const itemsTitle = r.title ? ` — ${r.title}` : '';
              return `<tr>
                <td>${escapeHtml(formatDateOnly(r.created_at))}</td>
                <td>#${escapeHtml(r.order_id)}</td>
                <td class="text-right">أمر شغل #${escapeHtml(r.order_id)}${escapeHtml(itemsTitle)}</td>
                <td>${escapeHtml(r.items_count || 0)}</td>
                <td>${escapeHtml(formatMoney(ordTotal))} ج.م</td>
                <td>-</td>
              </tr>`;
            }

            const payVal = Number(r.amount || 0);
            paymentsTotal += payVal;
            return `<tr>
              <td>${escapeHtml(formatDateOnly(r.created_at))}</td>
              <td>دفعة / خصم</td>
              <td class="text-right">${escapeHtml(r.title || 'دفعة مالية')}</td>
              <td>-</td>
              <td>-</td>
              <td style="color:#15803d;font-weight:bold;">${escapeHtml(formatMoney(payVal))} ج.م</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="6" style="text-align:center;padding:14px;color:#777;">لا توجد حركات مسجلة</td></tr>`;

  const balanceNum = Number(client.balance || 0);
  const debtNum = balanceNum < 0 ? Math.abs(balanceNum) : 0;

  const customData = [
    ['اسم العميل', client.display_name || '-'],
    ['رقم تيلفون العميل', client.phone || client.whatsapp || '-'],
    ['رصيد العميل الحالي', `${formatMoney(balanceNum)} ج.م`],
    ['الفترة', `${formatDateOnly(client.created_at)} إلى ${todayStr}`],
  ];

  const clientInfoRowsHtml = customData
    .map(([key, value]) => `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>كشف حساب - ${escapeHtml(client.display_name || '')}</title>
  <style>
    @page { size: A4; margin: 0; }
    * { box-sizing: border-box; }
    body {
      font-family: 'DejaVu Sans', 'Segoe UI', Tahoma, sans-serif;
      direction: rtl;
      text-align: right;
      font-size: 11.5px;
      color: #231f20;
      margin: 0;
      padding: 0;
      min-height: 297mm;
      display: flex;
      flex-direction: column;
      background: #ffffff;
    }
    .nt-header { direction: ltr; width: 100%; }
    .nt-top-bar { background: #cc1e25; height: 22px; width: 100%; }
    .nt-header-row { display: flex; align-items: stretch; width: 100%; }
    .nt-brand-box {
      width: 44%;
      background: #cc1e25;
      color: #fff;
      padding: 10px 20px 14px;
      text-align: center;
      border-bottom: 5px solid #939598;
      border-right: 6px solid #939598;
      border-bottom-right-radius: 42px;
    }
    .nt-brand-name { font-size: 24px; font-weight: 800; letter-spacing: 1.5px; }
    .nt-brand-sub { font-size: 10.5px; margin-top: 2px; }
    .nt-title-box {
      flex: 1;
      padding: 14px 24px 10px;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      border-bottom: 1px solid #ececec;
    }
    .nt-title-en { font-size: 20px; color: #cc1e25; font-weight: 700; text-align: left; }
    .nt-title-ar { font-size: 12px; color: #666; direction: rtl; text-align: right; margin-top: 3px; }
    main { flex: 1; padding: 18px 28px 20px; }
    .section-title {
      font-size: 13px;
      font-weight: bold;
      color: #cc1e25;
      margin: 10px 0 6px;
      border-bottom: 1.5px solid #cc1e25;
      padding-bottom: 3px;
    }
    table.info-table { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 11px; }
    table.info-table th {
      background: #f4f4f5; border: 1px solid #d4d4d8; padding: 6px 8px; width: 24%; text-align: right;
    }
    table.info-table td { border: 1px solid #d4d4d8; padding: 6px 8px; text-align: right; }
    table.data-table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 10.5px; }
    table.data-table thead th {
      background: #cc1e25; color: #fff; border: 1px solid #b51920; padding: 7px 5px; text-align: center;
    }
    table.data-table tbody td { border: 1px solid #d4d4d8; padding: 6px 5px; text-align: center; }
    table.data-table tbody tr:nth-child(even) { background: #fafafa; }
    .text-right { text-align: right !important; }
    .total-strip { width: 100%; border-collapse: collapse; margin-top: 14px; }
    .total-strip td { padding: 9px 14px; border: 1.5px solid #d4d4d8; font-weight: bold; font-size: 13px; }
    .total-strip .lbl { background: #f8fafc; color: #334155; width: 55%; text-align: right; }
    .total-strip .val { color: #cc1e25; font-size: 16px; text-align: center; }
    .debt-banner {
      margin-top: 14px;
      border: 3px solid #cc1e25;
      background: #fef2f2;
      color: #b91c1c;
      padding: 14px 18px;
      text-align: center;
    }
    .debt-banner-label { font-size: 14px; font-weight: bold; margin-bottom: 4px; }
    .debt-banner-val { font-size: 24px; font-weight: bold; }
    .nt-footer { direction: ltr; width: 100%; margin-top: auto; }
    .nt-footer-inner {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      padding: 8px 28px 10px;
    }
    .nt-contact { font-size: 10px; color: #333; line-height: 1.65; }
    .nt-contact-title { color: #cc1e25; font-weight: 700; font-size: 11px; }
    .nt-sig { font-size: 22px; font-style: italic; font-weight: 700; color: #cc1e25; }
    .nt-gray-bar { background: #939598; height: 3px; width: 100%; }
    .nt-bottom-bar { background: #cc1e25; height: 22px; width: 100%; }
  </style>
</head>
<body>
  <div class="nt-header">
    <div class="nt-top-bar"></div>
    <div class="nt-header-row">
      <div class="nt-brand-box">
        <div class="nt-brand-name">NEW TRACK</div>
        <div class="nt-brand-sub">print solution</div>
        <div class="nt-brand-sub">In door - Out door</div>
      </div>
      <div class="nt-title-box">
        <div class="nt-title-en">statements</div>
        <div class="nt-title-ar">كشف حساب العميل — ${escapeHtml(client.display_name || '')}</div>
      </div>
    </div>
  </div>

  <main>
    <div class="section-title">بيانات العميل</div>
    <table class="info-table">
      <tbody>${clientInfoRowsHtml}</tbody>
    </table>

    <div class="section-title">ملخص الحركات وأوامر الشغل</div>
    <table class="data-table">
      <thead>
        <tr>
          <th>التاريخ</th>
          <th>رقم الأمر / النوع</th>
          <th>البيان / عنوان أمر الشغل</th>
          <th>عدد الأصناف</th>
          <th>إجمالي أمر الشغل</th>
          <th>مبلغ الدفعة</th>
        </tr>
      </thead>
      <tbody>${tableRowsHtml}</tbody>
    </table>

    <table class="total-strip">
      <tr>
        <td class="lbl">إجمالي أوامر الشغل</td>
        <td class="val">${escapeHtml(formatMoney(ordersTotal))} ج.م</td>
      </tr>
      ${paymentsTotal > 0 ? `<tr><td class="lbl">إجمالي الدفعات / الخصومات</td><td class="val" style="color:#15803d;">${escapeHtml(formatMoney(paymentsTotal))} ج.م</td></tr>` : ''}
    </table>

    ${debtNum > 0 ? `<div class="debt-banner"><div class="debt-banner-label">إجمالي المديونية المستحقة على العميل</div><div class="debt-banner-val">${escapeHtml(formatMoney(debtNum))} ج.م</div></div>` : ''}
  </main>

  <div class="nt-footer">
    <div class="nt-footer-inner">
      <div class="nt-contact">
        <div class="nt-contact-title">contact us</div>
        <div>01005316168 - 01003090208</div>
        <div><span style="color:#cc1e25;">&#9679;</span> 4 masjed elrahman st, gisr elsuez</div>
        <div><span style="color:#cc1e25;">&#9993;</span> newtrack2018@gmail.com</div>
      </div>
      <div class="nt-sig">New Track</div>
    </div>
    <div class="nt-gray-bar"></div>
    <div class="nt-bottom-bar"></div>
  </div>
</body>
</html>`;
}

async function generateStatementPdfBase64(pupBrowser, client, rows) {
  if (!pupBrowser || !pupBrowser.isConnected()) {
    throw new Error('المتصفح غير متصل لتوليد ملف الـ PDF');
  }

  const page = await pupBrowser.newPage();
  try {
    const html = renderStatementHtml(client, rows);
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
    });
    return Buffer.from(pdfBuffer).toString('base64');
  } finally {
    await page.close().catch(() => {});
  }
}

function buildStatementCaption(client, { isSalam = false } = {}) {
  return [
    isSalam
      ? `وعليكم السلام ورحمة الله وبركاته أ/ *${client.display_name}* 🌸`
      : `🖨️ *مطبعة نيو تراك* — أهلاً أ/ *${client.display_name}*`,
    `مرفق كشف الحساب PDF 📄 | الرصيد: *${formatMoney(client.balance)} ج.م*`,
  ].join('\n');
}

function buildStatementTextFallback(client, rows) {
  const recent = rows.slice(0, 10);
  const lines = [
    `🖨️ *مطبعة نيو تراك* — كشف حساب أ/ *${client.display_name}*`,
    `الرصيد الحالي: *${formatMoney(client.balance)} ج.م*`,
  ];

  for (const r of recent) {
    if (r.amount != null) {
      lines.push(`• ${formatDateOnly(r.created_at)} | دفعة: *+${formatMoney(r.amount)} ج.م*`);
    } else {
      lines.push(`• ${formatDateOnly(r.created_at)} | أمر #${r.order_id} (${r.title || '-'}) — *${formatMoney(r.total)} ج.م*`);
    }
  }

  return lines.join('\n');
}

module.exports = {
  isDbConfigured,
  checkDbStatus,
  findRegisteredClient,
  detectIntents,
  buildWelcomeReply,
  buildOrderStatusReply,
  fetchStatementRows,
  generateStatementPdfBase64,
  buildStatementCaption,
  buildStatementTextFallback,
};
