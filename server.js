'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');

const PORT = parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '127.0.0.1';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'NewTrack@2026!Admin';
const API_KEY = process.env.API_KEY || 'nt_live_9f8d7e6c5b4a3210_printhub_secret';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PUBLIC_WHATSAPP = (process.env.WHATSAPP_NUMBER || '').replace(/\D+/g, '');

process.env.TZ = process.env.TZ || 'Africa/Cairo';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

/* =========================================================================
 * Logging & State
 * ========================================================================= */
const MAX_LOGS = 40;
const activityLogs = [];

function addLog(type, detail, to = '-', status = 'info') {
  const entry = {
    time: new Date().toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' }),
    isoTime: new Date().toISOString(),
    type,
    to,
    status,
    detail,
  };
  activityLogs.unshift(entry);
  if (activityLogs.length > MAX_LOGS) {
    activityLogs.pop();
  }
  console.log(`[${entry.isoTime}] [${type}] (${status}) ${to !== '-' ? to + ' - ' : ''}${detail}`);
}

const botState = {
  state: 'initializing', // initializing | qr_ready | authenticated | ready | disconnected | error
  ready: false,
  qrDataUrl: null,
  qrUpdatedAt: null,
  connectedNumber: null,
  connectedName: null,
  lastError: null,
};

let client = null;
let isRestarting = false;
let reconnectTimer = null;

/* =========================================================================
 * Chromium Path Auto-Detection (Ubuntu / Debian / Windows)
 * ========================================================================= */
function detectChromiumExecutable() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH && fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  const candidates = [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
  ];

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      return bin;
    }
  }

  return undefined; // Let Puppeteer use its downloaded browser
}

/* =========================================================================
 * WhatsApp Client Lifecycle
 * ========================================================================= */
function createWhatsAppClient() {
  const executablePath = detectChromiumExecutable();
  if (executablePath) {
    addLog('system', `استخدام متصفح النظام: ${executablePath}`, '-', 'info');
  }

  const puppeteerConfig = {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--disable-gpu',
    ],
  };

  if (executablePath) {
    puppeteerConfig.executablePath = executablePath;
  }

  const instance = new Client({
    authStrategy: new LocalAuth({
      clientId: 'newtrack-printhub',
      dataPath: path.join(__dirname, '.wwebjs_auth'),
    }),
    puppeteer: puppeteerConfig,
  });

  instance.on('qr', async (qr) => {
    try {
      botState.qrDataUrl = await QRCode.toDataURL(qr, {
        width: 320,
        margin: 2,
        color: { dark: '#161d27', light: '#ffffff' },
      });
      botState.qrUpdatedAt = new Date().toISOString();
      botState.state = 'qr_ready';
      botState.ready = false;
      botState.lastError = null;
      addLog('qr', 'تم توليد رمز QR جديد — بانتظار المسح من تطبيق واتساب', '-', 'info');
    } catch (err) {
      addLog('error', `خطأ أثناء توليد صورة QR: ${err.message}`, '-', 'error');
    }
  });

  instance.on('authenticated', () => {
    botState.state = 'authenticated';
    botState.qrDataUrl = null;
    botState.lastError = null;
    addLog('auth', 'تم التحقق من الجلسة بنجاح، جاري تحميل المحادثات...', '-', 'success');
  });

  instance.on('auth_failure', (msg) => {
    botState.state = 'error';
    botState.ready = false;
    botState.qrDataUrl = null;
    botState.lastError = `فشل التحقق من الجلسة: ${msg}`;
    addLog('auth', botState.lastError, '-', 'error');
  });

  instance.on('ready', () => {
    botState.state = 'ready';
    botState.ready = true;
    botState.qrDataUrl = null;
    botState.lastError = null;
    botState.connectedNumber = instance.info?.wid?.user || null;
    botState.connectedName = instance.info?.pushname || 'New Track';
    addLog(
      'ready',
      `تم الاتصال بنجاح بالرقم: ${botState.connectedNumber || 'غير معروف'} (${botState.connectedName})`,
      '-',
      'success'
    );
  });

  instance.on('disconnected', (reason) => {
    botState.state = 'disconnected';
    botState.ready = false;
    botState.qrDataUrl = null;
    botState.connectedNumber = null;
    botState.connectedName = null;
    addLog('disconnected', `تم قطع الاتصال: ${reason}`, '-', 'warning');

    if (!isRestarting) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        restartClient(false).catch((err) => {
          addLog('error', `فشل إعادة الاتصال التلقائي: ${err.message}`, '-', 'error');
        });
      }, 6000);
    }
  });

  return instance;
}

