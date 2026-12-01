'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const printhubBot = require('./printhub-bot');

const PORT = parseInt(process.env.PORT || '3045', 10);
const HOST = process.env.HOST || '127.0.0.1';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'NewTrack@2026!Admin';
const API_KEY = process.env.API_KEY || 'nt_live_9f8d7e6c5b4a3210_printhub_secret';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PUBLIC_WHATSAPP = (process.env.WHATSAPP_NUMBER || '').replace(/\D+/g, '');
const AUTO_REPLY_ENABLED = process.env.AUTO_REPLY_ENABLED !== 'false';

// إعدادات تنظيم الإرسال وحماية حساب الواتساب من التقييد عند تعدد الأجهزة
const SEND_MIN_DELAY_MS = Math.max(2000, parseInt(process.env.SEND_MIN_DELAY_MS || '6000', 10));
const SEND_MAX_DELAY_MS = Math.max(SEND_MIN_DELAY_MS + 1000, parseInt(process.env.SEND_MAX_DELAY_MS || '12000', 10));
const SEND_PDF_EXTRA_DELAY_MS = Math.max(0, parseInt(process.env.SEND_PDF_EXTRA_DELAY_MS || '4000', 10));
const SEND_BATCH_SIZE = Math.max(5, parseInt(process.env.SEND_BATCH_SIZE || '15', 10));
const SEND_BATCH_PAUSE_MS = Math.max(15000, parseInt(process.env.SEND_BATCH_PAUSE_MS || '50000', 10));
const SEND_MAX_PER_HOUR = Math.max(20, parseInt(process.env.SEND_MAX_PER_HOUR || '120', 10));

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
      '--disable-gpu',
      '--disable-features=IsolateOrigins,site-per-process',
      '--disable-site-isolation-trials',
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

  instance.on('message', (msg) => {
    handleIncomingMessage(msg).catch((err) => {
      addLog('رد تلقائي', `خطأ أثناء معالجة رسالة واردة: ${err.message}`, msg?.from || '-', 'error');
    });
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

/* =========================================================================
 * Anti-Ban Paced Delivery Queue (تنظيم الإرسال بين الأجهزة وحماية الحساب)
 * ========================================================================= */
const pendingJobs = [];
const sentTimestamps = []; // سجل توقيتات الإرسال خلال آخر ساعة
const recentFingerprints = new Map(); // منع تكرار نفس الرسالة خلال 30 ثانية
let isProcessingQueue = false;
let batchSentCounter = 0;
let lastSentRecipient = null;
let queueStatusText = 'جاهز (الطابور فارغ)';
let nextSendAt = 0;
let totalSentSinceBoot = 0;

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pruneHourlyHistory() {
  const cutoff = Date.now() - 60 * 60 * 1000;
  while (sentTimestamps.length > 0 && sentTimestamps[0] < cutoff) {
    sentTimestamps.shift();
  }
}

function getQueueStats() {
  pruneHourlyHistory();
  return {
    pending: pendingJobs.length,
    processing: isProcessingQueue,
    sentLastHour: sentTimestamps.length,
    maxPerHour: SEND_MAX_PER_HOUR,
    totalSentSinceBoot,
    statusText: queueStatusText,
    minDelaySec: Math.round(SEND_MIN_DELAY_MS / 1000),
    maxDelaySec: Math.round(SEND_MAX_DELAY_MS / 1000),
    batchSize: SEND_BATCH_SIZE,
    nextSendInSec: nextSendAt > Date.now() ? Math.ceil((nextSendAt - Date.now()) / 1000) : 0,
  };
}

function isDuplicateRecent(recipientKey, contentPreview) {
  const now = Date.now();
  for (const [k, ts] of recentFingerprints.entries()) {
    if (now - ts > 30000) recentFingerprints.delete(k);
  }
  const hash = crypto
    .createHash('sha1')
    .update(`${recipientKey}|${String(contentPreview || '').slice(0, 300)}`)
    .digest('hex');

  if (recentFingerprints.has(hash)) {
    return true;
  }
  recentFingerprints.set(hash, now);
  return false;
}

function pickNextFairJobIndex() {
  if (pendingJobs.length <= 1 || !lastSentRecipient) return 0;
  // اختيار رسالة لعميل مختلف عن آخر عميل تم الإرسال له لتوزيع الحمل بشكل طبيعي
  const diffIdx = pendingJobs.findIndex((job) => job.recipientKey !== lastSentRecipient);
  return diffIdx !== -1 ? diffIdx : 0;
}

async function sleepInterruptible(ms) {
  if (ms <= 0) return;
  nextSendAt = Date.now() + ms;
  await new Promise((r) => setTimeout(r, ms));
  nextSendAt = 0;
}

async function processDeliveryQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  try {
    while (pendingJobs.length > 0) {
      // انتظار جاهزية اتصال الواتساب
      if (!botState.ready || !client) {
        queueStatusText = 'متوقف مؤقتاً — بانتظار اتصال الواتساب';
        await sleepInterruptible(4000);
        continue;
      }

      // فحص الحد الأقصى للإرسال في الساعة لحماية الحساب من التقييد
      pruneHourlyHistory();
      if (sentTimestamps.length >= SEND_MAX_PER_HOUR) {
        const waitMs = Math.max(5000, sentTimestamps[0] + 60 * 60 * 1000 - Date.now() + 2000);
        queueStatusText = `تهدئة تلقائية (تم بلوغ حد ${SEND_MAX_PER_HOUR} رسالة/ساعة)`;
        addLog('حماية الحساب', `تهدئة تلقائية لمدة ${Math.ceil(waitMs / 1000)} ثانية للحفاظ على الحد الآمن بالساعة`, '-', 'warning');
        await sleepInterruptible(Math.min(waitMs, 60000));
        continue;
      }

      // فترة راحة طبيعية بعد كل دفعة متتالية (مثلاً كل 15 رسالة)
      if (batchSentCounter >= SEND_BATCH_SIZE) {
        const pauseMs = randomInt(SEND_BATCH_PAUSE_MS, SEND_BATCH_PAUSE_MS + 15000);
        queueStatusText = `فترة تهدئة بعد دفعة (${SEND_BATCH_SIZE} رسالة) لمدة ${Math.round(pauseMs / 1000)} ثانية`;
        addLog('حماية الحساب', queueStatusText, '-', 'info');
        batchSentCounter = 0;
        await sleepInterruptible(pauseMs);
        continue;
      }

      const idx = pickNextFairJobIndex();
      const job = pendingJobs.splice(idx, 1)[0];
      if (!job) continue;

      queueStatusText = `جاري إرسال (${job.label}) — متبقي بالطابور: ${pendingJobs.length}`;

      try {
        const result = await withAutoRecovery(async () => job.taskFn());
        sentTimestamps.push(Date.now());
        totalSentSinceBoot += 1;
        batchSentCounter += 1;
        lastSentRecipient = job.recipientKey || null;
        if (job.resolve) job.resolve(result);
      } catch (err) {
        if (job.retries < 1 && isRecoverableFrameError(err)) {
          job.retries += 1;
          pendingJobs.push(job);
          addLog('إعادة محاولة', `إعادة جدولة (${job.label}) بعد استعادة الإطار`, job.recipientKey || '-', 'warning');
        } else {
          addLog(job.label || 'إرسال', err.message, job.recipientKey || '-', 'error');
          if (job.reject) job.reject(err);
        }
      }

      // فاصل زمني عشوائي طبيعي بين كل رسالة والتي تليها إذا كان هناك رسائل أخرى في الطابور
      if (pendingJobs.length > 0) {
        const baseDelay = randomInt(SEND_MIN_DELAY_MS, SEND_MAX_DELAY_MS);
        const extraDelay = job.isPdf ? randomInt(SEND_PDF_EXTRA_DELAY_MS, SEND_PDF_EXTRA_DELAY_MS + 2000) : 0;
        const totalDelay = baseDelay + extraDelay;
        queueStatusText = `انتظار آمن (${Math.round(totalDelay / 1000)} ث) قبل الرسالة التالية — متبقي: ${pendingJobs.length}`;
        await sleepInterruptible(totalDelay);
      }
    }
  } finally {
    isProcessingQueue = false;
    nextSendAt = 0;
    queueStatusText = 'جاهز (الطابور فارغ)';
  }
}

function enqueuePacedJob({ recipientKey, label, isPdf = false, taskFn, waitForResult = false }) {
  if (waitForResult) {
    return new Promise((resolve, reject) => {
      pendingJobs.push({ recipientKey, label, isPdf, taskFn, retries: 0, resolve, reject });
      processDeliveryQueue();
    });
  }

  pendingJobs.push({ recipientKey, label, isPdf, taskFn, retries: 0, resolve: null, reject: null });
  const position = pendingJobs.length;
  const avgSec = Math.round((SEND_MIN_DELAY_MS + SEND_MAX_DELAY_MS) / 2000);
  processDeliveryQueue();
  return {
    queued: true,
    queuePosition: position,
    estimatedDelaySeconds: Math.max(0, (position - 1) * avgSec),
  };
}

// متوافق مع الاستدعاءات الداخلية للبوت التلقائي
function enqueueSend(taskFn, recipientKey = '-', label = 'رد تلقائي', isPdf = false) {
  return enqueuePacedJob({ recipientKey, label, isPdf, taskFn, waitForResult: false });
}

function isRecoverableFrameError(err) {
  const msg = String(err?.message || err || '');
  return /detached Frame|Execution context was destroyed|Session closed|Target closed|Protocol error|Navigating frame was detached/i.test(msg);
}

async function waitUntilClientReady(timeoutMs = 35000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (botState.ready && client) return true;
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
}

async function withAutoRecovery(operationFn) {
  try {
    return await operationFn();
  } catch (err) {
    if (!isRecoverableFrameError(err)) {
      throw err;
    }

    addLog('system', 'تم اكتشاف انفصال إطار المتصفح (detached Frame) — جاري إعادة تنشيط الجلسة تلقائياً...', '-', 'warning');
    await restartClient(false);
    const recovered = await waitUntilClientReady(35000);
    if (!recovered) {
      throw new Error('تعذر استعادة اتصال واتساب تلقائياً — يرجى مراجعة لوحة الإدارة');
    }

    return await operationFn();
  }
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

async function sendTextMessage(rawPhone, message, { waitForResult = true } = {}) {
  const digits = normalizePhone(rawPhone);
  if (!digits || digits.length < 8) {
    throw new Error('رقم الهاتف غير صالح');
  }
  if (!client || !botState.ready) {
    throw new Error('الواتساب غير متصل حالياً — يرجى فتح صفحة الإدارة ومسح الـ QR Code أولاً');
  }

  if (!waitForResult && isDuplicateRecent(digits, `text:${message}`)) {
    addLog('منع تكرار', 'تم تجاهل إرسال مكرر لنفس الرسالة خلال 30 ثانية', digits, 'info');
    return { phone: digits, queued: false, deduplicated: true };
  }

  const taskFn = async () => {
    const { chatId } = await resolveWhatsAppChatId(digits);
    try {
      if (typeof client.sendPresenceAvailable === 'function') {
        await client.sendPresenceAvailable().catch(() => {});
      }
      const chat = await client.getChatById(chatId);
      if (chat && typeof chat.sendStateTyping === 'function') {
        await chat.sendStateTyping();
        await new Promise((r) => setTimeout(r, randomInt(1600, 2800)));
        if (typeof chat.clearState === 'function') await chat.clearState();
      }
    } catch (_) {}

    const sent = await client.sendMessage(chatId, String(message), { sendSeen: false });
    addLog('رسالة نصية', 'تم إرسال الرسالة بنجاح (عبر منظم الإرسال)', digits, 'success');
    return { messageId: sent?.id?._serialized || null, phone: digits };
  };

  if (waitForResult) {
    return enqueuePacedJob({ recipientKey: digits, label: 'رسالة نصية', isPdf: false, taskFn, waitForResult: true });
  }

  const queueInfo = enqueuePacedJob({ recipientKey: digits, label: 'رسالة نصية', isPdf: false, taskFn, waitForResult: false });
  addLog('جدولة إرسال', `تمت إضافة رسالة نصية للطابور الآمن (الترتيب #${queueInfo.queuePosition})`, digits, 'info');
  return { phone: digits, ...queueInfo };
}

async function sendPdfDocument(rawPhone, fileBase64, filename, caption = '', { waitForResult = false } = {}) {
  const digits = normalizePhone(rawPhone);
  if (!digits || digits.length < 8) {
    throw new Error('رقم الهاتف غير صالح');
  }
  if (!client || !botState.ready) {
    throw new Error('الواتساب غير متصل حالياً — يرجى فتح صفحة الإدارة ومسح الـ QR Code أولاً');
  }

  const cleanBase64 = String(fileBase64 || '').replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!cleanBase64) {
    throw new Error('محتوى ملف الـ PDF فارغ');
  }

  const safeFilename = (filename || 'statement.pdf').endsWith('.pdf')
    ? filename
    : `${filename}.pdf`;

  if (!waitForResult && isDuplicateRecent(digits, `pdf:${safeFilename}:${cleanBase64.slice(0, 120)}`)) {
    addLog('منع تكرار', `تم تجاهل إرسال مكرر لملف (${safeFilename}) خلال 30 ثانية`, digits, 'info');
    return { phone: digits, queued: false, deduplicated: true };
  }

  const taskFn = async () => {
    const { chatId } = await resolveWhatsAppChatId(digits);
    const media = new MessageMedia('application/pdf', cleanBase64, safeFilename);
    const options = { sendSeen: false };
    if (caption && String(caption).trim() !== '') {
      options.caption = String(caption).trim();
    }

    const sent = await client.sendMessage(chatId, media, options);
    addLog('ملف PDF', `تم إرسال الملف (${safeFilename}) بنجاح (عبر منظم الإرسال)`, digits, 'success');
    return { messageId: sent?.id?._serialized || null, phone: digits };
  };

  if (waitForResult) {
    return enqueuePacedJob({ recipientKey: digits, label: 'ملف PDF', isPdf: true, taskFn, waitForResult: true });
  }

  const queueInfo = enqueuePacedJob({ recipientKey: digits, label: 'ملف PDF', isPdf: true, taskFn, waitForResult: false });
  addLog('جدولة PDF', `تمت إضافة الملف (${safeFilename}) للطابور الآمن (الترتيب #${queueInfo.queuePosition})`, digits, 'info');
  return { phone: digits, ...queueInfo };
}

/* =========================================================================
 * Incoming Client Auto-Reply Bot (PrintHub Registered Clients)
 * ========================================================================= */
const welcomeCooldownMap = new Map();
const greetingCooldownMap = new Map();
const lidToPhoneCache = new Map();
const WELCOME_COOLDOWN_MS = 6 * 60 * 60 * 1000; // ترحيب واحد كل 6 ساعات للرسائل العامة
const GREETING_COOLDOWN_MS = 20 * 1000; // مهلة قصيرة (20 ثانية) فقط لمنع التكرار اللحظي عند إلقاء التحية

/**
 * محاكاة سلوك الإنسان الطبيعي في محادثة العميل:
 * 1) إظهار الحساب "متصل الآن" (Online)
 * 2) لحظة قراءة قصيرة ثم تعليم الرسالة كمقروءة (Seen)
 * 3) إظهار "يكتب الآن..." (Typing...) بشكل مستمر في شات العميل قبل إرسال الرد
 */
async function simulateHumanTypingForReply(msg, fallbackChatId, typingDurationMs = 4200, readDelayMs = 1200) {
  const chats = [];
  try {
    if (client && typeof client.sendPresenceAvailable === 'function') {
      await client.sendPresenceAvailable().catch(() => {});
    }

    if (msg && typeof msg.getChat === 'function') {
      const primaryChat = await msg.getChat().catch(() => null);
      if (primaryChat) chats.push(primaryChat);
    }

    if (fallbackChatId && (!chats[0] || chats[0]?.id?._serialized !== fallbackChatId)) {
      const altChat = await client.getChatById(fallbackChatId).catch(() => null);
      if (altChat) chats.push(altChat);
    }

    if (readDelayMs > 0) {
      await new Promise((r) => setTimeout(r, readDelayMs));
    }

    for (const c of chats) {
      if (typeof c.sendSeen === 'function') {
        await c.sendSeen().catch(() => {});
      }
      if (typeof c.sendStateTyping === 'function') {
        await c.sendStateTyping().catch(() => {});
      }
    }

    // الحفاظ على حالة "يكتب الآن..." نشطة طوال مدة الكتابة الطبيعية
    let remaining = Math.max(1500, typingDurationMs);
    while (remaining > 0) {
      const step = Math.min(2200, remaining);
      await new Promise((r) => setTimeout(r, step));
      remaining -= step;
      if (remaining > 0) {
        for (const c of chats) {
          if (typeof c.sendStateTyping === 'function') {
            await c.sendStateTyping().catch(() => {});
          }
        }
      }
    }
  } catch (_) {}

  return async () => {
    for (const c of chats) {
      if (typeof c.clearState === 'function') {
        await c.clearState().catch(() => {});
      }
    }
  };
}

async function resolveIncomingSenderPhone(msg) {
  const from = String(msg.from || '');

  // 1) إذا كان الرقم بصيغة @c.us العادية
  if (from.endsWith('@c.us')) {
    return from.split('@')[0];
  }

  // 2) إذا كان بصيغة @lid (معرّف واتساب الجديد) -> نستخدم getContactLidAndPhone مع الكاش
  if (from.endsWith('@lid')) {
    if (lidToPhoneCache.has(from)) {
      return lidToPhoneCache.get(from);
    }

    if (typeof client.getContactLidAndPhone === 'function') {
      try {
        const mappings = await client.getContactLidAndPhone([from]);
        const pn = mappings && mappings[0] && mappings[0].pn ? String(mappings[0].pn) : '';
        if (pn) {
          const cleanPn = pn.split('@')[0].replace(/\D+/g, '');
          if (cleanPn.length >= 8) {
            lidToPhoneCache.set(from, cleanPn);
            return cleanPn;
          }
        }
      } catch (err) {
        console.warn('[LID Resolve Warning]', err.message);
      }
    }
  }

  // 3) محاولة بديلة عبر getContact
  try {
    const contact = await msg.getContact();
    const num = String(contact?.number || contact?.id?.user || '').replace(/\D+/g, '');
    if (num && !String(contact?.id?._serialized || '').endsWith('@lid')) {
      if (from.endsWith('@lid')) lidToPhoneCache.set(from, num);
      return num;
    }
  } catch (_) {}

  // 4) فحص الحقول الداخلية إن وُجدت
  const fallbackRaw = String(msg._data?.senderObj?.id?.user || from.split('@')[0] || '').replace(/\D+/g, '');
  return fallbackRaw;
}

async function handleIncomingMessage(msg) {
  if (!AUTO_REPLY_ENABLED || !botState.ready || !client) return;
  if (!msg || msg.fromMe) return;

  const from = String(msg.from || '');
  if (!from || from.endsWith('@g.us') || from === 'status@broadcast' || from.endsWith('@newsletter')) {
    return;
  }

  const body = String(msg.body || '').trim();
  if (!body && !msg.hasMedia) return;

  if (!printhubBot.isDbConfigured()) {
    addLog('رد تلقائي', 'قاعدة البيانات غير مضبوطة في .env', from, 'warning');
    return;
  }

  const senderPhone = await resolveIncomingSenderPhone(msg);
  const registeredClient = await printhubBot.findRegisteredClient(senderPhone);

  if (!registeredClient) {
    addLog('رسالة واردة', `رقم غير مسجل في قاعدة بيانات العملاء (from: ${from} | resolved: ${senderPhone})`, senderPhone || from, 'info');
    return;
  }

  const { asksOrderStatus, asksStatement, isSalam, isGreeting } = printhubBot.detectIntents(body);
  const displayPhone = normalizePhone(senderPhone) || senderPhone;
  const targetChatId = from.endsWith('@lid') && displayPhone ? `${displayPhone}@c.us` : from;

  // 1) إذا سأل العميل عن حالة الشغل / أوامر الشغل
  if (asksOrderStatus) {
    const statusReply = await printhubBot.buildOrderStatusReply(registeredClient, { isSalam });
    if (statusReply) {
      enqueueSend(
        async () => {
          const typingMs = Math.min(5800, Math.max(3600, statusReply.length * 25));
          const stopTyping = await simulateHumanTypingForReply(msg, targetChatId, typingMs, randomInt(1000, 1700));
          try {
            await client.sendMessage(from, statusReply, { sendSeen: false });
          } finally {
            await stopTyping();
          }
          addLog('رد تلقائي (حالة الشغل)', `تم إرسال حالة أوامر الشغل للعميل: ${registeredClient.display_name}`, displayPhone, 'success');
        },
        displayPhone,
        'رد تلقائي (حالة الشغل)',
        false
      );
    }
  }

  // 2) إذا سأل العميل عن كشف حسابه أو رصيده
  if (asksStatement) {
    const rows = await printhubBot.fetchStatementRows(registeredClient);
    const caption = printhubBot.buildStatementCaption(registeredClient, { isSalam });
    const safeClientName = String(registeredClient.display_name || registeredClient.id)
      .replace(/[^\u0600-\u06FFa-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const todayStr = new Date().toISOString().slice(0, 10);
    const filename = `كشف-حساب-${safeClientName || registeredClient.id}-${todayStr}.pdf`;

    enqueueSend(
      async () => {
        const stopTyping = await simulateHumanTypingForReply(msg, targetChatId, randomInt(3200, 4600), randomInt(900, 1500));
        try {
          const pdfBase64 = await printhubBot.generateStatementPdfBase64(
            client.pupBrowser,
            registeredClient,
            rows
          );
          const media = new MessageMedia('application/pdf', pdfBase64, filename);
          await client.sendMessage(from, media, { caption, sendSeen: false });
          addLog('رد تلقائي (كشف حساب PDF)', `تم إرسال كشف حساب PDF للعميل: ${registeredClient.display_name}`, displayPhone, 'success');
        } catch (pdfErr) {
          addLog('تحذير PDF', `تعذر توليد PDF (${pdfErr.message}) — تم الإرسال نصياً`, displayPhone, 'warning');
          const fallbackText = printhubBot.buildStatementTextFallback(registeredClient, rows);
          await client.sendMessage(from, fallbackText, { sendSeen: false });
        } finally {
          await stopTyping();
        }
      },
      displayPhone,
      'رد تلقائي (كشف حساب PDF)',
      true
    );
  }

  // 3) التحية (مثل "سلام عليكم") أو الرسائل العامة -> يظهر "يكتب الآن..." ويرد كإنسان طبيعي
  if (!asksOrderStatus && !asksStatement) {
    const now = Date.now();
    if (isGreeting) {
      const lastGreeted = greetingCooldownMap.get(registeredClient.id) || 0;
      if (now - lastGreeted < GREETING_COOLDOWN_MS) {
        return;
      }
      greetingCooldownMap.set(registeredClient.id, now);
    } else {
      const lastWelcomed = welcomeCooldownMap.get(registeredClient.id) || 0;
      if (now - lastWelcomed < WELCOME_COOLDOWN_MS) {
        return;
      }
      welcomeCooldownMap.set(registeredClient.id, now);
    }

    const welcomeText = printhubBot.buildWelcomeReply(registeredClient, { isSalam });
    enqueueSend(
      async () => {
        const stopTyping = await simulateHumanTypingForReply(msg, targetChatId, randomInt(3600, 5200), randomInt(1100, 1900));
        try {
          await client.sendMessage(from, welcomeText, { sendSeen: false });
        } finally {
          await stopTyping();
        }
        addLog('ترحيب تلقائي', `تم الرد الطبيعي (مع يكتب الآن) على العميل: ${registeredClient.display_name}`, displayPhone, 'success');
      },
      displayPhone,
      'ترحيب تلقائي',
      false
    );
  }
}

// فحص دوري لصحة إطار المتصفح كل 5 دقائق لمعالجة أي انفصال مبكراً في الخلفية
setInterval(async () => {
  if (!botState.ready || !client || isRestarting) return;
  try {
    if (!client.pupBrowser || !client.pupBrowser.isConnected() || !client.pupPage) {
      throw new Error('detached Frame watchdog');
    }
    await client.pupPage.evaluate(() => 1);
  } catch (err) {
    if (isRecoverableFrameError(err)) {
      addLog('system', 'الفحص الدوري اكتشف انفصال إطار المتصفح — جاري إعادة التنشيط تلقائياً...', '-', 'warning');
      restartClient(false).catch((e) => {
        addLog('error', `فشل إعادة التنشيط التلقائي: ${e.message}`, '-', 'error');
      });
    }
  }
}, 5 * 60 * 1000);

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
 * Root & Public Status
 * ========================================================================= */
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
      time: new Date().toISOString(),
    });
  }

  return res.redirect('/admin');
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
    queue: getQueueStats(),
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
    // وضع الرسالة في الطابور الآمن مباشرة لمنع التكدس وحماية الحساب عند ضغط أكثر من جهاز
    const result = await sendTextMessage(phone, message, { waitForResult: false });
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
      caption || '',
      { waitForResult: false }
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
let cachedDbStatus = { checkedAt: 0, status: { configured: false, connected: false, error: null } };
async function getCachedDbStatus() {
  if (Date.now() - cachedDbStatus.checkedAt > 30000) {
    cachedDbStatus = {
      checkedAt: Date.now(),
      status: await printhubBot.checkDbStatus(),
    };
  }
  return cachedDbStatus.status;
}

