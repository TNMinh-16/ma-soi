const crypto = require('crypto');

/**
 * Xáo trộn mảng theo thuật toán Fisher-Yates dùng crypto.randomInt
 * để đảm bảo chia bài ngẫu nhiên công bằng.
 */
function shuffleSecure(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Thực hiện Chế độ 1 (CHIA BÀI):
 * - Kiểm tra tổng số lá bài khớp số người chơi hiện có
 * - Xáo ngẫu nhiên và gán vai vào bộ nhớ server cho từng người
 * - Trả về map riêng để server gửi lá bài tới đúng từng người
 */
function dealCardsForRoom(room, rolesList) {
  if (!room) {
    return { ok: false, error: 'Không tìm thấy phòng.' };
  }
  if (room.players.length < 1) {
    return { ok: false, error: 'Cần ít nhất 1 người chơi trong phòng để chia bài.' };
  }

  const rolesMap = new Map(rolesList.map((r) => [r.id, r]));
  const deckCards = [];

  for (const [roleId, rawQty] of Object.entries(room.deckConfig || {})) {
    const qty = Math.floor(Number(rawQty) || 0);
    if (qty <= 0) continue;
    const role = rolesMap.get(roleId);
    if (!role) {
      return { ok: false, error: `Lá bài "${roleId}" không tồn tại trong dữ liệu.` };
    }
    for (let i = 0; i < qty; i += 1) {
      deckCards.push(role);
    }
  }

  if (deckCards.length !== room.players.length) {
    return {
      ok: false,
      error: `Tổng số lá bài (${deckCards.length}) phải đúng bằng số người chơi trong phòng (${room.players.length}).`
    };
  }

  const shuffled = shuffleSecure(deckCards);
  const assignments = [];

  room.players.forEach((player, index) => {
    const role = shuffled[index];
    player.roleId = role.id;
    player.currentTeam = role.team;
    player.alive = true;
    player.deathInfo = null;
    assignments.push({
      sessionId: player.sessionId,
      socketId: player.socketId,
      role: {
        id: role.id,
        name: role.name,
        emoji: role.emoji,
        team: role.team,
        description: role.description
      }
    });
  });

  room.locked = true;
  room.status = 'dealt';

  return { ok: true, assignments };
}

module.exports = {
  shuffleSecure,
  dealCardsForRoom
};