async function startClient() {
  botState.state = 'initializing';
  botState.ready = false;
  botState.lastError = null;
  client = createWhatsAppClient();

  try {
    addLog('system', 'جاري بدء تشغيل عميل واتساب...', '-', 'info');
    await client.initialize();
  } catch (err) {
    botState.state = 'error';
    botState.ready = false;
    botState.lastError = err.message;
    addLog('error', `فشل تشغيل عميل واتساب: ${err.message}`, '-', 'error');
  }
}

async function restartClient(wipeSession = false) {
  if (isRestarting) return;
  isRestarting = true;
  clearTimeout(reconnectTimer);

  try {
    botState.state = 'initializing';
    botState.ready = false;
    botState.qrDataUrl = null;
    botState.connectedNumber = null;
    botState.connectedName = null;

    if (client) {
      if (wipeSession) {
        try {
          await client.logout();
        } catch (_) {
          // Ignore if already logged out
        }
      }
      try {
        await client.destroy();
      } catch (_) {
        // Ignore browser close errors
      }
      client = null;
    }

    if (wipeSession) {
      const authDir = path.join(__dirname, '.wwebjs_auth');
      if (fs.existsSync(authDir)) {
        fs.rmSync(authDir, { recursive: true, force: true });
      }
      addLog('auth', 'تم تسجيل الخروج وحذف الجلسة السابقة لربط رقم جديد', '-', 'warning');
    }

    await startClient();
  } finally {
    isRestarting = false;
  }
}

/* =========================================================================
 * Phone Normalization & Message Queue
 * ========================================================================= */
function normalizePhone(rawPhone) {
  let digits = String(rawPhone || '').replace(/\D+/g, '');
  if (!digits) return '';

  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  // Egyptian mobile numbers: 010..., 011..., 012..., 015... (11 digits) -> 201...
  if (digits.length === 11 && /^01[0125]\d{8}$/.test(digits)) {
    digits = '2' + digits;
  } else if (digits.length === 10 && /^1[0125]\d{8}$/.test(digits)) {
    digits = '20' + digits;
  }

  return digits;
}

let sendQueue = Promise.resolve();

function enqueueSend(taskFn) {
  const next = sendQueue.then(async () => {
    const res = await taskFn();
    await new Promise((r) => setTimeout(r, 250));
    return res;
  });
  sendQueue = next.catch(() => {});
  return next;
}

async function resolveWhatsAppChatId(rawPhone) {
  const digits = normalizePhone(rawPhone);
  if (!digits || digits.length < 8) {
    throw new Error('رقم الهاتف غير صالح');
  }

  if (!client || !botState.ready) {
    throw new Error('الواتساب غير متصل حالياً — يرجى فتح صفحة الإدارة ومسح الـ QR Code أولاً');
  }

  const numberId = await client.getNumberId(digits);
  if (!numberId || !numberId._serialized) {
    throw new Error(`الرقم (${digits}) غير مسجل على تطبيق واتساب`);
  }

  return { chatId: numberId._serialized, digits };
}

async function sendTextMessage(rawPhone, message) {
  return enqueueSend(async () => {
    const { chatId, digits } = await resolveWhatsAppChatId(rawPhone);
    const sent = await client.sendMessage(chatId, String(message), { sendSeen: false });
    addLog('رسالة نصية', 'تم إرسال الرسالة بنجاح', digits, 'success');
    return { messageId: sent?.id?._serialized || null, phone: digits };
  });
}

async function sendPdfDocument(rawPhone, fileBase64, filename, caption = '') {
  return enqueueSend(async () => {
    const { chatId, digits } = await resolveWhatsAppChatId(rawPhone);

    const cleanBase64 = String(fileBase64 || '').replace(/^data:application\/pdf;base64,/i, '').trim();
    if (!cleanBase64) {
      throw new Error('محتوى ملف الـ PDF فارغ');
    }

    const safeFilename = (filename || 'statement.pdf').endsWith('.pdf')
      ? filename
      : `${filename}.pdf`;

    const media = new MessageMedia('application/pdf', cleanBase64, safeFilename);
    const options = { sendSeen: false };
    if (caption && String(caption).trim() !== '') {
      options.caption = String(caption).trim();
    }

    const sent = await client.sendMessage(chatId, media, options);
    addLog('ملف PDF', `تم إرسال الملف (${safeFilename}) بنجاح`, digits, 'success');
    return { messageId: sent?.id?._serialized || null, phone: digits };
  });
}

