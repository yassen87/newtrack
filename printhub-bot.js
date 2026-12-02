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
  1: 'لسه مخلصش',
  2: 'قيد الطباعة',
  3: 'جاهز للاستلام ✅',
  4: 'تم التسليم ✅',
};

const ITEM_STATUSES = {
  1: '⏳ لسه مخلصش',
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

  const [orders] = await db.query(
    `SELECT id, final_price, created_at
     FROM orders
     WHERE user_id = ?`,
    [client.id]
  );

  const orderIds = (orders || []).map((o) => o.id);
  const itemsByOrder = {};
  if (orderIds.length > 0) {
    const [orderItems] = await db.query(
      `SELECT oi.id, oi.order_id, oi.serial_number, oi.title, oi.print_type,
              oi.height, oi.width, oi.size, oi.quantity, oi.total_quantity,
              oi.price, oi.total, m.title AS material_title
       FROM order_items oi
       LEFT JOIN materials m ON m.id = oi.material_id
       WHERE oi.order_id IN (?)
       ORDER BY oi.serial_number ASC, oi.id ASC`,
      [orderIds]
    );
    for (const it of orderItems || []) {
      if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
      itemsByOrder[it.order_id].push(it);
    }
  }

  const [financeRows] = await db.query(
    `SELECT id, type, title, amount, payment_method, created_at
     FROM finance_records
     WHERE user_id = ?`,
    [client.id]
  );

  const entries = [];
  for (const o of orders || []) {
    const total = Number(o.final_price || 0);
    entries.push({
      kind: 'order',
      id: o.id,
      order_id: o.id,
      sort_ts: o.created_at ? new Date(o.created_at).getTime() : 0,
      sort_tie: 1,
      created_at: o.created_at,
      total,
      delta: -total,
      items: itemsByOrder[o.id] || [],
      title: (itemsByOrder[o.id] || []).map((i) => i.title).filter(Boolean).join(' ، '),
      amount: null,
    });
  }

  const pmLabels = { 1: 'نقدي', 2: 'فودافون كاش', 3: 'انستا بي', 4: 'خصم' };
  for (const f of financeRows || []) {
    const amt = Number(f.amount || 0);
    const isIncome = Number(f.type) === 1;
    entries.push({
      kind: 'finance',
      id: f.id,
      order_id: null,
      sort_ts: f.created_at ? new Date(f.created_at).getTime() : 0,
      sort_tie: 2,
      created_at: f.created_at,
      is_income: isIncome,
      title: f.title || (isIncome ? 'دفعة مالية' : 'مصروف'),
      payment_method_label: pmLabels[Number(f.payment_method)] || '-',
      amount: amt,
      total: null,
      delta: isIncome ? amt : -amt,
    });
  }

  entries.sort((a, b) => {
    if (b.sort_ts !== a.sort_ts) return b.sort_ts - a.sort_ts;
    if (b.sort_tie !== a.sort_tie) return b.sort_tie - a.sort_tie;
    return b.id - a.id;
  });

  // احتساب الرصيد بعد كل حركة رجوعاً من رصيد العميل الحالي
  let running = Number(client.balance || 0);
  for (const entry of entries) {
    entry.balance_after = running;
    running -= entry.delta;
  }

  return entries;
}

