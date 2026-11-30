#!/usr/bin/env bash
set -e

echo "=================================================="
echo "  تجهيز سيرفر واتساب مطبعة New Track على Ubuntu"
echo "=================================================="

# 1) فحص متصفح Chrome / Chromium وتثبيته فقط عند الحاجة (مع تخطي خطأ PPA القديم)
if command -v google-chrome-stable >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 || command -v chromium >/dev/null 2>&1; then
  echo "[1/5] متصفح Chrome/Chromium مثبت وجاهز بالفعل ✅"
elif command -v apt-get >/dev/null 2>&1; then
  echo "[1/5] تحديث الحزم وتثبيت متصفح Google Chrome..."
  sudo apt-get update --allow-releaseinfo-change -y || true
  sudo apt-get install -y wget ca-certificates fonts-liberation libgbm1 libnss3 libxss1 libasound2t64 || \
  sudo apt-get install -y wget ca-certificates fonts-liberation libgbm1 libnss3 libxss1 libasound2 || true
  wget -q -O /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  sudo apt-get install -y /tmp/google-chrome.deb || sudo dpkg -i /tmp/google-chrome.deb || sudo apt-get install -f -y
  rm -f /tmp/google-chrome.deb
fi

# 2) فحص Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "[2/5] تثبيت Node.js 20 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "[2/5] Node.js مثبت بالفعل: $(node -v) ✅"
fi

# 3) فحص PM2
if ! command -v pm2 >/dev/null 2>&1; then
  echo "[3/5] تثبيت PM2..."
  sudo npm install -g pm2
else
  echo "[3/5] PM2 مثبت بالفعل ✅"
fi

# 4) تثبيت حزم المشروع وتجهيز ملف .env
echo "[4/5] تثبيت حزم npm (قد يستغرق دقيقة في المرة الأولى)..."
npm install --no-audit --no-fund

if [ ! -f .env ]; then
  cp .env.example .env
  echo "تم إنشاء ملف .env تلقائياً من .env.example ✅"
fi

# 5) تشغيل السيرفر عبر PM2 وحفظه
echo "[5/5] تشغيل خدمة newtrack-whatsapp عبر PM2..."
pm2 delete newtrack-whatsapp >/dev/null 2>&1 || true
pm2 start ecosystem.config.cjs
pm2 save

echo "=================================================="
echo "✅ تم التشغيل بنجاح!"
echo "افتح الرابط التالي لمسح رمز الـ QR Code:"
echo "https://newtrack.transyshub.tech/admin"
echo "=================================================="
