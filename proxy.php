<?php
declare(strict_types=1);

/**
 * جسر عكسي خفيف (Reverse Proxy) يعمل تلقائياً في حال كان الدومين مربوطاً بـ Nginx/Apache PHP
 * بدون الحاجة لتعديل إعدادات السيرفر، ويمرر الطلبات داخلياً إلى محرك Node.js (PM2).
 */
function proxyToWhatsappNode(string $targetPath): void
{
    $port = 3001;
    $envFile = __DIR__ . '/.env';
    if (is_file($envFile)) {
        $lines = file($envFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [];
        foreach ($lines as $line) {
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#')) {
                continue;
            }
            if (preg_match('/^PORT\s*=\s*(\d+)/', $line, $m)) {
                $port = (int) $m[1];
                break;
            }
        }
    }

    $query = $_SERVER['QUERY_STRING'] ?? '';
    $url = "http://127.0.0.1:{$port}{$targetPath}" . ($query !== '' ? "?{$query}" : '');

    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $rawBody = file_get_contents('php://input') ?: '';

    $forwardHeaders = [];
    if (!empty($_SERVER['CONTENT_TYPE'])) {
        $forwardHeaders[] = 'Content-Type: ' . $_SERVER['CONTENT_TYPE'];
    }
    if (!empty($_SERVER['HTTP_COOKIE'])) {
        $forwardHeaders[] = 'Cookie: ' . $_SERVER['HTTP_COOKIE'];
    }
    if (!empty($_SERVER['HTTP_X_API_KEY'])) {
        $forwardHeaders[] = 'X-API-Key: ' . $_SERVER['HTTP_X_API_KEY'];
    }
    if (!empty($_SERVER['HTTP_AUTHORIZATION'])) {
        $forwardHeaders[] = 'Authorization: ' . $_SERVER['HTTP_AUTHORIZATION'];
    }
    if (!empty($_SERVER['REMOTE_ADDR'])) {
        $forwardHeaders[] = 'X-Forwarded-For: ' . $_SERVER['REMOTE_ADDR'];
    }

    $responseHeaders = [];
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT        => 45,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER     => $forwardHeaders,
        CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$responseHeaders): int {
            $trimmed = trim($headerLine);
            if ($trimmed !== '' && str_contains($trimmed, ':')) {
                [$name, $val] = explode(':', $trimmed, 2);
                $lower = strtolower(trim($name));
                if (in_array($lower, ['content-type', 'set-cookie', 'location'], true)) {
                    $responseHeaders[] = [trim($name), trim($val), $lower !== 'set-cookie'];
                }
            }
            return strlen($headerLine);
        },
    ]);

    if ($method !== 'GET' && $method !== 'HEAD') {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $rawBody);
    }

    $responseBody = curl_exec($ch);
    $curlErr = curl_error($ch);
    $statusCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    if ($responseBody === false || $statusCode === 0) {
        http_response_code(503);
        if (str_starts_with($targetPath, '/api/')) {
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode([
                'success' => false,
                'error'   => 'محرك الواتساب (Node.js / PM2) غير قيد التشغيل على السيرفر حالياً: ' . $curlErr,
            ], JSON_UNESCAPED_UNICODE);
        } else {
            header('Content-Type: text/html; charset=utf-8');
            echo '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>المحرك متوقف</title></head>';
            echo '<body style="font-family:sans-serif;padding:2rem;text-align:center;">';
            echo '<h2>محرك الواتساب (PM2) غير قيد التشغيل حالياً</h2>';
            echo '<p>يرجى الدخول إلى الـ VPS وتشغيل الأمر: <code dir="ltr">bash setup-ubuntu.sh</code> أو <code dir="ltr">pm2 start ecosystem.config.cjs</code></p>';
            echo '</body></html>';
        }
        exit;
    }

    http_response_code($statusCode);
    foreach ($responseHeaders as [$hName, $hVal, $replace]) {
        header("{$hName}: {$hVal}", $replace);
    }
    echo $responseBody;
    exit;
}
