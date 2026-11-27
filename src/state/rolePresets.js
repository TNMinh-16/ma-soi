/**
 * Gợi ý bộ vai cân bằng theo số người chơi (từ 4 đến 20 người).
 * Lưu ý theo yêu cầu: Hầu gái và Cô bé KHÔNG đưa vào bộ vai gợi ý mặc định.
 */
function suggestDeckForPlayerCount(playerCount, availableRoles) {
  const count = Math.max(4, Math.min(20, Number(playerCount) || 8));
  const roleIds = new Set((availableRoles || []).map((r) => r.id));

  // Số sói cơ bản theo tổng số người
  let wolves = 1;
  if (count >= 6 && count <= 8) wolves = 2;
  else if (count >= 9 && count <= 12) wolves = 3;
  else if (count >= 13 && count <= 16) wolves = 4;
  else if (count >= 17) wolves = 5;

  const deck = {};
  const addRole = (id, qty = 1) => {
    if (!roleIds.has(id) || qty <= 0) return 0;
    deck[id] = (deck[id] || 0) + qty;
    return qty;
  };

  let assigned = 0;
  assigned += addRole('werewolf', wolves);

  // Vai đặc biệt cốt lõi (ưu tiên Tiên tri -> Bảo vệ -> Phù thủy -> Thợ săn -> Cupid -> Bán sói)
  if (count >= 4) assigned += addRole('seer', 1);
  if (count >= 5) assigned += addRole('guard', 1);
  // Ví dụ chuẩn từ đặc tả: 8 người gợi ý 2 sói, 1 tiên tri, 1 bảo vệ, còn lại dân làng
  if (count >= 9) assigned += addRole('witch', 1);
  if (count >= 10) assigned += addRole('hunter', 1);
  if (count >= 12) assigned += addRole('cupid', 1);
  if (count >= 14) assigned += addRole('half_wolf', 1);

  // Phần còn lại là Dân làng
  const remaining = Math.max(0, count - assigned);
  if (remaining > 0) {
    if (roleIds.has('villager')) {
      addRole('villager', remaining);
    } else if (availableRoles && availableRoles.length > 0) {
      // Dự phòng nếu người dùng xóa lá Dân làng
      const fallback = availableRoles.find((r) => r.team === 'villager') || availableRoles[0];
      addRole(fallback.id, remaining);
    }
  }

  return deck;
}

module.exports = {
  suggestDeckForPlayerCount
};
