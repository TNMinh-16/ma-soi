const crypto = require('crypto');

/**
 * Xử lý các vai có cơ chế đặc biệt cho toàn bộ 33 lá bài Ma Sói:
 * - Cupid, Hầu gái, Cô bé, Phù thủy, Bán sói, Thợ săn, Phe thứ ba
 * - Sói Con, Sói Đầu Đàn, Sói Ẩn Mình, Sói Nguyền, Bạch Lang Vương
 * - Già làng, Pháp sư câm, Thị trưởng, Thám tử, Chàng ngốc, Kẻ đỡ đòn,
 *   Gấu thuần hóa, Cáo, Hiệp sĩ gỉ sét, Giám ngục, Hai chị em, Kẻ gây rối
 * - Kẻ chán đời, Kẻ thổi sáo, Sát thủ, Thiên sứ, Đứa trẻ hoang dã
 */

function formatTeamText(team) {
  if (team === 'werewolf') return 'Phe Ma sói';
  if (team === 'third_party') return 'Phe thứ ba';
  return 'Phe Dân làng';
}

function getSpecialHandler(player, rolesMap) {
  if (!player) return null;
  const role = rolesMap?.get(player.roleId);
  return role?.actionParams?.specialHandler || null;
}

function hasSpecial(player, rolesMap, handlerName) {
  if (!player) return false;
  return getSpecialHandler(player, rolesMap) === handlerName || player.roleId === handlerName;
}

// Danh sách các thành viên dậy cùng bầy Ma sói ban đêm (gồm cả Bạch Lang Vương)
function isWolfPackParticipant(player, rolesMap) {
  if (!player) return false;
  return (
    player.currentTeam === 'werewolf' ||
    Boolean(player.statuses?.turnedWolf) ||
    hasSpecial(player, rolesMap, 'white_wolf')
  );
}

// Nhóm biểu kiến khi bị soi bởi Tiên tri / Thám tử / Cáo / Gấu / Cô bé (Sói Ẩn Mình ngụy trang thành Dân)
function getApparentTeam(player, rolesMap) {
  if (!player) return 'villager';
  if (hasSpecial(player, rolesMap, 'hidden_wolf')) return 'villager';
  if (player.statuses?.turnedWolf) return 'werewolf';
  return player.currentTeam;
}

function isWolfForInspect(player, rolesMap) {
  if (!player) return false;
  if (hasSpecial(player, rolesMap, 'hidden_wolf')) return false;
  if (player.currentTeam === 'werewolf' || player.statuses?.turnedWolf) return true;
  if (hasSpecial(player, rolesMap, 'white_wolf')) return true;
  return false;
}

function getWolfVoteWeight(player, rolesMap) {
  return hasSpecial(player, rolesMap, 'alpha_wolf') ? 2 : 1;
}

function getAliveWolfTeammatesList(room, rolesMap = null) {
  return room.players
    .filter((p) => p.alive && isWolfPackParticipant(p, rolesMap))
    .map((w) => ({ publicId: w.publicId, displayName: w.displayName }));
}

function getAllWolfTeammatesList(room, rolesMap = null) {
  return room.players
    .filter((p) => isWolfPackParticipant(p, rolesMap))
    .map((w) => ({ publicId: w.publicId, displayName: w.displayName }));
}

// Helper dùng chung tìm 2 người sống liền kề theo vòng tròn phòng
function getAdjacentAlivePlayers(room, centerPlayer) {
  const aliveList = room.players.filter((p) => p.alive);
  if (aliveList.length <= 1) return { left: null, right: null, group: aliveList };

  const idx = aliveList.findIndex((p) => p.publicId === centerPlayer.publicId);
  if (idx === -1) return { left: null, right: null, group: [] };

  const left = aliveList[(idx - 1 + aliveList.length) % aliveList.length];
  const right = aliveList[(idx + 1) % aliveList.length];
  const uniqueMap = new Map();
  for (const p of [left, centerPlayer, right]) {
    if (p) uniqueMap.set(p.publicId, p);
  }
  return { left, right, group: [...uniqueMap.values()] };
}

