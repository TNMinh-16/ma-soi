const crypto = require('crypto');
const QRCode = require('qrcode');
const { cleanDisplayName, normalizeNameForCompare } = require('../utils/text');
const { suggestDeckForPlayerCount } = require('./rolePresets');

// Ký tự tạo mã phòng (bỏ 0, O, 1, I, L để tránh nhìn nhầm khi gõ tay)
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

class RoomManager {
  constructor({ loadRoles, loadConfig }) {
    this.rooms = new Map();
    this.activeRoomCode = null;
    this.loadRoles = loadRoles;
    this.loadConfig = loadConfig;
  }

  // Sinh mã phòng ngẫu nhiên 5 ký tự không trùng phòng đang tồn tại
  generateRoomCode(length = 5) {
    let code = '';
    do {
      code = '';
      for (let i = 0; i < length; i += 1) {
        const idx = crypto.randomInt(0, CODE_CHARS.length);
        code += CODE_CHARS[idx];
      }
    } while (this.rooms.has(code));
    return code;
  }

  // Tạo phòng mới (mặc định dùng cấu hình lưu trong data/config.json)
  createRoom({ mode, nameMode, maxPlayers, settings } = {}) {
    const config = this.loadConfig();
    const roles = this.loadRoles();

    const safeMaxPlayers = Math.max(4, Math.min(20, Number(maxPlayers) || config.defaultMaxPlayers || 8));
    const safeMode = mode === 'online' ? 'online' : 'deal';
    const safeNameMode = nameMode === 'nickname' ? 'nickname' : 'real_name';
    const code = this.generateRoomCode(5);

    const mergedSettings = {
      ...config.settings,
      ...(settings || {})
    };

    const room = {
      code,
      mode: safeMode,
      nameMode: safeNameMode,
      status: 'lobby', // lobby | resolving_names | dealt | playing | ended
      locked: false,
      maxPlayers: safeMaxPlayers,
      settings: mergedSettings,
      deckConfig: suggestDeckForPlayerCount(safeMaxPlayers, roles),
      players: [],
      kickedSessionIds: new Set(),
      currentGame: null,
      createdAt: new Date().toISOString()
    };

    const oldActiveCode = this.activeRoomCode;
    if (oldActiveCode && oldActiveCode !== code) {
      this.rooms.delete(oldActiveCode);
    }
    this.rooms.set(code, room);
    this.activeRoomCode = code;
    return { room, closedRoomCode: oldActiveCode };
  }

  getRoom(code) {
    if (!code) return null;
    return this.rooms.get(String(code).trim().toUpperCase()) || null;
  }

  getActiveRoom() {
    if (!this.activeRoomCode) return null;
    return this.rooms.get(this.activeRoomCode) || null;
  }

  // Cập nhật cấu hình phòng & bộ bài khi còn ở sảnh chờ
  updateRoomSettings(code, { mode, nameMode, maxPlayers, settings, deckConfig } = {}) {
    const room = this.getRoom(code);
    if (!room) return { ok: false, error: 'Không tìm thấy phòng.' };

    if (room.status === 'lobby') {
      if (mode === 'deal' || mode === 'online') {
        room.mode = mode;
      }
      if (nameMode === 'real_name' || nameMode === 'nickname') {
        room.nameMode = nameMode;
      }
      if (maxPlayers !== undefined) {
        const parsedMax = Math.max(4, Math.min(20, Number(maxPlayers) || 8));
        if (parsedMax < room.players.length) {
          return {
            ok: false,
            error: `Đang có ${room.players.length} người trong phòng, không thể đặt tối đa nhỏ hơn.`
          };
        }
        room.maxPlayers = parsedMax;
      }
    }

    if (settings && typeof settings === 'object') {
      room.settings = {
        ...room.settings,
        ...settings
      };
    }

    if (deckConfig && typeof deckConfig === 'object' && (room.status === 'lobby' || room.status === 'dealt')) {
      const rolesMap = new Set(this.loadRoles().map((r) => r.id));
      const sanitizedDeck = {};
      for (const [roleId, qty] of Object.entries(deckConfig)) {
        if (!rolesMap.has(roleId)) continue;
        const n = Math.max(0, Math.min(20, Math.floor(Number(qty) || 0)));
        if (n > 0) sanitizedDeck[roleId] = n;
      }
      room.deckConfig = sanitizedDeck;
    }

    return { ok: true, room };
  }

