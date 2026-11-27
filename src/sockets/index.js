const crypto = require('crypto');
const { verifyLocalAdminSource } = require('../utils/network');
const { registerPlayerHandlers } = require('./playerHandlers');
const { registerAdminHandlers } = require('./adminHandlers');

// So sánh token an toàn chống timing attack
function safeCompareToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Khởi tạo cả 2 namespace Socket.IO:
 * - '/' cho người chơi
 * - '/admin' bắt buộc qua xác thực localhost + không proxy header + adminToken ngay tại handshake
 */
function setupSocketIO({ io, adminToken, roomManager, loadRoles, saveConfig, loadConfig, port }) {
  const adminNs = io.of('/admin');

  // Middleware kiểm tra bảo mật ngay khi bắt tay kết nối (handshake) vào namespace /admin
  adminNs.use((socket, next) => {
    const check = verifyLocalAdminSource({
      remoteAddress: socket.handshake.address,
      headers: socket.handshake.headers
    });

    if (!check.ok) {
      return next(new Error(check.reason));
    }

    const providedToken = socket.handshake.auth?.adminToken;
    if (!safeCompareToken(providedToken, adminToken)) {
      return next(new Error('Admin token không hợp lệ hoặc đã hết hạn.'));
    }

    socket.data.isVerifiedAdmin = true;
    return next();
  });

  let adminHooks = null;

  // Phát đồng bộ trạng thái phòng công khai tới người chơi và trạng thái đầy đủ tới Admin
  function broadcastRoomState(roomCode) {
    const room = roomManager.getRoom(roomCode);
    if (!room) return;
    const publicSnapshot = roomManager.buildPublicRoomSnapshot(room);
    io.to(`room:${room.code}`).emit('room:updated', { roomSnapshot: publicSnapshot });

    if (adminHooks?.emitAdminRoomState) {
      adminHooks.emitAdminRoomState(null, room).catch((err) => {
        console.error('[socket] Lỗi cập nhật admin room state:', err.message);
      });
    }
  }

  adminHooks = registerAdminHandlers({
    io,
    adminNs,
    roomManager,
    loadRoles,
    saveConfig,
    loadConfig,
    port,
    broadcastRoomState
  });

  registerPlayerHandlers({
    io,
    adminNs,
    roomManager,
    loadRoles,
    broadcastRoomState
  });

  return { adminNs, broadcastRoomState };
}

module.exports = {
  setupSocketIO
};
