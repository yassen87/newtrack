'use strict';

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
  1: 'جديد (قيد المراجعة)',
  2: 'قيد التنفيذ والطباعة',
  3: 'مكتمل وجاهز للتسليم ✅',
  4: 'تم التسليم ✅',
};

const ITEM_STATUSES = {
  1: '⏳ قيد الانتظار (لم تبدأ الطباعة بعد)',
  2: '🖨️ جاري الطباعة حالياً',
  3: '✅ تم الانتهاء من الطباعة',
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
    return { asksOrderStatus: false, asksStatement: false };
  }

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

  return { asksOrderStatus, asksStatement };
}

/* =========================================================================
 * Welcome Message (ترحيب فقط بدون ذكر قدرات أو قوائم البوت)
 * ========================================================================= */
function buildWelcomeReply(client) {
  return [
    `مرحباً أ/ *${client.display_name}* في *مطبعة نيو تراك (New Track)* 🖨️`,
    'تم استلام رسالتكم بنجاح، وسيتواصل معكم أحد ممثلي خدمة العملاء للرد عليكم في أقرب وقت ممكن. 🌟',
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

async function buildOrderStatusReply(client) {
  const db = getPool();
  if (!db) return null;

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
        .map((o) => `• أمر شغل *#${o.id}* (${formatDateOnly(o.created_at)}) — تم التسليم ✅`)
        .join('\n');

      return [
        `مرحباً أ/ *${client.display_name}* 🖨️`,
        'لا توجد أوامر شغل قيد الطباعة أو الانتظار حالياً، وجميع أوامركم السابقة تم الانتهاء منها وتسليمها:',
        '━━━━━━━━━━━━━━━━━━',
        recentList,
        '━━━━━━━━━━━━━━━━━━',
        'وسيتواصل معكم أحد ممثلي خدمة العملاء في أقرب وقت لأي استفسار إضافي. 🌟',
      ].join('\n');
    }

    return [
      `مرحباً أ/ *${client.display_name}* 🖨️`,
      'لا توجد أوامر شغل مسجلة قيد التنفيذ حالياً على حسابكم.',
      'وسيتواصل معكم أحد ممثلي خدمة العملاء للرد عليكم في أقرب وقت. 🌟',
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
    `مرحباً أ/ *${client.display_name}* 🖨️`,
    'فيما يلي حالة أوامر الشغل والأصناف الحالية الخاصة بكم في *مطبعة نيو تراك*:',
  ];

  for (const order of activeOrders) {
    const orderItems = itemsByOrder[order.id] || [];
    const totalCount = orderItems.length;
    const finishedCount = orderItems.filter((i) => Number(i.status) >= 3).length;
    const printingCount = orderItems.filter((i) => Number(i.status) === 2).length;

    lines.push('━━━━━━━━━━━━━━━━━━');
    lines.push(`📋 *أمر شغل رقم #${order.id}* (${formatDateOnly(order.created_at)})`);
    lines.push(`📌 *الحالة العامة:* ${ORDER_STATUSES[Number(order.status)] || '-'}`);
    if (totalCount > 0) {
      lines.push(`📊 *التقدم:* تم الانتهاء من ${finishedCount} من أصل ${totalCount} أصناف` + (printingCount > 0 ? ` (وجاري طباعة ${printingCount})` : ''));
    }

    for (const item of orderItems) {
      const pt = PRINT_TYPES[Number(item.print_type)] || '-';
      const st = ITEM_STATUSES[Number(item.status)] || 'قيد المتابعة';
      const mat = item.material_title || '-';
      lines.push(
        `  🔹 *${item.title || 'صنف'}* (${pt} — ${mat} | ${formatNum(item.height)}×${formatNum(item.width)} × عدد ${formatNum(item.quantity)})\n` +
          `      الحالة: *${st}*`
      );
    }
  }

  lines.push('━━━━━━━━━━━━━━━━━━');
  lines.push('نسعد دائماً بخدمتكم في *مطبعة نيو تراك* 🌟');

  return lines.join('\n');
}

/* =========================================================================
 * Account Statement Query + PDF Generation via Chromium
 * ========================================================================= */
async function fetchStatementRows(client) {
  const db = getPool();
  if (!db) return [];

  const [orderItemRows] = await db.query(
    `SELECT oi.created_at, oi.order_id, oi.title, oi.print_type, m.title AS material_title,
            oi.height, oi.width, oi.size, oi.quantity, oi.total_quantity, oi.price, oi.total,
            NULL AS amount
     FROM order_items oi
     INNER JOIN orders o ON o.id = oi.order_id
     LEFT JOIN materials m ON m.id = oi.material_id
     WHERE o.user_id = ?`,
    [client.id]
  );

  const [financeRows] = await db.query(
    `SELECT created_at, NULL AS order_id, title, NULL AS print_type, NULL AS material_title,
            NULL AS height, NULL AS width, NULL AS size, NULL AS quantity, NULL AS total_quantity,
            NULL AS price, NULL AS total, amount
     FROM finance_records
     WHERE user_id = ?`,
    [client.id]
  );

  const combined = [...(orderItemRows || []), ...(financeRows || [])];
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

function renderStatementHtml(client, rows) {
  const todayStr = formatDateOnly(new Date());
  const fromDate = formatDateOnly(client.created_at);
  const balanceNum = Number(client.balance || 0);
  const balanceColor = balanceNum < 0 ? '#b91c1c' : '#15803d';

  const tableRowsHtml =
    rows.length > 0
      ? rows
          .map((r) => {
            const pt = r.print_type ? PRINT_TYPES[Number(r.print_type)] || '-' : '-';
            return `<tr>
              <td>${escapeHtml(formatDateOnly(r.created_at))}</td>
              <td>${r.order_id ? '#' + escapeHtml(r.order_id) : '-'}</td>
              <td>${escapeHtml(r.title || '-')}</td>
              <td>${escapeHtml(pt)}</td>
              <td>${escapeHtml(r.material_title || '-')}</td>
              <td>${r.height != null ? escapeHtml(formatNum(r.height)) : '-'}</td>
              <td>${r.width != null ? escapeHtml(formatNum(r.width)) : '-'}</td>
              <td>${r.quantity != null ? escapeHtml(formatNum(r.quantity)) : '-'}</td>
              <td>${r.price != null ? escapeHtml(formatMoney(r.price)) : '-'}</td>
              <td>${r.total != null ? '<strong>' + escapeHtml(formatMoney(r.total)) + '</strong>' : '-'}</td>
              <td style="color:#15803d;font-weight:bold;">${r.amount != null ? escapeHtml(formatMoney(r.amount)) : '-'}</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="11" style="text-align:center;padding:18px;color:#64748b;">لا توجد حركات مسجلة على الحساب حتى الآن</td></tr>`;

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>كشف حساب عميل — ${escapeHtml(client.display_name)}</title>
  <style>
    body {
      font-family: 'DejaVu Sans', 'Segoe UI', Tahoma, Arial, sans-serif;
      direction: rtl;
      text-align: right;
      font-size: 11px;
      color: #1e293b;
      margin: 0;
      padding: 18px;
    }
    .header {
      background: #1e3a5f;
      color: #fff;
      padding: 14px 18px;
      border-radius: 6px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 { margin: 0 0 4px 0; font-size: 18px; }
    .header small { color: #cbd5e1; font-size: 11px; }
    .info-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 14px;
    }
    .info-table th, .info-table td {
      border: 1px solid #cbd5e1;
      padding: 7px 10px;
    }
    .info-table th {
      background: #f1f5f9;
      width: 22%;
      color: #334155;
    }
    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10px;
    }
    .data-table th {
      background: #1e3a5f;
      color: #fff;
      padding: 7px 5px;
      border: 1px solid #1e3a5f;
      text-align: center;
    }
    .data-table td {
      padding: 6px 5px;
      border: 1px solid #cbd5e1;
      text-align: center;
    }
    .data-table tbody tr:nth-child(even) { background: #f8fafc; }
    footer {
      margin-top: 20px;
      padding-top: 8px;
      border-top: 1px solid #cbd5e1;
      text-align: center;
      font-size: 10px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>كشف حساب عميل — مطبعة نيو تراك (New Track)</h1>
      <small>تقرير تفصيلي بالطلبات والدفعات والرصيد الحالي</small>
    </div>
    <div style="text-align:left;">
      <strong>تاريخ الإصدار:</strong> ${escapeHtml(todayStr)}
    </div>
  </div>

  <table class="info-table">
    <tbody>
      <tr>
        <th>اسم العميل</th>
        <td><strong>${escapeHtml(client.display_name)}</strong></td>
        <th>رقم الهاتف</th>
        <td dir="ltr" style="text-align:right;">${escapeHtml(client.phone || client.whatsapp || '-')}</td>
      </tr>
      <tr>
        <th>رصيد العميل الحالي</th>
        <td style="font-size:13px;font-weight:bold;color:${balanceColor};">${escapeHtml(formatMoney(balanceNum))} ج.م</td>
        <th>فترة التقرير</th>
        <td>من ${escapeHtml(fromDate)} إلى ${escapeHtml(todayStr)}</td>
      </tr>
    </tbody>
  </table>

  <table class="data-table">
    <thead>
      <tr>
        <th>التاريخ</th>
        <th>رقم الأمر</th>
        <th>البيان</th>
        <th>نوع الطباعة</th>
        <th>الخامة</th>
        <th>الارتفاع</th>
        <th>العرض</th>
        <th>الكمية</th>
        <th>سعر المتر</th>
        <th>القيمة الإجمالية</th>
        <th>مبلغ الدفعة</th>
      </tr>
    </thead>
    <tbody>
      ${tableRowsHtml}
    </tbody>
  </table>

  <footer>
    مطبعة نيو تراك (New Track) — تم إصدار هذا الكشف آلياً بتاريخ ${escapeHtml(todayStr)}
  </footer>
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
      margin: { top: '12mm', right: '10mm', bottom: '12mm', left: '10mm' },
    });
    return Buffer.from(pdfBuffer).toString('base64');
  } finally {
    await page.close().catch(() => {});
  }
}

function buildStatementCaption(client) {
  const todayStr = formatDateOnly(new Date());
  return [
    '🖨️ *مطبعة نيو تراك (New Track)*',
    `مرحباً أ/ *${client.display_name}*`,
    'مرفق لسيادتكم كشف الحساب التفصيلي بصيغة PDF 📄',
    `• الرصيد الحالي: *${formatMoney(client.balance)} ج.م*`,
    `• تاريخ إصدار الكشف: ${todayStr}`,
  ].join('\n');
}

function buildStatementTextFallback(client, rows) {
  const recent = rows.slice(0, 12);
  const lines = [
    '🖨️ *مطبعة نيو تراك (New Track) — كشف حساب*',
    `العميل: *${client.display_name}*`,
    `• الرصيد الحالي: *${formatMoney(client.balance)} ج.م*`,
    '━━━━━━━━━━━━━━━━━━',
    '*أحدث الحركات:*',
  ];

  for (const r of recent) {
    if (r.amount != null) {
      lines.push(`• ${formatDateOnly(r.created_at)} | دفعة: ${r.title || '-'} — *+${formatMoney(r.amount)} ج.م*`);
    } else {
      lines.push(`• ${formatDateOnly(r.created_at)} | أمر #${r.order_id}: ${r.title || '-'} — *${formatMoney(r.total)} ج.م*`);
    }
  }

  lines.push('━━━━━━━━━━━━━━━━━━');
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