/* =========================================================================
 * Auth Helpers (API Key & Stateless Signed Admin Cookie)
 * ========================================================================= */
function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireApiKey(req, res, next) {
  const headerKey =
    req.headers['x-api-key'] ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '');

  if (!API_KEY || !safeCompare(headerKey, API_KEY)) {
    return res.status(401).json({
      success: false,
      error: 'مفتاح الـ API غير صحيح أو غير موجود (Unauthorized)',
    });
  }
  return next();
}

function parseCookies(req) {
  const list = {};
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return list;

  cookieHeader.split(';').forEach((cookie) => {
    const idx = cookie.indexOf('=');
    if (idx > -1) {
      const key = cookie.slice(0, idx).trim();
      const val = decodeURIComponent(cookie.slice(idx + 1).trim());
      list[key] = val;
    }
  });
  return list;
}

function createAdminToken() {
  const expires = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const payload = `admin.${expires}`;
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function isAdminAuthenticated(req) {
  const cookies = parseCookies(req);
  const token = cookies.nt_admin_auth;
  if (!token) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [role, expiresStr, sig] = parts;
  const expires = parseInt(expiresStr, 10);
  if (role !== 'admin' || !expires || Date.now() > expires) return false;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`${role}.${expiresStr}`)
    .digest('hex');

  return safeCompare(sig, expectedSig);
}

const loginAttempts = new Map();
function checkRateLimit(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const record = loginAttempts.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) {
    record.count = 0;
    record.resetAt = now + windowMs;
  }
  if (record.count >= 10) {
    return false;
  }
  return true;
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const record = loginAttempts.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) {
    record.count = 1;
    record.resetAt = now + windowMs;
  } else {
    record.count += 1;
  }
  loginAttempts.set(ip, record);
}

/* =========================================================================
 * Static & Public Landing Page (GET / & GET /style.css)
 * ========================================================================= */
app.get('/style.css', (req, res) => {
  res.sendFile(path.join(__dirname, 'style.css'));
});

app.get('/api/public-status', (req, res) => {
  res.json({
    brand: 'New Track Printing Press',
    service: 'whatsapp-bot-server',
    bot: botState.ready ? 'operational' : botState.state,
    ready: botState.ready,
    time: new Date().toISOString(),
  });
});

