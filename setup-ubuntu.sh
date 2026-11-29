#!/usr/bin/env bash
set -e

echo "=================================================="
echo "  تجهيز سيرفر واتساب مطبعة New Track على Ubuntu"
echo "=================================================="

# 1) تثبيت المكتبات الأساسية ومتصفح Chromium اللازم لـ whatsapp-web.js
if command -v apt-get >/dev/null 2>&1; then
  echo "[1/5] تحديث الحزم وتثبيت متطلبات Chromium..."
  sudo apt-get update -y
  sudo apt-get install -y \
    curl git ca-certificates fonts-liberation fonts-noto-color-emoji \
    libasound2t64 || sudo apt-get install -y libasound2 || true
  sudo apt-get install -y \
    libatk-bridge2.0-0 libatk1.0-0 libc6 libcairo2 libcups2 \
    libdbus-1-3 libexpat1 libfontconfig1 libgbm1 libgcc1 \
    libglib2.0-0 libgtk-3-0 libnspr4 libnss3 libpango-1.0-0 \
    libpangocairo-1.0-0 libstdc++6 libx11-6 libx11-xcb1 libxcb1 \
    libxcomposite1 libxcursor1 libxdamage1 libxext6 libxfixes3 \
    libxi6 libxrandr2 libxrender1 libxss1 libxtst6 lsb-release \
    wget xdg-utils

  if ! command -v google-chrome-stable >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1 && ! command -v chromium >/dev/null 2>&1; then
    echo "تثبيت متصفح Google Chrome Stable..."
    wget -q -O /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
    sudo apt-get install -y /tmp/google-chrome.deb
    rm -f /tmp/google-chrome.deb
  fi
fi

# 2) تثبيت Node.js 20 إذا لم يكن مثبتاً
if ! command -v node >/dev/null 2>&1; then
  echo "[2/5] تثبيت Node.js 20 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "[2/5] Node.js مثبت بالفعل: $(node -v)"
fi

# 3) تثبيت PM2 عالمياً إذا لم يكن مثبتاً
if ! command -v pm2 >/dev/null 2>&1; then
  echo "[3/5] تثبيت PM2..."
  sudo npm install -g pm2
else
  echo "[3/5] PM2 مثبت بالفعل"
fi

# 4) تثبيت حزم المشروع وتجهيز ملف .env
echo "[4/5] تثبيت حزم npm..."
npm install

if [ ! -f .env ]; then
  cp .env.example .env
  echo "تم إنشاء ملف .env من .env.example — تأكد من مراجعة ADMIN_PASSWORD و API_KEY داخله."
fi

# 5) تشغيل السيرفر عبر PM2 وحفظه ليعمل تلقائياً عند إعادة تشغيل السيرفر
echo "[5/5] تشغيل خدمة newtrack-whatsapp عبر PM2..."
pm2 delete newtrack-whatsapp >/dev/null 2>&1 || true
pm2 start ecosystem.config.cjs
pm2 save

echo "=================================================="
echo "✅ تم التشغيل بنجاح!"
echo "افتح الرابط التالي لمسح رمز الـ QR Code:"
echo "https://newtrack.transyshub.tech/admin"
echo "=================================================="
