const { cleanDisplayName, normalizeNameForCompare } = require('../utils/text');

const TEAM_LABELS = {
  villager: 'Phe Dân làng',
  werewolf: 'Phe Ma sói',
  lovers: 'Phe Cặp đôi',
  third_party: 'Phe Thứ ba'
};

/**
 * Tổng hợp thống kê từ danh sách lịch sử các ván đấu đã lưu trong history.json.
 * Trả về:
 * - totalGames: tổng số ván hợp lệ đã ghi nhận
 * - byPlayer: thống kê thắng/thua theo TÊN THẬT (gộp kể cả khi người chơi dùng nickname)
 * - byTeam: số ván thắng và tỷ lệ thắng theo từng phe
 * - byRole: số lần đóng vai, số lần thắng và tỷ lệ thắng theo từng lá bài
 * - history: danh sách ván đấu gần nhất (tối đa 50 ván gần nhất)
 */
function buildStatsSummary(games = [], roles = []) {
  const validGames = Array.isArray(games) ? games : [];
  const totalGames = validGames.length;
  const rolesById = new Map((Array.isArray(roles) ? roles : []).map((r) => [r.id, r]));

  const playerStatsMap = new Map();
  const teamStatsMap = new Map([
    ['villager', { team: 'villager', label: TEAM_LABELS.villager, gamesWon: 0, playerAppearances: 0, playerWins: 0, winRate: 0 }],
    ['werewolf', { team: 'werewolf', label: TEAM_LABELS.werewolf, gamesWon: 0, playerAppearances: 0, playerWins: 0, winRate: 0 }],
    ['lovers', { team: 'lovers', label: TEAM_LABELS.lovers, gamesWon: 0, playerAppearances: 0, playerWins: 0, winRate: 0 }],
    ['third_party', { team: 'third_party', label: TEAM_LABELS.third_party, gamesWon: 0, playerAppearances: 0, playerWins: 0, winRate: 0 }]
  ]);
  const roleStatsMap = new Map();

  // Khởi tạo sẵn các vai hiện có trong roles.json
  for (const role of rolesById.values()) {
    roleStatsMap.set(role.id, {
      roleId: role.id,
      roleName: role.name,
      roleEmoji: role.emoji || '🎭',
      team: role.team || 'villager',
      gamesPlayed: 0,
      wins: 0,
      losses: 0,
      winRate: 0
    });
  }

  for (const game of validGames) {
    const winnerTeam = game.winnerTeam || 'villager';
    if (!teamStatsMap.has(winnerTeam)) {
      teamStatsMap.set(winnerTeam, {
        team: winnerTeam,
        label: TEAM_LABELS[winnerTeam] || winnerTeam,
        gamesWon: 0,
        playerAppearances: 0,
        playerWins: 0,
        winRate: 0
      });
    }
    teamStatsMap.get(winnerTeam).gamesWon += 1;

    const players = Array.isArray(game.players) ? game.players : [];
    for (const p of players) {
      // Thống kê theo tên thật (bỏ dấu & khoảng trắng khi gom nhóm để tránh lệch do viết hoa/thường)
      const displayRealName = cleanDisplayName(p.realName) || 'Không rõ tên';
      const playerKey = normalizeNameForCompare(displayRealName) || displayRealName.toLowerCase();
      if (!playerStatsMap.has(playerKey)) {
        playerStatsMap.set(playerKey, {
          playerKey,
          realName: displayRealName,
          gamesPlayed: 0,
          wins: 0,
          losses: 0,
          aliveEndings: 0,
          winRate: 0,
          lastPlayedAt: game.endedAt || null
        });
      }
      const pStat = playerStatsMap.get(playerKey);
      pStat.gamesPlayed += 1;
      if (p.won) pStat.wins += 1;
      else pStat.losses += 1;
      if (p.alive) pStat.aliveEndings += 1;
      if (!pStat.lastPlayedAt && game.endedAt) pStat.lastPlayedAt = game.endedAt;

      // Thống kê theo phe
      const pTeam = p.team || 'villager';
      if (!teamStatsMap.has(pTeam)) {
        teamStatsMap.set(pTeam, {
          team: pTeam,
          label: TEAM_LABELS[pTeam] || pTeam,
          gamesWon: 0,
          playerAppearances: 0,
          playerWins: 0,
          winRate: 0
        });
      }
      const tStat = teamStatsMap.get(pTeam);
      tStat.playerAppearances += 1;
      if (p.won) tStat.playerWins += 1;

      // Thống kê theo lá bài
      const roleId = p.finalRoleId || p.initialRoleId || 'unknown';
      const currentRoleDef = rolesById.get(roleId);
      if (!roleStatsMap.has(roleId)) {
        roleStatsMap.set(roleId, {
          roleId,
          roleName: currentRoleDef?.name || p.roleName || roleId,
          roleEmoji: currentRoleDef?.emoji || p.roleEmoji || '🎭',
          team: currentRoleDef?.team || pTeam,
          gamesPlayed: 0,
          wins: 0,
          losses: 0,
          winRate: 0
        });
      }
      const rStat = roleStatsMap.get(roleId);
      rStat.gamesPlayed += 1;
      if (p.won) rStat.wins += 1;
      else rStat.losses += 1;
    }
  }

  const byPlayer = [...playerStatsMap.values()]
    .map((item) => ({
      ...item,
      winRate: item.gamesPlayed > 0 ? Math.round((item.wins / item.gamesPlayed) * 1000) / 10 : 0
    }))
    .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.gamesPlayed - a.gamesPlayed);

  const byTeam = [...teamStatsMap.values()].map((item) => ({
    ...item,
    winRate: totalGames > 0 ? Math.round((item.gamesWon / totalGames) * 1000) / 10 : 0
  }));

  const byRole = [...roleStatsMap.values()]
    .map((item) => ({
      ...item,
      winRate: item.gamesPlayed > 0 ? Math.round((item.wins / item.gamesPlayed) * 1000) / 10 : 0
    }))
    .sort((a, b) => b.gamesPlayed - a.gamesPlayed || b.winRate - a.winRate);

  const history = validGames.slice(0, 50).map((g) => ({
    id: g.id,
    roomCode: g.roomCode,
    mode: g.mode,
    nameMode: g.nameMode,
    startedAt: g.startedAt,
    endedAt: g.endedAt,
    daysCount: g.daysCount || 1,
    winnerTeam: g.winnerTeam,
    winnerLabel: g.winnerLabel,
    players: Array.isArray(g.players) ? g.players : [],
    timeline: Array.isArray(g.timeline) ? g.timeline : []
  }));

  return {
    totalGames,
    byPlayer,
    byTeam,
    byRole,
    history
  };
}

module.exports = {
  TEAM_LABELS,
  buildStatsSummary
};
