const { suggestDeckForPlayerCount } = require('../state/rolePresets');
const { dealCardsForRoom } = require('../engine/dealMode');
const { getLocalIPv4Addresses } = require('../utils/network');

/**
 * Đăng ký các sự kiện Socket.IO dành riêng cho Admin (namespace '/admin').
 */
function registerAdminHandlers({
  io,
  adminNs,
  roomManager,
  loadRoles,
  saveConfig,
  loadConfig,
  port,
  broadcastRoomState
}) {
  // Lưu lựa chọn hiển thị bảng vai cho Quản trò theo từng roomCode trên kênh Admin
  const narratorRevealMap = new Map();
  const baseUrlPerRoom = new Map();

  function getDefaultBaseUrl() {
    const ips = getLocalIPv4Addresses();
    const preferredIp = ips[0]?.address || '127.0.0.1';
    return `http://${preferredIp}:${port}`;
  }

  async function emitAdminRoomState(targetSocket, room) {
    if (!room) return;
    const roles = loadRoles();
    const reveal = Boolean(narratorRevealMap.get(room.code));
    const baseUrl = baseUrlPerRoom.get(room.code) || getDefaultBaseUrl();
    const { joinUrl, qrDataUrl } = await roomManager.buildJoinInfo(room.code, baseUrl);
    const adminRoom = roomManager.buildAdminRoomSnapshot(room, roles, reveal);

    const payload = {
      room: adminRoom,
      joinUrl,
      qrDataUrl,
      baseUrl,
      narratorReveal: reveal,
      networkIps: getLocalIPv4Addresses()
    };

    if (targetSocket) {
      targetSocket.emit('admin:room_state', payload);
    } else {
      adminNs.emit('admin:room_state', payload);
    }
  }

  adminNs.on('connection', async (socket) => {
    // Gửi trạng thái phòng hiện tại ngay khi Admin kết nối
    const activeRoom = roomManager.getActiveRoom();
    if (activeRoom) {
      await emitAdminRoomState(socket, activeRoom);
    }

    // Tạo phòng mới
    socket.on('admin:create_room', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const { room, closedRoomCode } = roomManager.createRoom({
        mode: payload.mode,
        nameMode: payload.nameMode,
        maxPlayers: payload.maxPlayers,
        settings: payload.settings
      });
      if (closedRoomCode) {
        narratorRevealMap.delete(closedRoomCode);
        baseUrlPerRoom.delete(closedRoomCode);
        io.to(`room:${closedRoomCode}`).emit('room:closed', {
          message: 'Chủ phòng đã tạo phòng mới. Vui lòng nhập mã phòng hoặc quét QR mới.'
        });
      }
      if (payload.baseUrl) {
        baseUrlPerRoom.set(room.code, payload.baseUrl);
      }
      narratorRevealMap.set(room.code, false);
      await emitAdminRoomState(null, room);
    });

    // Cập nhật URL gốc để sinh mã QR (khi chọn IP hotspot hoặc nhập link Cloudflare Tunnel)
    socket.on('admin:set_qr_base_url', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const room = roomManager.getRoom(payload.code) || roomManager.getActiveRoom();
      if (!room) return;
      if (payload.baseUrl) {
        let normalizedUrl = String(payload.baseUrl).trim().replace(/\/+$/, '');
        if (normalizedUrl && !/^https?:\/\//i.test(normalizedUrl)) {
          normalizedUrl = `https://${normalizedUrl}`;
        }
        baseUrlPerRoom.set(room.code, normalizedUrl);
      }
      await emitAdminRoomState(null, room);
    });

    // Cập nhật cấu hình phòng & bộ bài
    socket.on('admin:update_settings', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const res = roomManager.updateRoomSettings(payload.code, payload);
      if (!res.ok) {
        socket.emit('admin:error', { message: res.error });
        return;
      }

      // Lưu cấu hình thời gian/tùy chọn mặc định vào data/config.json nếu được yêu cầu
      if (payload.settings) {
        const cfg = loadConfig();
        cfg.defaultMode = res.room.mode;
        cfg.defaultNameMode = res.room.nameMode;
        cfg.defaultMaxPlayers = res.room.maxPlayers;
        cfg.settings = { ...cfg.settings, ...res.room.settings };
        saveConfig(cfg);
      }

      broadcastRoomState(res.room.code);
      await emitAdminRoomState(null, res.room);
    });

    // Gợi ý bộ vai theo số người
    socket.on('admin:suggest_deck', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const room = roomManager.getRoom(payload.code) || roomManager.getActiveRoom();
      if (!room) return;

      const count = Number(payload.playerCount) || room.players.length || room.maxPlayers;
      const deck = suggestDeckForPlayerCount(count, loadRoles());
      roomManager.updateRoomSettings(room.code, { deckConfig: deck });
      await emitAdminRoomState(null, room);
    });

    // Đuổi người chơi khỏi phòng
    socket.on('admin:kick_player', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const res = roomManager.kickPlayer(payload.code, payload.targetSessionId);
      if (!res.ok) {
        socket.emit('admin:error', { message: res.error });
        return;
      }

      const targetSocket = io.sockets.sockets.get(res.removed.socketId);
      if (targetSocket) {
        targetSocket.emit('player:kicked', {
          reason: 'Bạn đã bị chủ phòng mời ra khỏi phòng.'
        });
        targetSocket.leave(`room:${res.room.code}`);
        targetSocket.leave(`player:${res.removed.sessionId}`);
        targetSocket.data.roomCode = null;
        targetSocket.data.sessionId = null;
      }

      broadcastRoomState(res.room.code);
      await emitAdminRoomState(null, res.room);
    });

    // Khóa / Mở khóa phòng
    socket.on('admin:toggle_lock', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const res = roomManager.toggleLock(payload.code, payload.locked);
      if (!res.ok) {
        socket.emit('admin:error', { message: res.error });
        return;
      }
      broadcastRoomState(res.room.code);
      await emitAdminRoomState(null, res.room);
    });

    // Bắt đầu ván / Chia bài
    socket.on('admin:start_game', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const room = roomManager.getRoom(payload.code) || roomManager.getActiveRoom();
      if (!room) {
        socket.emit('admin:error', { message: 'Chưa có phòng nào được tạo.' });
        return;
      }

      if (room.mode === 'online') {
        socket.emit('admin:error', {
          message: 'Chế độ ONLINE sẽ được hoàn thiện ở Mốc 2. Hiện tại hãy dùng chế độ CHIA BÀI để chạy thử Mốc 1.'
        });
        return;
      }

      // Chế độ 1: CHIA BÀI
      const roles = loadRoles();
      const dealRes = dealCardsForRoom(room, roles);
      if (!dealRes.ok) {
        socket.emit('admin:error', { message: dealRes.error });
        return;
      }

      narratorRevealMap.set(room.code, false);

      // Gửi riêng từng lá bài cho đúng người chơi sở hữu
      for (const item of dealRes.assignments) {
        io.to(`player:${item.sessionId}`).emit('deal:assigned', {
          role: item.role
        });
      }

      broadcastRoomState(room.code);
      await emitAdminRoomState(null, room);
    });

    // Hiện / Ẩn bảng vai cho Quản trò (mặc định ẩn)
    socket.on('admin:toggle_narrator_reveal', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const room = roomManager.getRoom(payload.code) || roomManager.getActiveRoom();
      if (!room) return;
      narratorRevealMap.set(room.code, Boolean(payload.reveal));
      await emitAdminRoomState(null, room);
    });

    // Đưa phòng về sảnh chờ để chơi ván mới hoặc kết thúc khẩn cấp
    socket.on('admin:reset_to_lobby', async (payload = {}) => {
      if (!socket.data.isVerifiedAdmin) return;
      const res = roomManager.resetToLobby(payload.code);
      if (!res.ok) {
        socket.emit('admin:error', { message: res.error });
        return;
      }
      narratorRevealMap.set(res.room.code, false);
      io.to(`room:${res.room.code}`).emit('game:reset_to_lobby', {
        message: 'Chủ phòng đã đặt lại ván mới. Chờ chia bài tiếp theo!'
      });
      broadcastRoomState(res.room.code);
      await emitAdminRoomState(null, res.room);
    });
  });

  return { emitAdminRoomState };
}

module.exports = {
  registerAdminHandlers
};