// Helper dùng chung để biến một người chơi thành Ma sói (Bán sói, Sói Nguyền, Đứa trẻ hoang dã)
function transformPlayerToWerewolf({
  room,
  game,
  player,
  rolesMap,
  io,
  events = null,
  playerNotice,
  wolfNotice,
  publicEvent,
  logKey = 'halfWolfLog',
  logText
}) {
  if (!player || player.statuses?.turnedWolf) return false;
  const role = rolesMap.get(player.roleId);
  player.statuses.turnedWolf = true;
  player.currentTeam = 'werewolf';

  const wolfList = getAllWolfTeammatesList(room, rolesMap);
  if (events && publicEvent) events.push(publicEvent);

  io.to(`player:${player.sessionId}`).emit('game:your_role', {
    role: {
      id: role?.id || player.roleId,
      name: `${role?.name || player.roleId} (Đã hóa sói)`,
      emoji: '🐺',
      team: 'werewolf',
      description: playerNotice || 'Bạn đã hóa thành Ma sói! Từ đêm sau bạn tham gia bỏ phiếu cùng bầy sói.'
    },
    wolfTeammates: wolfList
  });
  io.to(`player:${player.sessionId}`).emit('game:night_feedback', {
    message: `🐺 ${playerNotice || 'Bạn đã hóa thành Ma sói từ đêm sau!'}`
  });

  for (const wolf of room.players) {
    if (wolf.alive && isWolfPackParticipant(wolf, rolesMap) && wolf.publicId !== player.publicId) {
      const wRole = rolesMap.get(wolf.roleId);
      if (wRole) {
        io.to(`player:${wolf.sessionId}`).emit('game:your_role', {
          role: {
            id: wRole.id,
            name: wRole.name,
            emoji: wRole.emoji,
            team: wolf.currentTeam,
            description: wRole.description
          },
          wolfTeammates: wolfList
        });
      }
      io.to(`player:${wolf.sessionId}`).emit('game:night_feedback', {
        message: `🐺 ${wolfNotice || `${player.displayName} vừa gia nhập bầy Ma sói!`}`
      });
    }
  }

  if (game?.nightActions && logText) {
    game.nightActions[logKey] = logText;
  }

  if (player.statuses?.loverId) {
    const partner = room.players.find((p) => p.publicId === player.statuses.loverId);
    if (partner) {
      const isMixed = player.currentTeam !== partner.currentTeam;
      io.to(`player:${player.sessionId}`).emit('game:lover_assigned', {
        lover: { publicId: partner.publicId, displayName: partner.displayName },
        isMixedTeam: isMixed
      });
      io.to(`player:${partner.sessionId}`).emit('game:lover_assigned', {
        lover: { publicId: player.publicId, displayName: player.displayName },
        isMixedTeam: isMixed
      });
    }
  }

  return true;
}

// === 1. CUPID (GHÉP ĐÔI ĐÊM 1) ===
function applyCupidPair({ room, game, actor, p1, p2, io }) {
  p1.statuses.loverId = p2.publicId;
  p2.statuses.loverId = p1.publicId;
  game.lovers = [p1.publicId, p2.publicId];

  const isMixed = p1.currentTeam !== p2.currentTeam;
  const sendPairNotice = (me, partner) => {
    const teamNote = isMixed
      ? ' Hai bạn thuộc hai phe đối lập và trở thành Phe thứ ba "Cặp đôi" — thắng nếu là 2 người sống sót cuối cùng!'
      : ' Hai bạn cùng phe — một người chết thì người kia sẽ chết theo.';
    io.to(`player:${me.sessionId}`).emit('game:lover_assigned', {
      lover: { publicId: partner.publicId, displayName: partner.displayName },
      isMixedTeam: isMixed
    });
    io.to(`player:${me.sessionId}`).emit('game:night_feedback', {
      message: `💘 Bạn đã được Cupid ghép đôi với ${partner.displayName}!${teamNote}`
    });
  };

  sendPairNotice(p1, p2);
  if (p1.publicId !== p2.publicId) {
    sendPairNotice(p2, p1);
  }

  game.nightActions.cupidLog = `Cupid (${actor.displayName}) đã ghép đôi ${p1.displayName} & ${p2.displayName}.`;
  return `Bạn đã ghép đôi ${p1.displayName} và ${p2.displayName}.`;
}

// === 2. HẦU GÁI (CHỌN CHỦ NHÂN & THỪA KẾ KHI CHỦ NHÂN CHẾT) ===
function applyMaidMaster({ game, actor, master }) {
  actor.statuses.masterId = master.publicId;
  game.nightActions.maidLog = `Hầu gái (${actor.displayName}) chọn Chủ nhân là ${master.displayName}.`;
  return `🛎️ Bạn đã chọn ${master.displayName} làm Chủ nhân.`;
}

