const crypto = require('crypto');
const { verifyLocalAdminSource } = require('../utils/network');
const { GameEngine } = require('../engine/gameEngine');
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
function setupSocketIO({
  io,
  adminToken,
  adminPassword,
  roomManager,
  roleManager,
  loadRoles,
  saveConfig,
  loadConfig,
  loadHistory,
  appendGameHistory,
  port
}) {
  const adminNs = io.of('/admin');
  const isCloudAdminMode = typeof adminPassword === 'string' && adminPassword.length > 0;

  adminNs.use((socket, next) => {
    if (!isCloudAdminMode) {
      const check = verifyLocalAdminSource({
        remoteAddress: socket.handshake.address,
        headers: socket.handshake.headers
      });

      if (!check.ok) {
        return next(new Error(check.reason));
      }
    }

    const providedToken = socket.handshake.auth?.adminToken;
    if (!safeCompareToken(providedToken, adminToken)) {
      return next(new Error('Admin token không hợp lệ hoặc đã hết hạn.'));
    }

    socket.data.isVerifiedAdmin = true;
    return next();
  });

  let adminHooks = null;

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

  const gameEngine = new GameEngine({
    io,
    roomManager,
    loadRoles,
    appendGameHistory,
    broadcastRoomState,
    onAdminTts: (payload) => {
      adminNs.emit('admin:tts_speak', payload);
    },
    onStatsUpdated: () => {
      adminHooks?.emitAdminStats?.();
    }
  });

  adminHooks = registerAdminHandlers({
    io,
    adminNs,
    roomManager,
    roleManager,
    gameEngine,
    loadRoles,
    saveConfig,
    loadConfig,
    loadHistory,
    port,
    broadcastRoomState
  });

  registerPlayerHandlers({
    io,
    adminNs,
    roomManager,
    gameEngine,
    loadRoles,
    broadcastRoomState
  });

  return { adminNs, gameEngine, broadcastRoomState };
}

module.exports = {
  setupSocketIO
};
