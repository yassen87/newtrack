<?php

/**
 * جسر عكسي متوافق مع جميع إصدارات PHP (7.x / 8.x) وبدون الحاجة لإضافة php-curl
 * يمرر طلبات /admin و /api/* إلى محرك Node.js (PM2) على البورت المحلي.
 */
function proxyToWhatsappNode($targetPath)
{
    $port = 3045;
    $envFile = __DIR__ . '/.env';
    if (is_file($envFile)) {
        $lines = @file($envFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
        if (is_array($lines)) {
            foreach ($lines as $line) {
                $line = trim($line);
                if ($line === '' || strpos($line, '#') === 0) {
                    continue;
                }
                if (preg_match('/^PORT\s*=\s*(\d+)/', $line, $m)) {
                    $port = (int) $m[1];
                    break;
                }
            }
        }
    }

    $query = isset($_SERVER['QUERY_STRING']) ? $_SERVER['QUERY_STRING'] : '';
    $url = 'http://127.0.0.1:' . $port . $targetPath . ($query !== '' ? '?' . $query : '');
    $method = strtoupper(isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET');
    $rawBody = file_get_contents('php://input');
    if ($rawBody === false) {
        $rawBody = '';
    }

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

    $statusCode = 0;
    $responseBody = false;
    $responseHeaders = [];
    $errorMsg = '';

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_FOLLOWLOCATION, false);
        curl_setopt($ch, CURLOPT_TIMEOUT, 45);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
        curl_setopt($ch, CURLOPT_HTTPHEADER, $forwardHeaders);
        curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($curl, $headerLine) use (&$responseHeaders) {
            $trimmed = trim($headerLine);
            $colonPos = strpos($trimmed, ':');
            if ($trimmed !== '' && $colonPos !== false) {
                $name = trim(substr($trimmed, 0, $colonPos));
                $val = trim(substr($trimmed, $colonPos + 1));
                $lower = strtolower($name);
                if (in_array($lower, ['content-type', 'set-cookie', 'location'], true)) {
                    $responseHeaders[] = [$name, $val, $lower !== 'set-cookie'];
                }
            }
            return strlen($headerLine);
        });

        if ($method !== 'GET' && $method !== 'HEAD') {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $rawBody);
        }

        $responseBody = curl_exec($ch);
        $errorMsg = curl_error($ch);
        $statusCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
    } else {
        $httpOpts = [
            'method'          => $method,
            'header'          => implode("\r\n", $forwardHeaders),
            'timeout'         => 45,
            'ignore_errors'   => true,
            'follow_location' => 0,
        ];
        if ($method !== 'GET' && $method !== 'HEAD') {
            $httpOpts['content'] = $rawBody;
        }

        $context = stream_context_create(['http' => $httpOpts]);
        $responseBody = @file_get_contents($url, false, $context);

        if (isset($http_response_header) && is_array($http_response_header)) {
            foreach ($http_response_header as $headerLine) {
                if (preg_match('#^HTTP/\S+\s+(\d{3})#i', $headerLine, $m)) {
                    $statusCode = (int) $m[1];
                    continue;
                }
                $colonPos = strpos($headerLine, ':');
                if ($colonPos !== false) {
                    $name = trim(substr($headerLine, 0, $colonPos));
                    $val = trim(substr($headerLine, $colonPos + 1));
                    $lower = strtolower($name);
                    if (in_array($lower, ['content-type', 'set-cookie', 'location'], true)) {
                        $responseHeaders[] = [$name, $val, $lower !== 'set-cookie'];
                    }
                }
            }
        } else {
            $lastErr = error_get_last();
            $errorMsg = isset($lastErr['message']) ? $lastErr['message'] : 'Connection refused';
        }
    }

    if ($responseBody === false || $statusCode === 0) {
        http_response_code(503);
        if (strpos($targetPath, '/api/') === 0) {
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode([
                'success' => false,
                'error'   => 'محرك الواتساب (PM2) متوقف حالياً على السيرفر: ' . $errorMsg,
            ], JSON_UNESCAPED_UNICODE);
        } else {
            header('Content-Type: text/html; charset=utf-8');
            echo '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>محرك الواتساب متوقف</title></head>';
            echo '<body style="font-family:sans-serif;padding:2.5rem;text-align:center;background:#f7f4ee;color:#161d27;">';
            echo '<div style="max-width:560px;margin:2rem auto;background:#fff;padding:2rem;border-radius:8px;border:1px solid #ddd;">';
            echo '<h2 style="margin-bottom:0.8rem;">⏳ محرك الواتساب (PM2) غير قيد التشغيل بعد</h2>';
            echo '<p style="margin-bottom:1rem;color:#444;">ادخل على السيرفر بـ SSH داخل مسار <code dir="ltr">/var/www/html/newtrack</code> وشغّل:</p>';
            echo '<pre dir="ltr" style="background:#161d27;color:#dcfce7;padding:1rem;border-radius:6px;text-align:left;overflow:auto;">git pull origin main && bash setup-ubuntu.sh</pre>';
            echo '</div></body></html>';
        }
        exit;
    }

    http_response_code($statusCode);
    foreach ($responseHeaders as $hdr) {
        header($hdr[0] . ': ' . $hdr[1], $hdr[2]);
    }
    echo $responseBody;
    exit;
}