function applyMaidInheritanceOnDeath({ room, game, deadPlayer, rolesMap, io }) {
  const maids = room.players.filter(
    (p) => p.alive && p.statuses?.masterId === deadPlayer.publicId
  );
  if (maids.length === 0) return;

  const deadRole = rolesMap.get(deadPlayer.roleId);
  if (!deadRole) return;

  for (const maid of maids) {
    maid.roleId = deadPlayer.roleId;
    maid.currentTeam = deadPlayer.currentTeam;
    maid.statuses.masterId = null;
    maid.statuses.lastProtectedTargetId = null;
    if (deadPlayer.statuses?.turnedWolf) {
      maid.statuses.turnedWolf = true;
    }
    if (deadRole.actionType === 'witch_potions') {
      maid.statuses.witchSaveLeft = deadPlayer.statuses?.witchSaveLeft ?? 1;
      maid.statuses.witchKillLeft = deadPlayer.statuses?.witchKillLeft ?? 1;
    }
    if (hasSpecial(deadPlayer, rolesMap, 'cursed_wolf')) {
      maid.statuses.curseLeft = deadPlayer.statuses?.curseLeft ?? 1;
    }
    if (hasSpecial(deadPlayer, rolesMap, 'troublemaker')) {
      maid.statuses.troublemakerLeft = deadPlayer.statuses?.troublemakerLeft ?? 1;
    }

    const wolfList = isWolfPackParticipant(maid, rolesMap) ? getAllWolfTeammatesList(room, rolesMap) : null;

    io.to(`player:${maid.sessionId}`).emit('game:your_role', {
      role: {
        id: deadRole.id,
        name: deadRole.name,
        emoji: deadRole.emoji,
        team: maid.currentTeam,
        description: deadRole.description
      },
      wolfTeammates: wolfList
    });
    io.to(`player:${maid.sessionId}`).emit('game:night_feedback', {
      message: `🛎️ Chủ nhân ${deadPlayer.displayName} đã chết! Bạn lập tức thừa kế vai ${deadRole.emoji || ''} ${deadRole.name} (${formatTeamText(maid.currentTeam)}).`
    });

    if (maid.currentTeam === 'werewolf') {
      for (const wolf of room.players) {
        if (wolf.alive && isWolfPackParticipant(wolf, rolesMap) && wolf.publicId !== maid.publicId) {
          const wRole = rolesMap.get(wolf.roleId);
          if (wRole) {
            io.to(`player:${wolf.sessionId}`).emit('game:your_role', {
              role: {
                id: wRole.id,
                name: wRole.name,
                emoji: wRole.emoji,
                team: wolf.currentTeam,
                description: wRole.description
              },
              wolfTeammates: wolfList
            });
          }
          io.to(`player:${wolf.sessionId}`).emit('game:night_feedback', {
            message: `🐺 ${maid.displayName} vừa thừa kế vai Ma sói từ Chủ nhân và gia nhập bầy sói!`
          });
        }
      }
    }

    if (game?.nightActions) {
      game.nightActions.maidInheritLog = game.nightActions.maidInheritLog || [];
      game.nightActions.maidInheritLog.push(
        `Hầu gái ${maid.displayName} thừa kế vai ${deadRole.name} của ${deadPlayer.displayName}.`
      );
    }
  }
}

// === 3. ĐỨA TRẺ HOANG DÃ (CHỌN HÌNH MẪU & HÓA SÓI KHI HÌNH MẪU CHẾT) ===
function applyWildChildModel({ game, actor, model }) {
  actor.statuses.roleModelId = model.publicId;
  game.nightActions.wildChildLog = `Đứa trẻ hoang dã (${actor.displayName}) chọn Hình mẫu là ${model.displayName}.`;
  return `🧒 Bạn đã chọn ${model.displayName} làm Hình mẫu. Nếu người này chết, bạn sẽ hóa thành Ma sói.`;
}