  // Người chơi vào phòng hoặc khôi phục phiên cũ qua sessionId
  joinRoom({ code, sessionId, socketId, realName, nickname }) {
    const room = this.getRoom(code);
    if (!room) {
      return { ok: false, field: 'code', error: 'Mã phòng không tồn tại hoặc đã đóng.' };
    }

    // 1. Kiểm tra khôi phục chỗ cũ nếu trình duyệt gửi sessionId
    if (sessionId) {
      if (room.kickedSessionIds.has(sessionId)) {
        return { ok: false, field: 'code', error: 'Bạn đã bị chủ phòng mời ra khỏi phòng này.' };
      }

      const existing = room.players.find((p) => p.sessionId === sessionId);
      if (existing) {
        existing.socketId = socketId;
        existing.connected = true;
        return { ok: true, reconnected: true, room, player: existing };
      }
    }

    // 2. Người chơi mới vào phòng: kiểm tra khóa phòng, trạng thái và sĩ số
    if (room.locked) {
      return { ok: false, field: 'code', error: 'Phòng đã khóa, không nhận thêm người chơi.' };
    }
    if (room.status !== 'lobby') {
      return { ok: false, field: 'code', error: 'Ván chơi đang diễn ra, không thể tham gia lúc này.' };
    }
    if (room.players.length >= room.maxPlayers) {
      return { ok: false, field: 'code', error: `Phòng đã đủ ${room.maxPlayers} người chơi.` };
    }

    // 3. Kiểm tra tên hợp lệ
    const cleanRealName = cleanDisplayName(realName);
    if (!cleanRealName || cleanRealName.length < 1 || cleanRealName.length > 30) {
      return { ok: false, field: 'realName', error: 'Vui lòng nhập tên hợp lệ (1–30 ký tự).' };
    }

    const normReal = normalizeNameForCompare(cleanRealName);
    if (!normReal) {
      return { ok: false, field: 'realName', error: 'Tên phải chứa chữ cái hoặc số.' };
    }

    // Không cho trùng tên thật giữa những người trong phòng
    for (const p of room.players) {
      if (normalizeNameForCompare(p.realName) === normReal) {
        return { ok: false, field: 'realName', error: 'Tên này đã có người dùng trong phòng.' };
      }
      if (p.nickname && normalizeNameForCompare(p.nickname) === normReal) {
        return { ok: false, field: 'realName', error: 'Tên của bạn bị trùng với nickname của một người chơi khác.' };
      }
    }

    let cleanNickname = '';
    if (room.mode === 'online' && room.nameMode === 'nickname') {
      cleanNickname = cleanDisplayName(nickname);
      if (!cleanNickname || cleanNickname.length < 1 || cleanNickname.length > 30) {
        return { ok: false, field: 'nickname', error: 'Vui lòng nhập nickname hợp lệ (1–30 ký tự).' };
      }
      const normNick = normalizeNameForCompare(cleanNickname);
      if (normNick === normReal) {
        return { ok: false, field: 'nickname', error: 'Nickname không được trùng với tên thật của chính bạn.' };
      }
      for (const p of room.players) {
        if (normalizeNameForCompare(p.realName) === normNick || (p.nickname && normalizeNameForCompare(p.nickname) === normNick)) {
          return { ok: false, field: 'nickname', error: 'Nickname bị trùng với tên hoặc nickname của người khác.' };
        }
      }
    }

    const newSessionId = `sess_${crypto.randomBytes(10).toString('hex')}`;
    const displayName = room.mode === 'online' && room.nameMode === 'nickname' ? cleanNickname : cleanRealName;

    const player = {
      sessionId: newSessionId,
      socketId,
      realName: cleanRealName,
      nickname: cleanNickname || null,
      displayName,
      connected: true,
      roleId: null,
      currentTeam: null,
      alive: true,
      deathInfo: null,
      statuses: {
        lastProtectedTargetId: null,
        loverId: null,
        turnedWolf: false,
        witchSaveLeft: 1,
        witchKillLeft: 1,
        masterId: null
      },
      nameConflictMessage: null,
      joinedAt: new Date().toISOString()
    };

    room.players.push(player);
    return { ok: true, reconnected: false, room, player };
  }

  leaveRoom(code, sessionId) {
    const room = this.getRoom(code);
    if (!room || !sessionId) return { ok: false };
    if (room.status !== 'lobby') {
      return { ok: false, error: 'Không thể tự rời phòng khi ván đã bắt đầu.' };
    }
    const idx = room.players.findIndex((p) => p.sessionId === sessionId);
    if (idx === -1) return { ok: false };
    room.players.splice(idx, 1);
    return { ok: true, room };
  }

