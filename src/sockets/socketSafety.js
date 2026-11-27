/**
 * Tiện ích bảo vệ Socket.IO:
 * - Bọc mọi handler bằng safeHandler (chống payload null/sai kiểu + bắt mọi lỗi sync/async).
 * - Kiểm tra kiểu và độ dài trường đầu vào.
 * - Giới hạn tốc độ gửi lệnh (rate limiter) cho chat, vote và hành động đêm.
 */

function isPlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Bọc handler Socket.IO: chuẩn hóa payload không phải plain object thành {},
 * bắt toàn bộ lỗi đồng bộ/bất đồng bộ và trả thông báo lỗi an toàn về client.
 */
function safeHandler(socket, errorEvent, fn) {
  return (rawPayload) => {
    const payload = isPlainObject(rawPayload) ? rawPayload : {};
    try {
      const result = fn(payload);
      if (result && typeof result.then === 'function') {
        result.catch((err) => {
          console.error('[socket] Lỗi bất đồng bộ trong handler:', err);
          socket.emit(errorEvent, { message: 'Dữ liệu hoặc thao tác không hợp lệ.' });
        });
      }
    } catch (err) {
      console.error('[socket] Lỗi đồng bộ trong handler:', err);
      socket.emit(errorEvent, { message: 'Dữ liệu hoặc thao tác không hợp lệ.' });
    }
  };
}

function readOptionalString(obj, key, maxLen = 128) {
  const val = obj[key];
  if (val === undefined || val === null) {
    return { ok: true, value: undefined };
  }
  if (typeof val !== 'string') {
    return { ok: false, error: `Trường "${key}" phải là chuỗi hợp lệ.` };
  }
  if (val.length > maxLen) {
    return { ok: false, error: `Trường "${key}" vượt quá độ dài tối đa (${maxLen} ký tự).` };
  }
  return { ok: true, value: val };
}

function readStringArray(obj, key, { maxItems = 10, maxItemLen = 64 } = {}) {
  const val = obj[key];
  if (val === undefined || val === null) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(val)) {
    return { ok: false, error: `Trường "${key}" phải là danh sách.` };
  }
  if (val.length > maxItems) {
    return { ok: false, error: `Danh sách "${key}" vượt quá ${maxItems} phần tử.` };
  }
  for (let i = 0; i < val.length; i += 1) {
    if (typeof val[i] !== 'string' || val[i].length > maxItemLen) {
      return { ok: false, error: `Phần tử trong "${key}" không hợp lệ.` };
    }
  }
  return { ok: true, value: val };
}

class SocketRateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  /**
   * Kiểm tra giới hạn tốc độ theo khóa (ví dụ `${playerKey}:chat`).
   * @param {string} key
   * @param {{ minIntervalMs?: number, windowMs: number, maxInWindow: number }} rule
   * @returns {boolean} true nếu được phép, false nếu vượt ngưỡng
   */
  allow(key, { minIntervalMs = 0, windowMs, maxInWindow }) {
    const now = Date.now();
    const history = this.buckets.get(key) || [];
    const cutoff = now - windowMs;
    const recent = history.filter((ts) => ts > cutoff);

    if (minIntervalMs > 0 && recent.length > 0 && now - recent[recent.length - 1] < minIntervalMs) {
      this.buckets.set(key, recent);
      return false;
    }
    if (recent.length >= maxInWindow) {
      this.buckets.set(key, recent);
      return false;
    }

    recent.push(now);
    this.buckets.set(key, recent);
    return true;
  }
}

module.exports = {
  isPlainObject,
  safeHandler,
  readOptionalString,
  readStringArray,
  SocketRateLimiter
};