function triggerWildChildOnDeath({ room, game, deadPlayer, rolesMap, io }) {
  const children = room.players.filter(
    (p) => p.alive && !p.statuses?.turnedWolf && p.statuses?.roleModelId === deadPlayer.publicId
  );
  for (const child of children) {
    transformPlayerToWerewolf({
      room,
      game,
      player: child,
      rolesMap,
      io,
      playerNotice: `Hình mẫu ${deadPlayer.displayName} của bạn đã chết! Bạn lập tức hóa thành Ma sói từ đêm sau.`,
      wolfNotice: `${child.displayName} (Đứa trẻ hoang dã) mất Hình mẫu nên đã hóa thành Ma sói và gia nhập bầy!`,
      logKey: 'wildChildTransformLog',
      logText: `${child.displayName} hóa thành Ma sói vì Hình mẫu ${deadPlayer.displayName} đã chết.`
    });
  }
}

// === 4. CÔ BÉ & HAI CHỊ EM ===
function generateLittleGirlHint(room, game, actor, rolesMap = null) {
  const aliveWolves = room.players.filter((p) => p.alive && isWolfForInspect(p, rolesMap));
  let aliveNonWolves = room.players.filter(
    (p) => p.alive && !isWolfForInspect(p, rolesMap) && p.publicId !== actor.publicId
  );
  if (aliveNonWolves.length === 0) {
    aliveNonWolves = room.players.filter((p) => p.alive && !isWolfForInspect(p, rolesMap));
  }

  if (aliveWolves.length === 0 || aliveNonWolves.length === 0) {
    const msg = '👧 Đêm nay không còn đủ Ma sói để nhận manh mối.';
    if (game?.nightActions) {
      game.nightActions.littleGirlLog = game.nightActions.littleGirlLog || [];
      game.nightActions.littleGirlLog.push(`${actor.displayName}: Không có manh mối.`);
    }
    return msg;
  }

  const wolfPick = aliveWolves[crypto.randomInt(0, aliveWolves.length)];
  const nonWolfPick = aliveNonWolves[crypto.randomInt(0, aliveNonWolves.length)];
  const pair = crypto.randomInt(0, 2) === 0 ? [wolfPick, nonWolfPick] : [nonWolfPick, wolfPick];

  const msg = `👧 Manh mối đêm nay: Một trong hai người này là Ma sói: ${pair[0].displayName}, ${pair[1].displayName}.`;
  if (game?.nightActions) {
    game.nightActions.littleGirlLog = game.nightActions.littleGirlLog || [];
    game.nightActions.littleGirlLog.push(`${actor.displayName} nhận manh mối: ${pair[0].displayName}, ${pair[1].displayName}.`);
  }
  return msg;
}

function buildTwoSistersMessage(room, rolesMap, actor) {
  const sisters = room.players.filter(
    (p) => p.alive && p.publicId !== actor.publicId && hasSpecial(p, rolesMap, 'two_sisters')
  );
  if (sisters.length === 0) {
    return '👭 Đêm nay không có người Chị Em nào khác đang sống trong phòng.';
  }
  return `👭 Hai chị em nhận mặt nhau: Người chị em phe Dân làng của bạn là ${sisters.map((s) => s.displayName).join(', ')}.`;
}

// === 5. BÁN SÓI ===
function tryHalfWolfTransform({ room, game, victim, rolesMap, io, events }) {
  const isHalfWolf = hasSpecial(victim, rolesMap, 'half_wolf');
  if (!isHalfWolf || victim.statuses?.turnedWolf) {
    return false;
  }
  return transformPlayerToWerewolf({
    room,
    game,
    player: victim,
    rolesMap,
    io,
    events,
    publicEvent: `${victim.displayName} (Bán sói) bị Ma sói cắn và đã hóa thành Ma sói!`,
    playerNotice: 'Bạn đã bị Ma sói cắn đêm qua nhưng không chết — bạn đã hóa thành Ma sói từ đêm sau!',
    wolfNotice: `${victim.displayName} là Bán sói bị cắn đêm qua và đã gia nhập bầy Ma sói!`,
    logKey: 'halfWolfLog',
    logText: `${victim.displayName} hóa thành Ma sói.`
  });
}

// === 6. THÁM TỬ, CÁO, GẤU THUẦN HÓA, HIỆP SĨ GỈ SÉT ===
function inspectDetectivePair(rolesMap, p1, p2) {
  const same = getApparentTeam(p1, rolesMap) === getApparentTeam(p2, rolesMap);
  return {
    same,
    message: same
      ? `🕵️ Kết quả điều tra: ${p1.displayName} và ${p2.displayName} THUỘC CÙNG MỘT PHE.`
      : `🕵️ Kết quả điều tra: ${p1.displayName} và ${p2.displayName} KHÁC PHE NHAU.`
  };
}

