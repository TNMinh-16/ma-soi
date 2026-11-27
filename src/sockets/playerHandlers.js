const {
  safeHandler,
  readOptionalString,
  readStringArray,
  SocketRateLimiter
} = require('./socketSafety');

/**
 * Đăng ký các sự kiện Socket.IO phía Người chơi (namespace '/').
 * Nguyên tắc bảo mật:
 * - Không bao giờ gửi sessionId của người chơi khác trong các broadcast.
 * - Các hành động trong ván đọc roomCode & sessionId từ socket.data do server gắn.
 */
function registerPlayerHandlers({ io, roomManager, gameEngine, loadRoles, broadcastRoomState }) {
  const rateLimiter = new SocketRateLimiter();

  function getBoundPlayer(socket) {
    const { roomCode, sessionId } = socket.data || {};
    if (!roomCode || !sessionId) return null;
    const room = roomManager.getRoom(roomCode);
    if (!room) return null;
    const player = room.players.find((p) => p.sessionId === sessionId);
    if (!player) return null;
    return { room, player };
  }

  function getRateKey(socket, category) {
    return `${socket.data?.sessionId || socket.id}:${category}`;
  }

  io.on('connection', (socket) => {
    // Kiểm tra thông tin tối thiểu của phòng (chế độ, kiểu tên) trước khi nhập tên
    socket.on(
      'player:check_room',
      safeHandler(socket, 'game:action_error', (payload) => {
        const codeCheck = readOptionalString(payload, 'code', 16);
        if (!codeCheck.ok) {
          socket.emit('player:room_meta', { meta: null });
          return;
        }
        const meta = roomManager.getPublicRoomMeta(codeCheck.value);
        socket.emit('player:room_meta', { meta });
      })
    );

    // Người chơi vào phòng hoặc tự khôi phục phiên qua sessionId
    socket.on(
      'player:join_room',
      safeHandler(socket, 'player:join_error', (payload) => {
        if (socket.data.sessionId && socket.data.roomCode) {
          const currentRoom = roomManager.getRoom(socket.data.roomCode);
          const stillInRoom =
            currentRoom && currentRoom.players.some((p) => p.sessionId === socket.data.sessionId);
          if (stillInRoom) {
            socket.emit('player:join_error', {
              message: 'Bạn đã ở trong phòng.',
              field: 'general'
            });
            return;
          }
          socket.data.roomCode = null;
          socket.data.sessionId = null;
        }

        const codeCheck = readOptionalString(payload, 'code', 16);
        const sessionCheck = readOptionalString(payload, 'sessionId', 128);
        const realNameCheck = readOptionalString(payload, 'realName', 64);
        const nicknameCheck = readOptionalString(payload, 'nickname', 64);
        const firstErr = [codeCheck, sessionCheck, realNameCheck, nicknameCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('player:join_error', { message: firstErr.error, field: 'general' });
          return;
        }

        const result = roomManager.joinRoom({
          code: codeCheck.value,
          sessionId: sessionCheck.value,
          socketId: socket.id,
          realName: realNameCheck.value,
          nickname: nicknameCheck.value
        });

      if (!result.ok) {
        socket.emit('player:join_error', {
          message: result.error,
          field: result.field || 'general'
        });
        return;
      }

      const { room, player, reconnected } = result;
      socket.data.roomCode = room.code;
      socket.data.sessionId = player.sessionId;

      socket.join(`room:${room.code}`);
      socket.join(`player:${player.sessionId}`);

      const roomSnapshot = roomManager.buildPublicRoomSnapshot(room);
      socket.emit('player:joined', {
        sessionId: player.sessionId,
        publicId: player.publicId,
        reconnected,
        roomSnapshot,
        self: {
          publicId: player.publicId,
          displayName: player.displayName,
          realName: player.realName,
          nickname: player.nickname,
          alive: player.alive
        }
      });

      // Chế độ CHIA BÀI: trả lại đúng lá bài khi reconnect
      if (room.mode === 'deal' && room.status === 'dealt' && player.roleId) {
        const roles = loadRoles();
        const role = roles.find((r) => r.id === player.roleId);
        if (role) {
          socket.emit('deal:assigned', {
            role: {
              id: role.id,
              name: role.name,
              emoji: role.emoji,
              team: role.team,
              description: role.description
            }
          });
        }
      }

      // Chế độ ONLINE: đồng bộ lại trạng thái ván chơi hiện tại khi vào lại / rớt mạng
      if (room.mode === 'online' && room.status !== 'lobby') {
        gameEngine.syncReconnectedPlayer(room, player, socket);
      }

      broadcastRoomState(room.code);
      })
    );

    // Sửa lại tên thật / nickname khi bị kiểm tra trùng trước lúc bắt đầu
    socket.on(
      'player:update_names',
      safeHandler(socket, 'game:action_error', (payload) => {
        const bound = getBoundPlayer(socket);
        if (!bound) {
          socket.emit('player:join_error', { message: 'Bạn chưa ở trong phòng nào.', field: 'general' });
          return;
        }
        const realNameCheck = readOptionalString(payload, 'realName', 64);
        const nicknameCheck = readOptionalString(payload, 'nickname', 64);
        const firstErr = [realNameCheck, nicknameCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('player:name_conflict', { field: 'general', message: firstErr.error });
          return;
        }
        const res = roomManager.updatePlayerNames({
          code: bound.room.code,
          sessionId: bound.player.sessionId,
          realName: realNameCheck.value,
          nickname: nicknameCheck.value
        });

        if (!res.ok) {
          socket.emit('player:name_conflict', {
            field: res.field || 'general',
            message: res.error
          });
          return;
        }

        socket.emit('player:names_updated', {
          self: {
            publicId: res.player.publicId,
            displayName: res.player.displayName,
            realName: res.player.realName,
            nickname: res.player.nickname
          },
          allResolved: res.remainingConflicts.length === 0
        });

        broadcastRoomState(res.room.code);
      })
    );

    // Hành động ban đêm của người chơi trong chế độ Online
    socket.on(
      'player:night_action',
      safeHandler(socket, 'game:action_error', (payload) => {
        if (!rateLimiter.allow(getRateKey(socket, 'night'), { windowMs: 1000, maxInWindow: 5 })) {
          socket.emit('game:action_error', { message: 'Bạn gửi quá nhanh, vui lòng chậm lại.' });
          return;
        }
        const bound = getBoundPlayer(socket);
        if (!bound) return;

        const stepCheck = readOptionalString(payload, 'stepRoleId', 64);
        const actionCheck = readOptionalString(payload, 'action', 32);
        const targetsCheck = readStringArray(payload, 'targets', { maxItems: 10, maxItemLen: 64 });
        const firstErr = [stepCheck, actionCheck, targetsCheck].find((c) => !c.ok);
        if (firstErr) {
          socket.emit('game:action_error', { message: firstErr.error });
          return;
        }

        const res = gameEngine.handleNightAction({
          room: bound.room,
          player: bound.player,
          stepRoleId: stepCheck.value,
          action: actionCheck.value,
          targets: targetsCheck.value,
          confirm: Boolean(payload.confirm)
        });
        if (!res.ok) {
          socket.emit('game:action_error', { message: res.error });
        }
      })
    );

    // Hành động bắn khi chết của Thợ săn
    socket.on(
      'player:death_action',
      safeHandler(socket, 'game:action_error', (payload) => {
        if (!rateLimiter.allow(getRateKey(socket, 'death'), { windowMs: 1000, maxInWindow: 5 })) {
          socket.emit('game:action_error', { message: 'Bạn gửi quá nhanh, vui lòng chậm lại.' });
          return;
        }
        const bound = getBoundPlayer(socket);
        if (!bound) return;

        const targetCheck = readOptionalString(payload, 'targetId', 64);
        if (!targetCheck.ok) {
          socket.emit('game:action_error', { message: targetCheck.error });
          return;
        }

        const res = gameEngine.handleDeathAction({
          room: bound.room,
          player: bound.player,
          targetPublicId: targetCheck.value
        });
        if (!res.ok) {
          socket.emit('game:action_error', { message: res.error });
        }
      })
    );

    // Gửi tin nhắn chat ban ngày (hoặc kênh khán giả nếu đã chết)
    socket.on(
      'player:send_chat',
      safeHandler(socket, 'game:action_error', (payload) => {
        if (
          !rateLimiter.allow(getRateKey(socket, 'chat'), {
            minIntervalMs: 700,
            windowMs: 10000,
            maxInWindow: 6
          })
        ) {
          socket.emit('game:action_error', { message: 'Bạn gửi quá nhanh, vui lòng chậm lại.' });
          return;
        }
        const bound = getBoundPlayer(socket);
        if (!bound) return;

        const textCheck = readOptionalString(payload, 'text', 400);
        if (!textCheck.ok) {
          socket.emit('game:action_error', { message: textCheck.error });
          return;
        }

        const res = gameEngine.handleSendChat({
          room: bound.room,
          player: bound.player,
          text: textCheck.value
        });
        if (!res.ok) {
          socket.emit('game:action_error', { message: res.error });
        }
      })
    );

    // Bỏ phiếu hoặc Không vote trong ban ngày
    socket.on(
      'player:cast_vote',
      safeHandler(socket, 'game:action_error', (payload) => {
        if (!rateLimiter.allow(getRateKey(socket, 'vote'), { windowMs: 1000, maxInWindow: 5 })) {
          socket.emit('game:action_error', { message: 'Bạn gửi quá nhanh, vui lòng chậm lại.' });
          return;
        }
        const bound = getBoundPlayer(socket);
        if (!bound) return;

        const targetCheck = readOptionalString(payload, 'targetId', 64);
        if (!targetCheck.ok) {
          socket.emit('game:action_error', { message: targetCheck.error });
          return;
        }

        const res = gameEngine.handleCastVote({
          room: bound.room,
          player: bound.player,
          targetPublicId: targetCheck.value
        });
        if (!res.ok) {
          socket.emit('game:action_error', { message: res.error });
        } else {
          socket.emit('game:my_vote_ack', { targetId: targetCheck.value });
        }
      })
    );

    // Người chơi tự rời phòng khi còn ở sảnh chờ
    socket.on(
      'player:leave_room',
      safeHandler(socket, 'game:action_error', () => {
        const code = socket.data.roomCode;
        const sessionId = socket.data.sessionId;
        if (!code || !sessionId) return;
        const res = roomManager.leaveRoom(code, sessionId);
        if (!res.ok) {
          if (res.error) socket.emit('player:join_error', { message: res.error, field: 'general' });
          return;
        }

        socket.leave(`room:${code}`);
        socket.leave(`player:${sessionId}`);
        socket.data.roomCode = null;
        socket.data.sessionId = null;

        socket.emit('player:left', { ok: true });
        broadcastRoomState(code);
      })
    );

    // Giữ chỗ khi mất kết nối/rớt Wi-Fi
    socket.on(
      'disconnect',
      safeHandler(socket, 'game:action_error', () => {
        const { roomCode, sessionId } = socket.data || {};
        if (!roomCode || !sessionId) return;
        const room = roomManager.markDisconnected(roomCode, sessionId, socket.id);
        if (room) {
          broadcastRoomState(room.code);
        }
      })
    );
  });
}

module.exports = {
  registerPlayerHandlers
};