app.get('/', (req, res) => {
  if (req.query.status === 'json') {
    return res.json({
      brand: 'New Track Printing Press',
      service: 'whatsapp-bot-server',
      bot: botState.ready ? 'operational' : botState.state,
      ready: botState.ready,
      website: 'under_construction',
      time: new Date().toISOString(),
    });
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(renderLandingPage());
});

/* =========================================================================
 * REST API Endpoints for PrintHub
 * ========================================================================= */
app.get('/api/status', requireApiKey, (req, res) => {
  res.json({
    success: true,
    ready: botState.ready,
    state: botState.state,
    connectedNumber: botState.connectedNumber,
    connectedName: botState.connectedName,
    lastError: botState.lastError,
  });
});

app.post('/api/send-message', requireApiKey, async (req, res) => {
  const { phone, message } = req.body || {};

  if (!phone || !message) {
    return res.status(400).json({
      success: false,
      error: 'يرجى إرسال رقم الهاتف (phone) ونص الرسالة (message)',
    });
  }

  try {
    const result = await sendTextMessage(phone, message);
    return res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    addLog('رسالة نصية', err.message, String(phone), 'error');
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

app.post('/api/send-pdf', requireApiKey, async (req, res) => {
  const { phone, fileBase64, filename, caption } = req.body || {};

  if (!phone || !fileBase64) {
    return res.status(400).json({
      success: false,
      error: 'يرجى إرسال رقم الهاتف (phone) ومحتوى الملف (fileBase64)',
    });
  }

  try {
    const result = await sendPdfDocument(
      phone,
      fileBase64,
      filename || 'كشف-حساب.pdf',
      caption || ''
    );
    return res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    addLog('ملف PDF', err.message, String(phone), 'error');
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/* =========================================================================
 * Password-Protected Admin Panel (/admin)
 * ========================================================================= */
app.get('/admin', (req, res) => {
  const authed = isAdminAuthenticated(req);

  if (req.query.ajax === 'status') {
    if (!authed) {
      return res.status(401).json({ success: false, authenticated: false });
    }
    return res.json({
      success: true,
      authenticated: true,
      ...botState,
      logs: activityLogs,
    });
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!authed) {
    return res.send(renderAdminLoginPage());
  }

  return res.send(renderAdminDashboardPage());
});

app.post('/admin', async (req, res) => {
  const action = req.query.action || req.body?.action || '';
  const ip = req.ip || req.connection?.remoteAddress || 'unknown';

  if (action === 'login') {
    if (!checkRateLimit(ip)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res
        .status(429)
        .send(renderAdminLoginPage('تم تجاوز عدد المحاولات المسموح بها. يرجى الانتظار 15 دقيقة.'));
    }

    const password = String(req.body?.password || '');
    if (safeCompare(password, ADMIN_PASSWORD)) {
      loginAttempts.delete(ip);
      const token = createAdminToken();
      res.setHeader(
        'Set-Cookie',
        `nt_admin_auth=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=${7 * 24 * 3600}; SameSite=Lax`
      );
      return res.redirect('/admin');
    }

    recordFailedLogin(ip);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(401).send(renderAdminLoginPage('كلمة المرور غير صحيحة'));
  }

  if (action === 'signout') {
    res.setHeader('Set-Cookie', 'nt_admin_auth=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax');
    return res.redirect('/admin');
  }

  if (!isAdminAuthenticated(req)) {
    return res.status(401).json({ success: false, error: 'غير مصرح' });
  }

  if (action === 'test') {
    const { phone, message } = req.body || {};
    if (!phone || !message) {
      return res.status(400).json({ success: false, error: 'أدخل الرقم ونص الرسالة التجريبية' });
    }
    try {
      const result = await sendTextMessage(phone, message);
      return res.json({ success: true, ...result });
    } catch (err) {
      addLog('اختبار', err.message, String(phone), 'error');
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  if (action === 'restart') {
    restartClient(false).catch((err) => {
      addLog('error', `خطأ أثناء إعادة التشغيل: ${err.message}`, '-', 'error');
    });
    return res.json({ success: true, message: 'جاري إعادة تشغيل محرك الواتساب...' });
  }

  if (action === 'logout') {
    restartClient(true).catch((err) => {
      addLog('error', `خطأ أثناء تسجيل الخروج: ${err.message}`, '-', 'error');
    });
    return res.json({ success: true, message: 'تم فصل الجلسة وجاري تجهيز رمز QR جديد...' });
  }

  return res.status(400).json({ success: false, error: 'إجراء غير معروف' });
});

/* =========================================================================
 * HTML Views
 * ========================================================================= */
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderLandingPage() {
  const year = new Date().getFullYear();
  const encodedMsg = encodeURIComponent('مرحباً مطبعة New Track، أود الاستفسار عن خدمات الطباعة.');
  const whatsappUrl = PUBLIC_WHATSAPP
    ? `https://wa.me/${PUBLIC_WHATSAPP}?text=${encodedMsg}`
    : `https://wa.me/?text=${encodedMsg}`;

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>مطبعة نيو تراك (New Track) — نظام بوت واتساب | الموقع قيد الإنشاء</title>
  <meta name="robots" content="noindex, follow">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <div class="page-wrapper">
    <header class="masthead">
      <div class="brand">
        <span class="registration-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <circle cx="12" cy="12" r="6.5"></circle>
            <line x1="12" y1="2" x2="12" y2="22"></line>
            <line x1="2" y1="12" x2="22" y2="12"></line>
          </svg>
        </span>
        <div class="brand-titles">
          <span class="brand-en" dir="ltr">New Track</span>
          <span class="brand-ar">مطبعة نيو تراك</span>
        </div>
      </div>

      <div class="service-meta" role="status">
        ${
          botState.ready
            ? '<span class="status-led" aria-hidden="true"></span><span>خادم بوت واتساب: متصل ونشط</span>'
            : '<span>خادم بوت واتساب: قيد التجهيز</span>'
        }
      </div>
    </header>

    <main>
      <section class="press-sheet">
        <span class="crop-mark crop-tl" aria-hidden="true"></span>
        <span class="crop-mark crop-tr" aria-hidden="true"></span>
        <span class="crop-mark crop-bl" aria-hidden="true"></span>
        <span class="crop-mark crop-br" aria-hidden="true"></span>

        <div class="sheet-header-row">
          <span class="sheet-kicker">منصة الربط والخدمات الرقمية</span>
          <div class="cmyk-bar" aria-hidden="true">
            <span class="cmyk-swatch c"></span>
            <span class="cmyk-swatch m"></span>
            <span class="cmyk-swatch y"></span>
            <span class="cmyk-swatch k"></span>
          </div>
        </div>

        <h1 class="hero-heading">الموقع الإلكتروني قيد الإنشاء</h1>
        <p class="hero-lead">
          مرحباً بكم في الخادم الرسمي الخاص بـ <strong>مطبعة نيو تراك (<span class="en-inline" dir="ltr">New Track</span>)</strong>.
          هذا النطاق مخصّص لتشغيل وربط <strong>نظام إشعارات وبوت واتساب</strong> الخاص بالمطبعة لمتابعة أوامر الشغل وكشوف الحسابات آلياً.
        </p>

        <div class="action-row">
          <a href="${escapeHtml(whatsappUrl)}" class="btn-whatsapp" target="_blank" rel="noopener noreferrer">
            <span>تواصل عبر واتساب المطبعة</span>
          </a>
          <a href="/admin" style="color: var(--ink-secondary); font-size: 0.9rem; text-decoration: none; font-weight: 600;">
            لوحة تحكم البوت &larr;
          </a>
        </div>
      </section>
    </main>

    <footer class="colophon">
      <span>© ${year} مطبعة نيو تراك — جميع الحقوق محفوظة</span>
      <span class="colophon-en" dir="ltr">New Track Printing Press · WhatsApp Service</span>
    </footer>
  </div>
</body>
</html>`;
}

function renderAdminLoginPage(errorMsg = '') {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>تسجيل الدخول — إدارة واتساب مطبعة نيو تراك</title>
  <meta name="robots" content="noindex, nofollow">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
  <style>
    .login-box { max-width: 28rem; margin: 2rem auto; width: 100%; }
    .field-label { display: block; font-weight: 600; margin-bottom: 0.5rem; font-size: 0.92rem; }
    .field-input {
      width: 100%; padding: 0.8rem 1rem; border: 1px solid var(--ink-hairline);
      border-radius: 6px; font-family: var(--font-ar); font-size: 1rem;
      background: #fff; margin-bottom: 1.2rem;
    }
    .field-input:focus { outline: 2px solid var(--whatsapp-accent); border-color: transparent; }
    .error-banner {
      background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5;
      padding: 0.75rem 1rem; border-radius: 6px; margin-bottom: 1.2rem; font-size: 0.9rem;
    }
  </style>
</head>
<body>
  <div class="page-wrapper">
    <header class="masthead">
      <a href="/" class="brand">
        <span class="registration-mark">+</span>
        <div class="brand-titles">
          <span class="brand-en" dir="ltr">New Track</span>
          <span class="brand-ar">إدارة خادم الواتساب</span>
        </div>
      </a>
    </header>

    <main class="login-box">
      <section class="press-sheet" style="padding: 2.2rem;">
        <div class="sheet-header-row">
          <span class="sheet-kicker">منطقة محمية</span>
          <div class="cmyk-bar">
            <span class="cmyk-swatch c"></span><span class="cmyk-swatch m"></span>
            <span class="cmyk-swatch y"></span><span class="cmyk-swatch k"></span>
          </div>
        </div>
        <h1 style="font-size: 1.45rem; margin-bottom: 0.5rem;">لوحة ربط واتساب المطبعة</h1>
        <p style="color: var(--ink-secondary); font-size: 0.92rem; margin-bottom: 1.5rem;">
          أدخل كلمة مرور الإدارة لعرض حالة الاتصال ومسح رمز الـ QR Code.
        </p>

        ${errorMsg ? `<div class="error-banner">${escapeHtml(errorMsg)}</div>` : ''}

        <form method="POST" action="/admin?action=login">
          <input type="hidden" name="action" value="login">
          <label class="field-label" for="password">كلمة المرور</label>
          <input class="field-input" type="password" id="password" name="password" required autofocus placeholder="••••••••">
          <button type="submit" class="btn-whatsapp" style="width: 100%;">دخول لوحة التحكم</button>
        </form>
      </section>
    </main>
    <footer></footer>
  </div>
</body>
</html>`;
}

function renderAdminDashboardPage() {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>لوحة تحكم واتساب — مطبعة نيو تراك</title>
  <meta name="robots" content="noindex, nofollow">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
  <style>
    .page-wrapper { width: min(100% - 2rem, 66rem); gap: 1.75rem; }
    .grid-2 { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 1.5rem; align-items: start; }
    @media (max-width: 820px) { .grid-2 { grid-template-columns: 1fr; } }
    .card-box {
      background: var(--bg-sheet); border: 1px solid var(--ink-hairline);
      border-radius: 8px; padding: 1.6rem; box-shadow: var(--shadow-sheet);
    }
    .badge {
      display: inline-flex; align-items: center; gap: 0.45rem;
      padding: 0.35rem 0.85rem; border-radius: 999px; font-size: 0.86rem; font-weight: 600;
    }
    .badge-ready { background: #dcfce7; color: #166534; }
    .badge-qr { background: #fef9c3; color: #854d0e; }
    .badge-init { background: #e0f2fe; color: #075985; }
    .badge-err { background: #fee2e2; color: #991b1b; }
    .qr-wrap {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      padding: 1.5rem; border: 2px dashed var(--ink-hairline); border-radius: 8px;
      background: #fff; margin-top: 1rem; text-align: center; min-height: 260px;
    }
    .qr-wrap img { width: 260px; height: 260px; object-fit: contain; }
    .btn-row { display: flex; flex-wrap: wrap; gap: 0.65rem; margin-top: 1.25rem; }
    .btn-sec {
      padding: 0.6rem 1.1rem; border-radius: 6px; border: 1px solid var(--ink-hairline);
      background: #fff; color: var(--ink-primary); font-family: var(--font-ar);
      font-size: 0.88rem; font-weight: 600; cursor: pointer;
    }
    .btn-sec:hover { background: var(--bg-subtle); }
    .btn-danger { background: #fee2e2; color: #991b1b; border-color: #fca5a5; }
    .btn-danger:hover { background: #fecaca; }
    .input-ctrl {
      width: 100%; padding: 0.68rem 0.9rem; border: 1px solid var(--ink-hairline);
      border-radius: 6px; font-family: var(--font-ar); font-size: 0.92rem; margin-bottom: 0.85rem;
      background: #fff;
    }
    .logs-table { width: 100%; border-collapse: collapse; font-size: 0.84rem; margin-top: 0.8rem; }
    .logs-table th, .logs-table td {
      padding: 0.55rem 0.65rem; border-bottom: 1px solid var(--ink-hairline); text-align: right;
    }
    .logs-table th { background: var(--bg-subtle); font-weight: 600; }
    .toast-msg {
      margin-top: 0.75rem; padding: 0.65rem 0.9rem; border-radius: 6px; font-size: 0.86rem; display: none;
    }
  </style>
</head>
<body>
  <div class="page-wrapper">
    <header class="masthead">
      <div class="brand">
        <span class="registration-mark">+</span>
        <div class="brand-titles">
          <span class="brand-en" dir="ltr">New Track · WhatsApp Engine</span>
          <span class="brand-ar">لوحة إدارة واتساب PrintHub</span>
        </div>
      </div>

      <form method="POST" action="/admin?action=signout" style="margin:0;">
        <input type="hidden" name="action" value="signout">
        <button type="submit" class="btn-sec">تسجيل الخروج من اللوحة</button>
      </form>
    </header>

    <div class="grid-2">
      <!-- حالة الاتصال والـ QR -->
      <div class="card-box">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
          <h2 style="font-size:1.2rem;">حالة اتصال الواتساب</h2>
          <span id="status-badge" class="badge badge-init">جاري الفحص...</span>
        </div>

        <div id="qr-container" class="qr-wrap">
          <p style="color: var(--ink-secondary);">جاري جلب حالة الجلسة...</p>
        </div>

        <div class="btn-row">
          <button type="button" class="btn-sec" onclick="triggerAction('restart')">إعادة تشغيل المحرك</button>
          <button type="button" class="btn-sec btn-danger" onclick="confirmLogout()">فصل الرقم الحالي / ربط رقم جديد</button>
        </div>
        <div id="action-feedback" class="toast-msg"></div>
      </div>

      <!-- إرسال رسالة تجريبية -->
      <div class="card-box">
        <h2 style="font-size:1.2rem; margin-bottom:0.4rem;">اختبار الإرسال الفوري</h2>
        <p style="color:var(--ink-secondary); font-size:0.88rem; margin-bottom:1rem;">
          تأكد من عمل الربط بإرسال رسالة تجريبية لأي رقم واتساب.
        </p>
        <form id="test-form" onsubmit="sendTestMessage(event)">
          <label style="display:block; font-size:0.86rem; font-weight:600; margin-bottom:0.3rem;">رقم الواتساب (مثال: 01012345678)</label>
          <input class="input-ctrl" type="text" id="test-phone" placeholder="010xxxxxxxx" required dir="ltr">

          <label style="display:block; font-size:0.86rem; font-weight:600; margin-bottom:0.3rem;">نص الرسالة</label>
          <textarea class="input-ctrl" id="test-message" rows="3" required>مرحباً من نظام مطبعة نيو تراك (PrintHub) — اختبار الربط بنجاح ✅</textarea>

          <button type="submit" id="test-btn" class="btn-whatsapp" style="width:100%;">إرسال رسالة تجريبية</button>
        </form>
        <div id="test-feedback" class="toast-msg"></div>
      </div>
    </div>

    <!-- سجل العمليات الأخيرة -->
    <div class="card-box">
      <h2 style="font-size:1.15rem;">سجل الرسائل والعمليات الأخيرة</h2>
      <div style="overflow-x:auto;">
        <table class="logs-table">
          <thead>
            <tr>
              <th>الوقت</th>
              <th>النوع</th>
              <th>الرقم المستلم</th>
              <th>التفاصيل</th>
            </tr>
          </thead>
          <tbody id="logs-body">
            <tr><td colspan="4" style="text-align:center; color:var(--ink-muted);">جاري التحميل...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    function escapeClientHtml(str) {
      var div = document.createElement('div');
      div.textContent = str == null ? '' : String(str);
      return div.innerHTML;
    }

    function showFeedback(elId, text, isError) {
      var el = document.getElementById(elId);
      el.style.display = 'block';
      el.style.background = isError ? '#fee2e2' : '#dcfce7';
      el.style.color = isError ? '#991b1b' : '#166534';
      el.textContent = text;
    }

    async function fetchStatus() {
      try {
        var res = await fetch('/admin?ajax=status', { credentials: 'same-origin' });
        if (res.status === 401) {
          window.location.reload();
          return;
        }
        var data = await res.json();
        renderState(data);
      } catch (e) {
        console.error(e);
      }
    }

    function renderState(data) {
      var badge = document.getElementById('status-badge');
      var container = document.getElementById('qr-container');

      if (data.ready) {
        badge.className = 'badge badge-ready';
        badge.textContent = 'متصل وجاهز للإرسال ✅';
        container.innerHTML =
          '<div style="font-size:2.4rem; margin-bottom:0.4rem;">✅</div>' +
          '<h3 style="font-size:1.15rem; margin-bottom:0.3rem;">تم ربط واتساب المطبعة بنجاح</h3>' +
          '<p style="color:var(--ink-secondary); font-size:0.95rem;">الاسم: <strong>' + escapeClientHtml(data.connectedName || '-') + '</strong></p>' +
          '<p style="color:var(--ink-secondary); font-size:0.95rem;" dir="ltr">+' + escapeClientHtml(data.connectedNumber || '') + '</p>';
      } else if (data.state === 'qr_ready' && data.qrDataUrl) {
        badge.className = 'badge badge-qr';
        badge.textContent = 'بانتظار مسح الـ QR Code 📱';
        container.innerHTML =
          '<img src="' + data.qrDataUrl + '" alt="WhatsApp QR Code" />' +
          '<p style="margin-top:0.85rem; font-size:0.9rem; color:var(--ink-secondary);">' +
          'افتح تطبيق واتساب على الهاتف &larr; <strong>الأجهزة المرتبطة</strong> &larr; <strong>ربط جهاز</strong> وامسح الرمز أعلاه.' +
          '</p>';
      } else if (data.state === 'authenticated') {
        badge.className = 'badge badge-init';
        badge.textContent = 'تم المسح — جاري التجهيز ⏳';
        container.innerHTML = '<p>تم التحقق من الجلسة بنجاح، جاري مزامنة واتساب خلال ثوانٍ...</p>';
      } else if (data.state === 'error') {
        badge.className = 'badge badge-err';
        badge.textContent = 'خطأ في التشغيل ❌';
        container.innerHTML =
          '<p style="color:#991b1b; font-weight:600;">حدث خطأ أثناء تشغيل المتصفح:</p>' +
          '<p style="font-size:0.85rem; color:#7f1d1d; margin-top:0.4rem;" dir="ltr">' + escapeClientHtml(data.lastError || '') + '</p>';
      } else {
        badge.className = 'badge badge-init';
        badge.textContent = 'جاري تشغيل المحرك ⏳';
        container.innerHTML = '<p style="color:var(--ink-secondary);">جاري تشغيل متصفح واتساب بالخلفية... يرجى الانتظار لحظات حتى يظهر رمز الـ QR أو يتصل تلقائياً.</p>';
      }

      var tbody = document.getElementById('logs-body');
      if (Array.isArray(data.logs) && data.logs.length > 0) {
        tbody.innerHTML = data.logs.map(function(item) {
          var color = item.status === 'error' ? '#991b1b' : (item.status === 'success' ? '#166534' : 'inherit');
          return '<tr>' +
            '<td style="white-space:nowrap;">' + escapeClientHtml(item.time) + '</td>' +
            '<td><strong>' + escapeClientHtml(item.type) + '</strong></td>' +
            '<td dir="ltr" style="text-align:right;">' + escapeClientHtml(item.to) + '</td>' +
            '<td style="color:' + color + ';">' + escapeClientHtml(item.detail) + '</td>' +
          '</tr>';
        }).join('');
      } else {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:var(--ink-muted);">لا توجد عمليات مسجلة بعد</td></tr>';
      }
    }

    async function triggerAction(action) {
      showFeedback('action-feedback', 'جاري تنفيذ الطلب...', false);
      try {
        var res = await fetch('/admin?action=' + encodeURIComponent(action), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: action }),
          credentials: 'same-origin'
        });
        var data = await res.json();
        showFeedback('action-feedback', data.message || data.error || 'تم التنفيذ', !data.success);
        setTimeout(fetchStatus, 1500);
      } catch (e) {
        showFeedback('action-feedback', 'تعذر الاتصال بالسيرفر', true);
      }
    }

    function confirmLogout() {
      if (confirm('هل أنت متأكد من فصل رقم الواتساب الحالي ومسح الجلسة؟ سيطلب منك مسح QR Code جديد.')) {
        triggerAction('logout');
      }
    }

    async function sendTestMessage(e) {
      e.preventDefault();
      var btn = document.getElementById('test-btn');
      var phone = document.getElementById('test-phone').value;
      var message = document.getElementById('test-message').value;
      btn.disabled = true;
      showFeedback('test-feedback', 'جاري الإرسال...', false);

      try {
        var res = await fetch('/admin?action=test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'test', phone: phone, message: message }),
          credentials: 'same-origin'
        });
        var data = await res.json();
        if (data.success) {
          showFeedback('test-feedback', 'تم إرسال الرسالة التجريبية بنجاح إلى ' + data.phone + ' ✅', false);
          fetchStatus();
        } else {
          showFeedback('test-feedback', data.error || 'فشل الإرسال', true);
        }
      } catch (err) {
        showFeedback('test-feedback', 'حدث خطأ في الاتصال بالسيرفر', true);
      } finally {
        btn.disabled = false;
      }
    }

    fetchStatus();
    setInterval(fetchStatus, 3000);
  </script>
</body>
</html>`;
}

/* =========================================================================
 * Boot Server
 * ========================================================================= */
app.listen(PORT, HOST, () => {
  addLog('system', `خادم New Track WhatsApp يعمل على http://${HOST}:${PORT}`, '-', 'success');
  startClient();
});