function inspectFoxArea(room, rolesMap, actor, centerTarget) {
  const { group } = getAdjacentAlivePlayers(room, centerTarget);
  const hasWolf = group.some((p) => isWolfForInspect(p, rolesMap));
  const names = group.map((p) => p.displayName).join(', ');

  if (hasWolf) {
    return {
      hasWolf: true,
      message: `🦊 Đánh hơi nhóm (${names}): CÓ ít nhất 1 Ma sói! Bạn vẫn giữ nguyên năng lực.`
    };
  }
  actor.statuses.foxLostPower = true;
  return {
    hasWolf: false,
    message: `🦊 Đánh hơi nhóm (${names}): KHÔNG có Ma sói nào. Bạn đã mất năng lực từ đêm sau!`
  };
}

function triggerBearTamerMorning(room, rolesMap, events) {
  const bearTamers = room.players.filter((p) => p.alive && hasSpecial(p, rolesMap, 'bear_tamer'));
  for (const tamer of bearTamers) {
    const { left, right } = getAdjacentAlivePlayers(room, tamer);
    const neighbors = [left, right].filter((n) => n && n.publicId !== tamer.publicId);
    if (neighbors.some((n) => isWolfForInspect(n, rolesMap))) {
      events.push(`🐻 Gấu gầm! Có Ma sói ở ngay sát bên Gấu thuần hóa (${tamer.displayName})!`);
    }
  }
}

function triggerRustyKnightOnWolfBite({ room, game, victim, rolesMap, events }) {
  if (!hasSpecial(victim, rolesMap, 'rusty_knight')) return;

  // Tìm con Sói còn sống gần nhất theo vòng tròn quanh Hiệp sĩ
  const total = room.players.length;
  const startIdx = room.players.findIndex((p) => p.publicId === victim.publicId);
  if (startIdx === -1) return;

  let nearestWolf = null;
  for (let dist = 1; dist < total; dist += 1) {
    const candidates = [
      room.players[(startIdx - dist + total) % total],
      room.players[(startIdx + dist) % total]
    ];
    for (const c of candidates) {
      if (c && c.alive && isWolfPackParticipant(c, rolesMap)) {
        nearestWolf = c;
        break;
      }
    }
    if (nearestWolf) break;
  }

  if (nearestWolf) {
    nearestWolf.statuses.rustyDieDay = game.dayNumber + 1;
    if (events) {
      events.push(`⚔️ Hiệp sĩ gỉ sét (${victim.displayName}) đã làm một con Ma sói bị nhiễm gỉ sét và sẽ chết vào đêm tới!`);
    }
  }
}