  markDisconnected(code, sessionId, socketId) {
    const room = this.getRoom(code);
    if (!room || !sessionId) return null;
    const player = room.players.find((p) => p.sessionId === sessionId);
    // Chỉ đánh dấu mất kết nối nếu đúng socketId hiện tại (tránh đè kết nối mới vừa reconnect)
    if (player && player.socketId === socketId) {
      player.connected = false;
      return room;
    }
    return null;
  }

  kickPlayer(code, targetSessionId) {
    const room = this.getRoom(code);
    if (!room) return { ok: false, error: 'Không tìm thấy phòng.' };
    if (room.status !== 'lobby') {
      return { ok: false, error: 'Chỉ có thể đuổi người chơi khi đang ở sảnh chờ.' };
    }
    const idx = room.players.findIndex((p) => p.sessionId === targetSessionId);
    if (idx === -1) return { ok: false, error: 'Không tìm thấy người chơi trong phòng.' };

    const [removed] = room.players.splice(idx, 1);
    room.kickedSessionIds.add(removed.sessionId);
    return { ok: true, room, removed };
  }

  toggleLock(code, locked) {
    const room = this.getRoom(code);
    if (!room) return { ok: false, error: 'Không tìm thấy phòng.' };
    room.locked = Boolean(locked);
    return { ok: true, room };
  }

  // Đưa phòng về trạng thái sảnh chờ để chơi ván mới (giữ nguyên người chơi)
  resetToLobby(code) {
    const room = this.getRoom(code);
    if (!room) return { ok: false, error: 'Không tìm thấy phòng.' };
    room.status = 'lobby';
    room.locked = false;
    room.currentGame = null;
    for (const p of room.players) {
      p.roleId = null;
      p.currentTeam = null;
      p.alive = true;
      p.deathInfo = null;
      p.nameConflictMessage = null;
      p.statuses = {
        lastProtectedTargetId: null,
        loverId: null,
        turnedWolf: false,
        witchSaveLeft: 1,
        witchKillLeft: 1,
        masterId: null
      };
    }
    return { ok: true, room };
  }

  // Ảnh chụp phòng công khai gửi cho người chơi (TUYỆT ĐỐI KHÔNG chứa vai hay realName khi ẩn)
  buildPublicRoomSnapshot(room) {
    return {
      code: room.code,
      mode: room.mode,
      nameMode: room.nameMode,
      status: room.status,
      locked: room.locked,
      maxPlayers: room.maxPlayers,
      playerCount: room.players.length,
      settings: {
        voiceMode: room.settings.voiceMode,
        enableDayChat: room.settings.enableDayChat,
        enableSpectatorForDead: room.settings.enableSpectatorForDead,
        soundEnabled: room.settings.soundEnabled
      },
      players: room.players.map((p) => ({
        sessionId: p.sessionId,
        displayName: p.displayName,
        connected: p.connected,
        alive: p.alive
      }))
    };
  }

  // Ảnh chụp phòng đầy đủ gửi cho Admin (chỉ lộ vai khi quản trò bấm hiện hoặc cuối ván)
  buildAdminRoomSnapshot(room, roles, revealRolesForNarrator = false) {
    const rolesMap = new Map(roles.map((r) => [r.id, r]));
    const totalDeckCards = Object.values(room.deckConfig || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
    const showRoles = room.status === 'ended' || revealRolesForNarrator;

    return {
      code: room.code,
      mode: room.mode,
      nameMode: room.nameMode,
      status: room.status,
      locked: room.locked,
      maxPlayers: room.maxPlayers,
      settings: room.settings,
      deckConfig: room.deckConfig,
      totalDeckCards,
      players: room.players.map((p) => {
        const role = p.roleId ? rolesMap.get(p.roleId) : null;
        return {
          sessionId: p.sessionId,
          realName: p.realName,
          nickname: p.nickname,
          displayName: p.displayName,
          connected: p.connected,
          alive: p.alive,
          hasRole: Boolean(p.roleId),
          role: showRoles && role ? { id: role.id, name: role.name, emoji: role.emoji, team: role.team } : null
        };
      })
    };
  }

  // Tạo link vào phòng và mã QR dạng DataURL
  async buildJoinInfo(roomCode, baseUrl) {
    const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
    const joinUrl = `${cleanBase}/?room=${encodeURIComponent(roomCode)}`;
    const qrDataUrl = await QRCode.toDataURL(joinUrl, {
      width: 260,
      margin: 2,
      color: {
        dark: '#0f172a',
        light: '#ffffff'
      }
    });
    return { joinUrl, qrDataUrl };
  }
}

module.exports = {
  RoomManager
};
