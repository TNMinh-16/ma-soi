/**
 * Đăng ký các sự kiện Socket.IO phía Người chơi (namespace '/').
 * Nguyên tắc bảo mật: chỉ gửi đúng dữ liệu công khai hoặc lá bài của chính socket đó.
 */
function registerPlayerHandlers({ io, adminNs, roomManager, loadRoles, broadcastRoomState }) {
  io.on('connection', (socket) => {
    // Người chơi vào phòng hoặc tự khôi phục phiên qua sessionId
    socket.on('player:join_room', (payload = {}) => {
      const { code, sessionId, realName, nickname } = payload;
      const result = roomManager.joinRoom({
        code,
        sessionId,
        socketId: socket.id,
        realName,
        nickname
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
        reconnected,
        roomSnapshot,
        self: {
          sessionId: player.sessionId,
          displayName: player.displayName,
          realName: player.realName,
          nickname: player.nickname,
          alive: player.alive
        }
      });

      // Nếu phòng đang ở trạng thái đã chia bài (Chế độ CHIA BÀI), trả lại đúng lá bài của người này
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

      broadcastRoomState(room.code);
    });

    // Người chơi tự rời phòng khi còn ở sảnh chờ
    socket.on('player:leave_room', (payload = {}) => {
      const code = payload.code || socket.data.roomCode;
      const sessionId = payload.sessionId || socket.data.sessionId;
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
    });

    // Giữ chỗ khi mất kết nối/rớt Wi-Fi: chỉ đánh dấu offline, không xóa bài hay vị trí
    socket.on('disconnect', () => {
      const { roomCode, sessionId } = socket.data || {};
      if (!roomCode || !sessionId) return;
      const room = roomManager.markDisconnected(roomCode, sessionId, socket.id);
      if (room) {
        broadcastRoomState(room.code);
      }
    });
  });
}

module.exports = {
  registerPlayerHandlers
};