// === 7. KIỂM TRA ĐIỀU KIỆN THẮNG (BAO GỒM THIÊN SỨ, KẺ THỔI SÁO, CẶP ĐÔI, PHE THỨ BA) ===
function checkWinConditionWithSpecials({
  room,
  game,
  rolesMap,
  justLynchedPlayer = null,
  justDiedPlayers = []
}) {
  // 1) Thiên sứ thắng ngay nếu bị chết ở Ngày 1 hoặc Đêm 1
  if (game?.dayNumber === 1) {
    const deadAngel =
      justDiedPlayers.find((p) => hasSpecial(p, rolesMap, 'angel') && !p.alive && p.currentTeam === 'third_party') ||
      room.players.find(
        (p) =>
          hasSpecial(p, rolesMap, 'angel') &&
          p.currentTeam === 'third_party' &&
          !p.alive &&
          p.deathInfo?.dayNumber === 1
      );
    if (deadAngel) {
      return {
        winnerTeam: 'third_party',
        winnerLabel: `😇 Phe thứ ba: Thiên sứ (${deadAngel.displayName}) chiến thắng vì bị loại ngay trong Ngày/Đêm 1!`,
        winnerPlayerPublicId: deadAngel.publicId,
        winnerRoleId: deadAngel.roleId
      };
    }
  }

  // 2) Phe thứ ba thắng ngay khi bị treo cổ ban ngày (kiểu Kẻ chán đời / Jester)
  if (justLynchedPlayer && justLynchedPlayer.currentTeam === 'third_party') {
    const lynchRole = rolesMap.get(justLynchedPlayer.roleId);
    if (lynchRole?.thirdPartyWinCondition === 'lynched_day') {
      return {
        winnerTeam: 'third_party',
        winnerLabel: `🃏 Phe thứ ba (${lynchRole.name} - ${justLynchedPlayer.displayName}) chiến thắng vì bị treo cổ!`,
        winnerPlayerPublicId: justLynchedPlayer.publicId,
        winnerRoleId: lynchRole.id
      };
    }
  }

  const alive = room.players.filter((p) => p.alive);

  // 3) Kẻ thổi sáo: thắng ngay khi tất cả người chơi còn sống (ngoài Kẻ thổi sáo) đều đã bị thôi miên
  const alivePipers = alive.filter((p) => hasSpecial(p, rolesMap, 'pied_piper'));
  if (alivePipers.length > 0 && alive.length > alivePipers.length) {
    const othersAllCharmed = alive
      .filter((p) => !hasSpecial(p, rolesMap, 'pied_piper'))
      .every((p) => Boolean(p.statuses?.charmed));
    if (othersAllCharmed) {
      return {
        winnerTeam: 'third_party',
        winnerLabel: `🎶 Phe thứ ba: Kẻ thổi sáo (${alivePipers.map((p) => p.displayName).join(', ')}) đã thôi miên cả làng và chiến thắng!`,
        winnerPlayerPublicId: alivePipers.length === 1 ? alivePipers[0].publicId : undefined,
        winnerRoleId: 'pied_piper'
      };
    }
  }

  // 4) Cặp đôi Cupid khác phe sống sót cuối cùng (còn đúng 2 người là cặp đôi)
  if (Array.isArray(game?.lovers) && game.lovers.length === 2 && alive.length === 2) {
    const [id1, id2] = game.lovers;
    const p1 = alive.find((p) => p.publicId === id1);
    const p2 = alive.find((p) => p.publicId === id2);
    if (p1 && p2 && p1.currentTeam !== p2.currentTeam) {
      return {
        winnerTeam: 'lovers',
        winnerLabel: `💘 Phe thứ ba: Cặp đôi (${p1.displayName} & ${p2.displayName}) chiến thắng!`
      };
    }
  }

  // 5) Phe thứ ba có điều kiện sống sót một mình cuối cùng (Bạch Lang Vương, Sát Thủ, v.v.)
  const aliveLastStanding = alive.filter((p) => {
    if (p.currentTeam !== 'third_party') return false;
    return rolesMap.get(p.roleId)?.thirdPartyWinCondition === 'last_standing';
  });

  if (alive.length > 0 && alive.every((p) => p.currentTeam === 'third_party')) {
    const firstRole = rolesMap.get(alive[0].roleId);
    if (firstRole?.thirdPartyWinCondition === 'last_standing' && alive.every((p) => p.roleId === firstRole.id)) {
      return {
        winnerTeam: 'third_party',
        winnerLabel: `🎭 Phe thứ ba (${firstRole.name}) chiến thắng!`,
        winnerRoleId: firstRole.id
      };
    }
  }

  // 6) Điều kiện thắng chuẩn: chỉ kết thúc khi không còn phe thứ ba dạng last_standing đang sống
  if (aliveLastStanding.length > 0) {
    return null;
  }

  const aliveWolves = alive.filter((p) => p.currentTeam === 'werewolf');
  const aliveOthers = alive.filter((p) => p.currentTeam !== 'werewolf');

  if (aliveWolves.length === 0) {
    return {
      winnerTeam: 'villager',
      winnerLabel: 'Phe Dân làng chiến thắng!'
    };
  }

  if (aliveWolves.length >= aliveOthers.length) {
    return {
      winnerTeam: 'werewolf',
      winnerLabel: 'Phe Ma sói chiến thắng!'
    };
  }

  return null;
}

module.exports = {
  getSpecialHandler,
  hasSpecial,
  isWolfPackParticipant,
  getApparentTeam,
  isWolfForInspect,
  getWolfVoteWeight,
  getAliveWolfTeammatesList,
  getAllWolfTeammatesList,
  getAdjacentAlivePlayers,
  transformPlayerToWerewolf,
  applyCupidPair,
  applyMaidMaster,
  applyMaidInheritanceOnDeath,
  applyWildChildModel,
  triggerWildChildOnDeath,
  generateLittleGirlHint,
  buildTwoSistersMessage,
  tryHalfWolfTransform,
  inspectDetectivePair,
  inspectFoxArea,
  triggerBearTamerMorning,
  triggerRustyKnightOnWolfBite,
  checkWinConditionWithSpecials
};
