const os = require('os');

// Danh sách các header thường do reverse proxy / Cloudflare Tunnel gắn thêm
const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-forwarded-server',
  'cf-connecting-ip',
  'cf-ray',
  'cf-visitor',
  'cf-ipcountry',
  'cf-ew-via',
  'cdn-loop',
  'forwarded',
  'x-real-ip',
  'true-client-ip',
  'via',
  'x-cluster-client-ip',
  'ngrok-skip-browser-warning',
  'x-ngrok-client-ip',
  'fly-client-ip'
];

// Kiểm tra địa chỉ IP có phải loopback (máy nội bộ) hay không
function isLoopbackAddress(address) {
  if (!address) return false;
  const normalized = String(address).trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

// Tách hostname từ header Host (hỗ trợ cả IPv6 [::1]:3000)
function extractHostName(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return '';
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed || trimmed.includes(',') || /\s/.test(trimmed)) return '';

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return '';
    return trimmed.slice(0, closeIdx + 1);
  }
  return trimmed.split(':')[0];
}

// Kiểm tra Host có phải localhost / 127.0.0.1 / [::1]
function isLocalHostHeader(hostHeader) {
  const hostName = extractHostName(hostHeader);
  return hostName === 'localhost' || hostName === '127.0.0.1' || hostName === '[::1]';
}

// Kiểm tra Origin (nếu trình duyệt có gửi) cũng phải thuộc localhost
function isLocalOriginHeader(originHeader) {
  if (!originHeader) return true;
  try {
    const url = new URL(originHeader);
    const hostName = url.hostname.toLowerCase();
    return hostName === 'localhost' || hostName === '127.0.0.1' || hostName === '::1' || hostName === '[::1]';
  } catch {
    return false;
  }
}

// Kiểm tra xem có bất kỳ header proxy/tunnel nào xuất hiện hay không
function hasProxyHeaders(headers) {
  if (!headers || typeof headers !== 'object') return false;
  for (const key of PROXY_HEADERS) {
    if (headers[key] !== undefined && headers[key] !== '') {
      return key;
    }
  }
  return false;
}

/**
 * Xác thực request/handshake có thật sự đến trực tiếp từ máy chủ chạy Admin hay không.
 * Lưu lượng qua Cloudflare Tunnel cũng đi từ 127.0.0.1 nên BẮT BUỘC kiểm tra đủ:
 * 1) remoteAddress là loopback
 * 2) không có header proxy/tunnel (X-Forwarded-For, Cf-Connecting-Ip, ...)
 * 3) Host phải là localhost / 127.0.0.1 / [::1]
 * 4) Origin (nếu có) phải là localhost
 */
function verifyLocalAdminSource({ remoteAddress, headers }) {
  if (!isLoopbackAddress(remoteAddress)) {
    return { ok: false, reason: 'Chỉ máy chủ chạy server mới được truy cập trang Admin.' };
  }

  const proxyHeader = hasProxyHeaders(headers);
  if (proxyHeader) {
    return { ok: false, reason: `Từ chối truy cập Admin qua proxy/đường hầm (${proxyHeader}).` };
  }

  if (!isLocalHostHeader(headers?.host)) {
    return { ok: false, reason: 'Header Host không hợp lệ để vào Admin (chỉ chấp nhận localhost/127.0.0.1).' };
  }

  if (!isLocalOriginHeader(headers?.origin)) {
    return { ok: false, reason: 'Header Origin không thuộc máy nội bộ.' };
  }

  return { ok: true };
}

// Middleware Express bảo vệ mọi route và API của Admin
function requireLocalAdmin(req, res, next) {
  const remoteAddress = req.socket?.remoteAddress || req.connection?.remoteAddress;
  const check = verifyLocalAdminSource({
    remoteAddress,
    headers: req.headers
  });

  if (!check.ok) {
    res.status(403);
    const fullUrl = req.originalUrl || req.url || req.path || '';
    if (fullUrl.startsWith('/api/')) {
      return res.json({ error: check.reason });
    }
    return res.send(
      `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>403 - Không có quyền truy cập</title></head>` +
      `<body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:2rem;">` +
      `<h1>403 - Truy cập bị từ chối</h1><p>${check.reason}</p>` +
      `<p>Nếu bạn là người chơi, hãy quay lại <a href="/" style="color:#38bdf8;">trang vào phòng</a>.</p></body></html>`
    );
  }

  return next();
}