function formatBalanceMetaJs(bal) {
  const rounded = Math.round(Number(bal || 0) * 100) / 100;
  if (rounded < 0) {
    return { label: `عليه ${formatMoney(Math.abs(rounded))} ج.م`, color: '#111111' };
  }
  if (rounded > 0) {
    return { label: `ليه ${formatMoney(rounded)} ج.م`, color: '#15803d' };
  }
  return { label: 'خالص (0.00 ج.م)', color: '#111111' };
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

  const entriesHtml =
    rows.length > 0
      ? rows
          .map((e) => {
            const balMeta = formatBalanceMetaJs(e.balance_after);
            if (e.kind === 'order') {
              ordersTotal += Number(e.total || 0);
              const itemsRows =
                e.items && e.items.length > 0
                  ? e.items
                      .map((it, idx) => {
                        const pt = PRINT_TYPES[Number(it.print_type)] || '-';
                        return `<tr>
                          <td>${escapeHtml(it.serial_number || idx + 1)}</td>
                          <td class="text-right">${escapeHtml(it.title || '-')}</td>
                          <td>${escapeHtml(pt)}</td>
                          <td>${escapeHtml(it.material_title || '-')}</td>
                          <td>${escapeHtml(it.height ?? '-')}</td>
                          <td>${escapeHtml(it.width ?? '-')}</td>
                          <td>${escapeHtml(it.size ?? '-')}</td>
                          <td>${escapeHtml(it.quantity ?? '-')}</td>
                          <td>${escapeHtml(it.total_quantity ?? '-')}</td>
                          <td>${escapeHtml(formatMoney(it.price))}</td>
                          <td style="font-weight:bold;">${escapeHtml(formatMoney(it.total))}</td>
                        </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="11">لا توجد أصناف</td></tr>`;

              return `<div class="order-block">
                <table class="order-head-table">
                  <tr>
                    <td style="width:24%;color:#0f172a;">أمر شغل #${escapeHtml(e.id)}</td>
                    <td style="width:18%;color:#475569;text-align:center;">${escapeHtml(formatDateOnly(e.created_at))}</td>
                    <td style="width:26%;color:#0f172a;text-align:center;">الإجمالي: ${escapeHtml(formatMoney(e.total))} ج.م</td>
                    <td style="width:32%;text-align:left;color:${balMeta.color};">الرصيد بعد الأمر: ${escapeHtml(balMeta.label)}</td>
                  </tr>
                </table>
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>#</th><th>البيان</th><th>الطباعة</th><th>الخامة</th><th>الارتفاع</th>
                      <th>العرض</th><th>ط*ع</th><th>الكمية</th><th>إجمالي ك</th><th>سعر المتر</th><th>الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody>${itemsRows}</tbody>
                </table>
              </div>`;
            }

            if (e.is_income) paymentsTotal += Number(e.amount || 0);
            const sign = e.is_income ? '+' : '-';
            const finColor = e.is_income ? '#15803d' : '#111111';
            return `<table class="finance-strip ${e.is_income ? '' : 'expense'}">
              <tr>
                <td style="width:16%;font-weight:bold;color:${finColor};">${e.is_income ? 'دفعة / خصم' : 'مصروف'}</td>
                <td style="width:14%;color:#475569;text-align:center;">${escapeHtml(formatDateOnly(e.created_at))}</td>
                <td style="width:28%;">${escapeHtml(e.title)} (${escapeHtml(e.payment_method_label || '-')})</td>
                <td style="width:16%;font-weight:bold;text-align:center;color:${finColor};">${sign}${escapeHtml(formatMoney(e.amount))} ج.م</td>
                <td style="width:26%;font-weight:bold;text-align:left;color:${balMeta.color};">بعد الحركة: ${escapeHtml(balMeta.label)}</td>
              </tr>
            </table>`;
          })
          .join('')
      : `<p style="text-align:center;color:#777;padding:14px;">لا توجد حركات مسجلة</p>`;

  const balanceNum = Number(client.balance || 0);
  const currentBalMeta = formatBalanceMetaJs(balanceNum);
  const debtNum = balanceNum < 0 ? Math.abs(balanceNum) : 0;

  const customData = [
    ['اسم العميل', client.display_name || '-'],
    ['رقم تيلفون العميل', client.phone || client.whatsapp || '-'],
    ['الرصيد الحالي', currentBalMeta.label],
    ['الفترة', `${formatDateOnly(client.created_at)} إلى ${todayStr}`],
  ];

  const clientInfoRowsHtml = `<tr>
      <th>${escapeHtml(customData[0][0])}</th><td>${escapeHtml(customData[0][1])}</td>
      <th>${escapeHtml(customData[1][0])}</th><td>${escapeHtml(customData[1][1])}</td>
    </tr>
    <tr>
      <th>${escapeHtml(customData[2][0])}</th><td>${escapeHtml(customData[2][1])}</td>
      <th>${escapeHtml(customData[3][0])}</th><td>${escapeHtml(customData[3][1])}</td>
    </tr>`;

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
      font-size: 11px;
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
    main { flex: 1; padding: 14px 24px 18px; }
    .section-title {
      font-size: 12.5px;
      font-weight: bold;
      color: #111111;
      margin: 8px 0 6px;
      border-bottom: 1.5px solid #111111;
      padding-bottom: 3px;
    }
    table.info-table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 10px; }
    table.info-table th {
      background: #f3f4f6; color: #111111; border: 1px solid #d1d5db; padding: 5px 8px; width: 16%; text-align: right; font-weight: bold;
    }
    table.info-table td { border: 1px solid #d1d5db; padding: 5px 8px; width: 34%; text-align: right; font-weight: bold; color: #111111; }
    .order-block { margin: 10px 0; border: 1px solid #9ca3af; page-break-inside: avoid; }
    table.order-head-table { width: 100%; border-collapse: collapse; background: #f3f4f6; }
    table.order-head-table td { padding: 6px 8px; border-bottom: 1.5px solid #111111; font-size: 10px; font-weight: bold; color: #111111; }
    table.data-table { width: 100%; border-collapse: collapse; font-size: 9px; }
    table.data-table thead th {
      background: #111111; color: #fff; border: 1px solid #000000; padding: 5px 3px; text-align: center;
    }
    table.data-table tbody td { border: 1px solid #d1d5db; padding: 4.5px 3px; text-align: center; color: #111111; }
    table.data-table tbody tr:nth-child(even) { background: #f9fafb; }
    table.finance-strip {
      width: 100%; border-collapse: collapse; margin: 7px 0; border: 1px solid #86efac; border-right: 4px solid #16a34a; background: #f6fef9;
    }
    table.finance-strip.expense { border-color: #9ca3af; border-right-color: #111111; background: #f9fafb; }
    table.finance-strip td { padding: 6px 8px; font-size: 10px; color: #111111; }
    .text-right { text-align: right !important; }
    .total-strip { width: 100%; border-collapse: collapse; margin-top: 14px; }
    .total-strip td { padding: 8px 12px; border: 1px solid #9ca3af; font-weight: bold; font-size: 12.5px; }
    .total-strip .lbl { background: #f3f4f6; color: #111111; width: 55%; text-align: right; }
    .total-strip .val { color: #111111; font-size: 15px; text-align: center; }
    .debt-banner {
      margin-top: 12px;
      border: 2.5px solid #111111;
      background: #f3f4f6;
      color: #111111;
      padding: 12px 16px;
      text-align: center;
    }
    .debt-banner-label { font-size: 13.5px; font-weight: bold; margin-bottom: 4px; }
    .debt-banner-val { font-size: 22px; font-weight: bold; }
    .nt-footer { direction: ltr; width: 100%; margin-top: auto; }
    .nt-footer-inner {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      padding: 8px 24px 10px;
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

    <div class="section-title">تفاصيل أوامر الشغل والحركات المالية والرصيد بعد كل حركة</div>
    ${entriesHtml}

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