app.get('/admin', async (req, res) => {
  const authed = isAdminAuthenticated(req);

  if (req.query.ajax === 'status') {
    if (!authed) {
      return res.status(401).json({ success: false, authenticated: false });
    }
    const dbStatus = await getCachedDbStatus();
    return res.json({
      success: true,
      authenticated: true,
      ...botState,
      autoReplyEnabled: AUTO_REPLY_ENABLED,
      dbStatus,
      queue: getQueueStats(),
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

const BASE_STYLES = `
  :root {
    --bg-canvas: hsl(38, 26%, 95%);
    --bg-sheet: hsl(40, 33%, 98.5%);
    --bg-subtle: hsl(38, 20%, 93%);
    --ink-primary: hsl(216, 28%, 12%);
    --ink-secondary: hsl(216, 14%, 34%);
    --ink-muted: hsl(216, 10%, 50%);
    --ink-hairline: hsla(216, 20%, 15%, 0.12);
    --whatsapp-accent: hsl(152, 62%, 29%);
    --whatsapp-accent-hover: hsl(152, 65%, 23%);
    --cmyk-c: hsl(195, 85%, 42%);
    --cmyk-m: hsl(338, 78%, 48%);
    --cmyk-y: hsl(45, 92%, 48%);
    --cmyk-k: hsl(216, 28%, 14%);
    --font-ar: 'IBM Plex Sans Arabic', system-ui, -apple-system, sans-serif;
    --font-en: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
    --shadow-sheet: 0 1px 2px hsla(216, 28%, 12%, 0.04), 0 12px 32px -8px hsla(216, 28%, 12%, 0.08);
  }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100dvh; background-color: var(--bg-canvas); color: var(--ink-primary);
    font-family: var(--font-ar); line-height: 1.7; display: flex; flex-direction: column;
  }
  .page-wrapper {
    width: min(100% - 2rem, 54rem); margin-inline: auto; padding-block: 2rem;
    flex: 1; display: flex; flex-direction: column; gap: 1.75rem;
  }
  .masthead {
    display: flex; align-items: center; justify-content: space-between; gap: 1rem;
    padding-bottom: 1.15rem; border-bottom: 1px solid var(--ink-hairline); flex-wrap: wrap;
  }
  .brand { display: inline-flex; align-items: center; gap: 0.85rem; text-decoration: none; color: inherit; }
  .registration-mark {
    width: 2.35rem; height: 2.35rem; display: grid; place-items: center;
    background: var(--ink-primary); color: var(--bg-sheet); border-radius: 6px; font-weight: 700;
  }
  .brand-titles { display: flex; flex-direction: column; }
  .brand-en { font-family: var(--font-en); font-weight: 700; font-size: 1rem; letter-spacing: 0.05em; text-transform: uppercase; }
  .brand-ar { font-size: 0.84rem; color: var(--ink-secondary); }
  .press-sheet {
    background: var(--bg-sheet); border: 1px solid var(--ink-hairline);
    border-radius: 8px; padding: 2rem; box-shadow: var(--shadow-sheet);
  }
  .sheet-header-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.25rem; }
  .sheet-kicker { font-size: 0.85rem; font-weight: 600; color: var(--ink-muted); }
  .cmyk-bar { display: inline-flex; gap: 4px; }
  .cmyk-swatch { width: 10px; height: 10px; border-radius: 1px; }
  .cmyk-swatch.c { background: var(--cmyk-c); }
  .cmyk-swatch.m { background: var(--cmyk-m); }
  .cmyk-swatch.y { background: var(--cmyk-y); }
  .cmyk-swatch.k { background: var(--cmyk-k); }
  .btn-whatsapp {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem;
    background: var(--whatsapp-accent); color: #fff; font-family: var(--font-ar);
    font-size: 0.96rem; font-weight: 600; padding: 0.78rem 1.4rem; border-radius: 6px;
    border: none; cursor: pointer; text-decoration: none;
  }
  .btn-whatsapp:hover { background: var(--whatsapp-accent-hover); }
  .btn-whatsapp:disabled { opacity: 0.65; cursor: not-allowed; }
`;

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
  <style>
    ${BASE_STYLES}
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
      <a href="/admin" class="brand">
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
  <style>
    ${BASE_STYLES}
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
    .queue-grid {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.85rem; margin-top: 0.95rem;
    }
    @media (max-width: 760px) { .queue-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .queue-stat {
      background: var(--bg-subtle); border: 1px solid var(--ink-hairline);
      border-radius: 8px; padding: 0.8rem 0.95rem;
    }
    .queue-stat-label { font-size: 0.78rem; color: var(--ink-muted); margin-bottom: 0.25rem; }
    .queue-stat-val { font-size: 1.2rem; font-weight: 700; color: var(--ink-primary); }
    .queue-status-line {
      margin-top: 0.9rem; padding: 0.6rem 0.9rem; border-radius: 6px;
      background: #fff; border: 1px solid var(--ink-hairline);
      font-size: 0.88rem; color: var(--ink-secondary);
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;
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
          <div style="display:flex; flex-wrap:wrap; gap:0.4rem;">
            <span id="db-badge" class="badge badge-init">قاعدة البيانات: جاري الفحص...</span>
            <span id="status-badge" class="badge badge-init">جاري الفحص...</span>
          </div>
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

    <!-- منظم الإرسال وحماية الحساب -->
    <div class="card-box">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
        <div>
          <h2 style="font-size:1.15rem;">منظم الإرسال وحماية الحساب (Anti-Ban Queue)</h2>
          <p style="color:var(--ink-secondary); font-size:0.84rem;">
            يرتب الرسائل والفواتير الواردة من كل الأجهزة في طابور واحد بتوزيع عادل بين العملاء وفواصل زمنية طبيعية لتجنب تقييد رقم الواتساب.
          </p>
        </div>
        <span id="queue-badge" class="badge badge-ready">الطابور فارغ</span>
      </div>

      <div class="queue-grid">
        <div class="queue-stat">
          <div class="queue-stat-label">قيد الانتظار بالطابور</div>
          <div class="queue-stat-val" id="q-pending">0</div>
        </div>
        <div class="queue-stat">
          <div class="queue-stat-label">المرسل آخر ساعة</div>
          <div class="queue-stat-val" id="q-hourly">0 / 120</div>
        </div>
        <div class="queue-stat">
          <div class="queue-stat-label">الفاصل العشوائي</div>
          <div class="queue-stat-val" id="q-delay">6–12 ث</div>
        </div>
        <div class="queue-stat">
          <div class="queue-stat-label">إجمالي المرسل منذ التشغيل</div>
          <div class="queue-stat-val" id="q-total">0</div>
        </div>
      </div>

      <div class="queue-status-line">
        <span>الحالة الحالية: <strong id="q-status-text">جاهز (الطابور فارغ)</strong></span>
        <span id="q-next-send" style="color:var(--ink-muted); font-size:0.84rem;"></span>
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
      var dbBadge = document.getElementById('db-badge');
      var container = document.getElementById('qr-container');

      if (dbBadge && data.dbStatus) {
        if (!data.dbStatus.configured) {
          dbBadge.className = 'badge badge-qr';
          dbBadge.textContent = 'قاعدة البيانات: غير مضبوطة في .env ⚠️';
          dbBadge.title = data.dbStatus.error || '';
        } else if (data.dbStatus.connected) {
          dbBadge.className = 'badge badge-ready';
          dbBadge.textContent = 'قاعدة بيانات PrintHub: متصلة ✅';
          dbBadge.title = 'الرد التلقائي للعملاء المسجلين مفعل';
        } else {
          dbBadge.className = 'badge badge-err';
          dbBadge.textContent = 'قاعدة البيانات: خطأ اتصال ❌';
          dbBadge.title = data.dbStatus.error || '';
        }
      }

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

      if (data.queue) {
        var q = data.queue;
        var qBadge = document.getElementById('queue-badge');
        var qPending = document.getElementById('q-pending');
        var qHourly = document.getElementById('q-hourly');
        var qDelay = document.getElementById('q-delay');
        var qTotal = document.getElementById('q-total');
        var qStatusText = document.getElementById('q-status-text');
        var qNextSend = document.getElementById('q-next-send');

        if (qPending) qPending.textContent = String(q.pending || 0);
        if (qHourly) qHourly.textContent = String(q.sentLastHour || 0) + ' / ' + String(q.maxPerHour || 120);
        if (qDelay) qDelay.textContent = String(q.minDelaySec || 6) + '–' + String(q.maxDelaySec || 12) + ' ث';
        if (qTotal) qTotal.textContent = String(q.totalSentSinceBoot || 0);
        if (qStatusText) qStatusText.textContent = q.statusText || 'جاهز';

        if (qNextSend) {
          qNextSend.textContent = q.nextSendInSec > 0
            ? ('الإرسال التالي خلال ' + q.nextSendInSec + ' ثانية')
            : (q.processing ? 'جاري التنفيذ الآن...' : 'لا توجد رسائل معلقة');
        }

        if (qBadge) {
          if ((q.sentLastHour || 0) >= (q.maxPerHour || 120)) {
            qBadge.className = 'badge badge-err';
            qBadge.textContent = 'استراحة حد الساعة 🛡️';
          } else if (q.pending > 0 || q.processing) {
            qBadge.className = 'badge badge-qr';
            qBadge.textContent = 'جاري تنظيم الإرسال (' + (q.pending || 0) + ' بالانتظار) ⏳';
          } else {
            qBadge.className = 'badge badge-ready';
            qBadge.textContent = 'جاهز (الطابور فارغ) ✅';
          }
        }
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