// Phát hiện danh sách IP LAN/Hotspot của máy tính để tạo link & QR cho người chơi
function getLocalIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const list = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const lowerName = name.toLowerCase();
        const isVirtual =
          lowerName.includes('vmware') ||
          lowerName.includes('virtualbox') ||
          lowerName.includes('vethernet') ||
          lowerName.includes('wsl') ||
          lowerName.includes('hyper-v') ||
          lowerName.includes('docker') ||
          lowerName.includes('loopback');
        list.push({ name, address: addr.address, isVirtual });
      }
    }
  }

  // Ưu tiên card Wi-Fi / Hotspot / Ethernet vật lý lên đầu
  list.sort((a, b) => {
    if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1;
    const score = (item) => {
      const n = item.name.toLowerCase();
      if (n.includes('wi-fi') || n.includes('wifi') || n.includes('wlan')) return 0;
      if (n.includes('local area connection*')) return 1; // Windows Mobile Hotspot thường tên này
      if (n.includes('ethernet')) return 2;
      return 3;
    };
    return score(a) - score(b);
  });

  return list;
}

/**
 * Middleware bảo vệ Admin linh hoạt:
 * - Nếu adminPassword được truyền vào (deploy trên cloud): dùng HTTP Basic Auth
 * - Nếu không (chạy local): dùng requireLocalAdmin như cũ
 */
function requireAdminAccess(adminPassword) {
  if (adminPassword && typeof adminPassword === 'string' && adminPassword.length > 0) {
    // Chế độ Cloud: Basic Auth với tên người dùng "admin" và mật khẩu từ env
    return function (req, res, next) {
      const auth = req.headers['authorization'];
      if (!auth || !auth.startsWith('Basic ')) {
        res.set('WWW-Authenticate', 'Basic realm="Ma Soi Admin"');
        const fullUrl = req.originalUrl || req.url || req.path || '';
        if (fullUrl.startsWith('/api/')) {
          return res.status(401).json({ error: 'Cần xác thực để vào Admin.' });
        }
        return res.status(401).send(
          `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>401 - Cần xác thực</title></head>` +
          `<body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:2rem;">` +
          `<h1>401 - Cần xác thực Admin</h1><p>Vui lòng nhập mật khẩu Admin.</p></body></html>`
        );
      }
      const encoded = auth.slice('Basic '.length).trim();
      const decoded = Buffer.from(encoded, 'base64').toString('utf8');
      const sepIdx = decoded.indexOf(':');
      const user = sepIdx >= 0 ? decoded.slice(0, sepIdx) : decoded;
      const pass = sepIdx >= 0 ? decoded.slice(sepIdx + 1) : '';
      if (user === 'admin' && pass === adminPassword) {
        return next();
      }
      res.set('WWW-Authenticate', 'Basic realm="Ma Soi Admin"');
      const fullUrl = req.originalUrl || req.url || req.path || '';
      if (fullUrl.startsWith('/api/')) {
        return res.status(401).json({ error: 'Sai mật khẩu Admin.' });
      }
      return res.status(401).send(
        `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>401 - Sai mật khẩu</title></head>` +
        `<body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:2rem;">` +
        `<h1>401 - Sai mật khẩu</h1><p>Mật khẩu Admin không đúng.</p></body></html>`
      );
    };
  }
  // Chế độ Local: giữ nguyên kiểm tra loopback như cũ
  return requireLocalAdmin;
}

module.exports = {
  PROXY_HEADERS,
  isLoopbackAddress,
  isLocalHostHeader,
  hasProxyHeaders,
  verifyLocalAdminSource,
  requireLocalAdmin,
  requireAdminAccess,
  getLocalIPv4Addresses
};
