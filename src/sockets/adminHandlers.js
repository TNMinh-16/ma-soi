const { suggestDeckForPlayerCount } = require('../state/rolePresets');
const { buildStatsSummary } = require('../state/statsManager');
const { dealCardsForRoom } = require('../engine/dealMode');
const { getLocalIPv4Addresses } = require('../utils/network');
const { isPlainObject, safeHandler, readOptionalString } = require('./socketSafety');

/**
 * Đăng ký các sự kiện Socket.IO dành riêng cho Admin (namespace '/admin').
 */
function registerAdminHandlers({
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
}) {
  const narratorRevealMap = new Map();
  const baseUrlPerRoom = new Map();

  function emitAdminStats(targetSocket = null) {
    if (typeof loadHistory !== 'function') return;
    const summary = buildStatsSummary(loadHistory(), loadRoles());
    if (targetSocket) {
      targetSocket.emit('admin:stats_data', summary);
    } else {
      adminNs.emit('admin:stats_data', summary);
    }
  }

  function getDefaultBaseUrl() {
    if (process.env.RENDER_EXTERNAL_URL) {
      return process.env.RENDER_EXTERNAL_URL.trim().replace(/\/+$/, '');
    }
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
    try {
      const activeRoom = roomManager.getActiveRoom();
      if (activeRoom) {
        await emitAdminRoomState(socket, activeRoom);
      }
      emitAdminStats(socket);
    } catch (err) {
      console.error('[admin] Lỗi khởi tạo kết nối admin:', err);
    }

    // Tạo phòng mới
    socket.on(
      'admin:create_room',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const modeCheck = readOptionalString(payload, 'mode', 20);
        const nameModeCheck = readOptionalString(payload, 'nameMode', 20);
        const baseUrlCheck = readOptionalString(payload, 'baseUrl', 512);
        const firstErr = [modeCheck, nameModeCheck, baseUrlCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('admin:error', { message: firstErr.error });
          return;
        }
        if (payload.settings !== undefined && !isPlainObject(payload.settings)) {
          socket.emit('admin:error', { message: 'Cài đặt phòng không hợp lệ.' });
          return;
        }

        const { room, closedRoomCode } = roomManager.createRoom({
          mode: modeCheck.value,
          nameMode: nameModeCheck.value,
          maxPlayers: payload.maxPlayers,
          settings: payload.settings
        });

        if (closedRoomCode) {
          gameEngine.clearRoomTimers(closedRoomCode);
          narratorRevealMap.delete(closedRoomCode);
          baseUrlPerRoom.delete(closedRoomCode);
          const oldRoomMembers = io.sockets.adapter.rooms.get(`room:${closedRoomCode}`);
          if (oldRoomMembers) {
            for (const sid of [...oldRoomMembers]) {
              const memberSocket = io.sockets.sockets.get(sid);
              if (memberSocket) {
                memberSocket.emit('room:closed', {
                  message: 'Chủ phòng đã tạo phòng mới. Vui lòng nhập mã phòng hoặc quét QR mới.'
                });
                memberSocket.leave(`room:${closedRoomCode}`);
                if (memberSocket.data.sessionId) {
                  memberSocket.leave(`player:${memberSocket.data.sessionId}`);
                }
                memberSocket.data.roomCode = null;
                memberSocket.data.sessionId = null;
              }
            }
          }
        }

        if (baseUrlCheck.value) {
          baseUrlPerRoom.set(room.code, baseUrlCheck.value);
        }
        narratorRevealMap.set(room.code, false);
        await emitAdminRoomState(null, room);
      })
    );

    // Cập nhật URL gốc để sinh mã QR
    socket.on(
      'admin:set_qr_base_url',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        const urlCheck = readOptionalString(payload, 'baseUrl', 512);
        const firstErr = [codeCheck, urlCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('admin:error', { message: firstErr.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) return;
        if (urlCheck.value) {
          let normalizedUrl = urlCheck.value.trim().replace(/\/+$/, '');
          if (normalizedUrl && !/^https?:\/\//i.test(normalizedUrl)) {
            normalizedUrl = `https://${normalizedUrl}`;
          }
          baseUrlPerRoom.set(room.code, normalizedUrl);
        }
        await emitAdminRoomState(null, room);
      })
    );

    // Cập nhật cấu hình phòng & bộ bài
    socket.on(
      'admin:update_settings',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        const modeCheck = readOptionalString(payload, 'mode', 20);
        const nameModeCheck = readOptionalString(payload, 'nameMode', 20);
        const firstErr = [codeCheck, modeCheck, nameModeCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('admin:error', { message: firstErr.error });
          return;
        }
        if (payload.settings !== undefined && !isPlainObject(payload.settings)) {
          socket.emit('admin:error', { message: 'Cài đặt phòng không hợp lệ.' });
          return;
        }
        if (payload.deckConfig !== undefined && !isPlainObject(payload.deckConfig)) {
          socket.emit('admin:error', { message: 'Cấu hình bộ bài không hợp lệ.' });
          return;
        }

        const res = roomManager.updateRoomSettings(codeCheck.value, {
          ...payload,
          mode: modeCheck.value,
          nameMode: nameModeCheck.value
        });
        if (!res.ok) {
          socket.emit('admin:error', { message: res.error });
          return;
        }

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
      })
    );

    // Gợi ý bộ vai theo số người
    socket.on(
      'admin:suggest_deck',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) return;

        const count = Number(payload.playerCount) || room.players.length || room.maxPlayers;
        const deck = suggestDeckForPlayerCount(count, loadRoles());
        roomManager.updateRoomSettings(room.code, { deckConfig: deck });
        await emitAdminRoomState(null, room);
      })
    );

    // Đuổi người chơi khỏi phòng
    socket.on(
      'admin:kick_player',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        const sidCheck = readOptionalString(payload, 'targetSessionId', 128);
        const firstErr = [codeCheck, sidCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('admin:error', { message: firstErr.error });
          return;
        }
        const res = roomManager.kickPlayer(codeCheck.value, sidCheck.value);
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
      })
    );

    // Khóa / Mở khóa phòng
    socket.on(
      'admin:toggle_lock',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const res = roomManager.toggleLock(codeCheck.value, payload.locked);
        if (!res.ok) {
          socket.emit('admin:error', { message: res.error });
          return;
        }
        broadcastRoomState(res.room.code);
        await emitAdminRoomState(null, res.room);
      })
    );

    // Bắt đầu ván (Chế độ 1 Chia bài hoặc Chế độ 2 Online hoàn toàn)
    socket.on(
      'admin:start_game',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) {
          socket.emit('admin:error', { message: 'Chưa có phòng nào được tạo.' });
          return;
        }

        if (room.mode === 'online') {
          const res = gameEngine.startOnlineGame(room);
          if (!res.ok) {
            if (res.conflicts) {
              socket.emit('admin:name_conflicts', { conflicts: res.conflicts });
            }
            socket.emit('admin:error', { message: res.error });
            return;
          }
          narratorRevealMap.set(room.code, false);
          await emitAdminRoomState(null, room);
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
        for (const item of dealRes.assignments) {
          io.to(`player:${item.sessionId}`).emit('deal:assigned', {
            role: item.role
          });
        }

        broadcastRoomState(room.code);
        await emitAdminRoomState(null, room);
      })
    );

    // Tua nhanh pha hiện tại trong Chế độ Online
    socket.on(
      'admin:skip_phase',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) return;
        const res = gameEngine.skipCurrentPhase(room);
        if (!res.ok) {
          socket.emit('admin:error', { message: res.error });
        }
      })
    );

    // Kết thúc ván khẩn cấp
    socket.on(
      'admin:force_end_game',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) return;
        const res = gameEngine.forceEndGame(room);
        if (!res.ok) {
          socket.emit('admin:error', { message: res.error });
        }
      })
    );

    // Hiện / Ẩn bảng vai cho Quản trò (mặc định ẩn)
    socket.on(
      'admin:toggle_narrator_reveal',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) return;
        narratorRevealMap.set(room.code, Boolean(payload.reveal));
        await emitAdminRoomState(null, room);
      })
    );

    // Đưa phòng về sảnh chờ để chơi ván mới
    socket.on(
      'admin:reset_to_lobby',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('admin:error', { message: codeCheck.error });
          return;
        }
        const room = roomManager.getRoom(codeCheck.value) || roomManager.getActiveRoom();
        if (!room) return;
        gameEngine.clearRoomTimers(room.code);
        const res = roomManager.resetToLobby(room.code);
        if (!res.ok) {
          socket.emit('admin:error', { message: res.error });
          return;
        }
        narratorRevealMap.set(res.room.code, false);
        io.to(`room:${res.room.code}`).emit('game:reset_to_lobby', {
          message: 'Chủ phòng đã đặt lại ván mới. Chờ bắt đầu ván tiếp theo!'
        });
        broadcastRoomState(res.room.code);
        await emitAdminRoomState(null, res.room);
      })
    );

    // Quản lý bộ lá bài (thêm / sửa / nhân bản / xóa -> lưu data/roles.json)
    socket.on(
      'admin:roles_crud',
      safeHandler(socket, 'admin:error', async (payload) => {
        if (!socket.data.isVerifiedAdmin) return;
        const actionCheck = readOptionalString(payload, 'action', 32);
        const roleIdCheck = readOptionalString(payload, 'roleId', 64);
        const firstErr = [actionCheck, roleIdCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('admin:error', { message: firstErr.error });
          return;
        }
        if (payload.roleData !== undefined && !isPlainObject(payload.roleData)) {
          socket.emit('admin:error', { message: 'Dữ liệu lá bài không hợp lệ.' });
          return;
        }

        const action = actionCheck.value;
        const roleId = roleIdCheck.value;
        const roleData = payload.roleData;

        if (action === 'list') {
          socket.emit('admin:roles_list', { roles: roleManager.listRoles() });
          return;
        }

        let res = null;
        if (action === 'create') {
          res = roleManager.createRole(roleData);
        } else if (action === 'update') {
          res = roleManager.updateRole(roleId, roleData);
        } else if (action === 'duplicate') {
          res = roleManager.duplicateRole(roleId);
        } else if (action === 'delete') {
          const activeRoomCheck = roomManager.getActiveRoom();
          if (
            activeRoomCheck &&
            (activeRoomCheck.status === 'playing' || activeRoomCheck.status === 'dealt') &&
            (activeRoomCheck.players.some((p) => p.roleId === roleId) ||
              Number(activeRoomCheck.deckConfig?.[roleId]) > 0)
          ) {
            socket.emit('admin:error', {
              message: 'Không thể xóa lá bài đang được sử dụng trong ván chơi hiện tại.'
            });
            return;
          }
          res = roleManager.deleteRole(roleId);
        } else {
          socket.emit('admin:error', { message: 'Thao tác lá bài không hợp lệ.' });
          return;
        }

        if (!res.ok) {
          socket.emit('admin:error', { message: res.error });
          return;
        }

        // Nếu xóa lá bài mà phòng đang ở sảnh có dùng lá đó, tự gỡ khỏi deckConfig
        const active = roomManager.getActiveRoom();
        if (action === 'delete' && active && (active.status === 'lobby' || active.status === 'resolving_names')) {
          if (active.deckConfig && active.deckConfig[roleId]) {
            delete active.deckConfig[roleId];
          }
        }

        adminNs.emit('admin:roles_list', { roles: res.roles });
        if (active) {
          await emitAdminRoomState(null, active);
        }
        emitAdminStats();
      })
    );

    // Lấy thống kê & lịch sử các ván đã chơi
    socket.on(
      'admin:get_stats',
      safeHandler(socket, 'admin:error', () => {
        if (!socket.data.isVerifiedAdmin) return;
        emitAdminStats(socket);
      })
    );
  });

  return { emitAdminRoomState, emitAdminStats };
}

module.exports = {
  registerAdminHandlers
};
