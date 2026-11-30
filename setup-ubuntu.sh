#!/usr/bin/env bash
set -e

echo "=================================================="
echo "  تجهيز سيرفر واتساب مطبعة New Track على Ubuntu"
echo "=================================================="

# 1) فحص متصفح Chrome / Chromium
if command -v google-chrome-stable >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 || command -v chromium >/dev/null 2>&1; then
  echo "[1/6] متصفح Chrome/Chromium مثبت وجاهز بالفعل ✅"
elif command -v apt-get >/dev/null 2>&1; then
  echo "[1/6] تثبيت متصفح Google Chrome..."
  sudo apt-get update --allow-releaseinfo-change -y || true
  sudo apt-get install -y wget ca-certificates fonts-liberation libgbm1 libnss3 libxss1 libasound2t64 || \
  sudo apt-get install -y wget ca-certificates fonts-liberation libgbm1 libnss3 libxss1 libasound2 || true
  wget -q -O /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  sudo apt-get install -y /tmp/google-chrome.deb || sudo dpkg -i /tmp/google-chrome.deb || sudo apt-get install -f -y
  rm -f /tmp/google-chrome.deb
fi

# 2) فحص Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "[2/6] تثبيت Node.js 20 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "[2/6] Node.js مثبت بالفعل: $(node -v) ✅"
fi

# 3) فحص PM2
if ! command -v pm2 >/dev/null 2>&1; then
  echo "[3/6] تثبيت PM2..."
  sudo npm install -g pm2
else
  echo "[3/6] PM2 مثبت بالفعل ✅"
fi

# 4) تثبيت حزم المشروع وتجهيز ملف .env على بورت 3045 المخصص
echo "[4/6] فحص حزم npm وملف .env..."
npm install --no-audit --no-fund

if [ ! -f .env ]; then
  cp .env.example .env
  echo "تم إنشاء ملف .env تلقائياً ✅"
else
  sed -i 's/^PORT=3001/PORT=3045/' .env
fi

APP_PORT=$(grep -E '^PORT=' .env | head -n1 | cut -d'=' -f2 | tr -d '[:space:]')
APP_PORT=${APP_PORT:-3045}

# 5) تشغيل السيرفر عبر PM2 وحفظه
echo "[5/6] تشغيل خدمة newtrack-whatsapp على بورت ${APP_PORT} عبر PM2..."
pm2 delete newtrack-whatsapp >/dev/null 2>&1 || true
pm2 start ecosystem.config.cjs --update-env
pm2 save

sleep 2
echo "فحص استجابة المحرك الداخلي على 127.0.0.1:${APP_PORT}:"
curl -s "http://127.0.0.1:${APP_PORT}/api/public-status" || pm2 logs newtrack-whatsapp --lines 20 --nostream
echo ""

# 6) ربط Nginx تلقائياً بـ Reverse Proxy إلى بورت Node.js مع الحفاظ الكامل على شهادة SSL
echo "[6/6] ضبط إعدادات Nginx لدومين newtrack.transyshub.tech..."
APP_PORT="${APP_PORT}" node -e '
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const domain = "newtrack.transyshub.tech";
const port = process.env.APP_PORT || "3045";
const dirs = ["/etc/nginx/sites-enabled", "/etc/nginx/conf.d", "/etc/nginx/sites-available"];
let targetFile = null;

for (const dir of dirs) {
  if (!fs.existsSync(dir)) continue;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    try {
      const real = fs.realpathSync(full);
      if (fs.statSync(real).isFile()) {
        const content = fs.readFileSync(real, "utf8");
        if (content.includes(domain)) {
          targetFile = real;
          break;
        }
      }
    } catch (_) {}
  }
  if (targetFile) break;
}

if (!targetFile) {
  console.log("⚠️ لم يتم العثور على ملف Nginx خاص بـ " + domain + " تلقائياً.");
  process.exit(0);
}

console.log("تم العثور على ملف Nginx: " + targetFile);
const original = fs.readFileSync(targetFile, "utf8");
fs.writeFileSync("/root/newtrack-nginx.backup.conf", original, "utf8");

function findServerBlocks(text) {
  const blocks = [];
  const regex = /(^|\n)[ \t]*server[ \t]*\{/g;
  let match;
  let searchFrom = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index < searchFrom) continue;
    const blockStart = match.index + (match[1] ? match[1].length : 0);
    const openBrace = text.indexOf("{", blockStart);
    let depth = 0;
    let inComment = false;
    let end = openBrace;
    for (; end < text.length; end++) {
      const ch = text[end];
      if (ch === "#") inComment = true;
      else if (ch === "\n") inComment = false;
      else if (!inComment) {
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
    }
    blocks.push({ start: blockStart, end: end + 1, content: text.slice(blockStart, end + 1) });
    searchFrom = end + 1;
  }
  return blocks;
}

const blocks = findServerBlocks(original);
let result = "";
let cursor = 0;

for (const b of blocks) {
  result += original.slice(cursor, b.start);
  cursor = b.end;

  if (!b.content.includes(domain) || /return\s+301\s+https:/i.test(b.content)) {
    result += b.content;
    continue;
  }

  const inner = b.content.slice(b.content.indexOf("{") + 1, b.content.lastIndexOf("}"));
  const keptLines = [];
  for (const rawLine of inner.split("\n")) {
    const clean = rawLine.replace(/#.*$/, "").trim();
    if (
      clean.startsWith("listen ") ||
      clean.startsWith("server_name ") ||
      clean.startsWith("ssl_") ||
      (clean.startsWith("include ") && clean.includes("letsencrypt")) ||
      clean.startsWith("access_log ") ||
      clean.startsWith("error_log ")
    ) {
      keptLines.push("    " + rawLine.trim());
    }
  }

  result += [
    "server {",
    ...keptLines,
    "",
    "    client_max_body_size 50M;",
    "",
    "    location / {",
    "        proxy_pass http://127.0.0.1:" + port + ";",
    "        proxy_http_version 1.1;",
    "        proxy_set_header Upgrade $http_upgrade;",
    "        proxy_set_header Connection \"upgrade\";",
    "        proxy_set_header Host $host;",
    "        proxy_set_header X-Real-IP $remote_addr;",
    "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
    "        proxy_set_header X-Forwarded-Proto $scheme;",
    "        proxy_read_timeout 90s;",
    "    }",
    "}"
  ].join("\n");
}
result += original.slice(cursor);

fs.writeFileSync(targetFile, result.trim() + "\n", "utf8");
try {
  execSync("nginx -t", { stdio: "inherit" });
  execSync("systemctl reload nginx", { stdio: "inherit" });
  console.log("✅ تم ربط Nginx ببورت " + port + " وإعادة تحميله بنجاح!");
} catch (err) {
  console.error("❌ فشل اختبار Nginx — استعادة النسخة الاحتياطية...");
  fs.writeFileSync(targetFile, original, "utf8");
}
'

echo "=================================================="
echo "✅ اكتمل الإعداد بنجاح!"
echo "افتح الآن: https://newtrack.transyshub.tech/admin"
echo "=================================================="
