const crypto = require('crypto');

/**
 * Xử lý các vai có cơ chế đặc biệt mà dữ liệu chung chưa mô tả hết:
 * - Cupid (ghép đôi đêm 1, chết theo nhau, cặp đôi khác phe thành Phe thứ ba)
 * - Hầu gái (chọn Chủ nhân đêm 1, Chủ nhân chết lập tức thừa kế vai và phe)
 * - Cô bé (mỗi đêm nhận 1 manh mối gồm 1 Ma sói thật và 1 người không phải Sói)
 * - Phù thủy (biết nạn nhân sói cắn, cứu/độc mỗi loại 1 lần, mặc định không dùng cả 2 trong 1 đêm)
 * - Bán sói (bị Sói cắn không bảo vệ/cứu thì không chết mà hóa thành Ma sói từ đêm sau)
 * - Thợ săn (luôn được bắn 1 người khi chết bởi mọi nguyên nhân)
 * - Phe thứ ba (lynched_day, last_standing, survive_to_end)
 */

function formatTeamText(team) {
  if (team === 'werewolf') return 'Phe Ma sói';
  if (team === 'third_party') return 'Phe thứ ba';
  return 'Phe Dân làng';
}

function getAliveWolfTeammatesList(room) {
  return room.players
    .filter((p) => p.alive && p.currentTeam === 'werewolf')
    .map((w) => ({ publicId: w.publicId, displayName: w.displayName }));
}

function getAllWolfTeammatesList(room) {
  return room.players
    .filter((p) => p.currentTeam === 'werewolf')
    .map((w) => ({ publicId: w.publicId, displayName: w.displayName }));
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

    const wolfList = maid.currentTeam === 'werewolf' ? getAllWolfTeammatesList(room) : null;

    // Cập nhật ngay vai mới cho Hầu gái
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

    // Nếu Hầu gái trở thành Ma sói -> thông báo cho đồng bọn Sói còn sống
    if (maid.currentTeam === 'werewolf') {
      for (const wolf of room.players) {
        if (wolf.alive && wolf.currentTeam === 'werewolf' && wolf.publicId !== maid.publicId) {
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

// === 3. CÔ BÉ (MANH MỐI 1 SÓI + 1 KHÔNG PHẢI SÓI MỖI ĐÊM) ===
function generateLittleGirlHint(room, game, actor) {
  const aliveWolves = room.players.filter((p) => p.alive && p.currentTeam === 'werewolf');
  let aliveNonWolves = room.players.filter(
    (p) => p.alive && p.currentTeam !== 'werewolf' && p.publicId !== actor.publicId
  );
  if (aliveNonWolves.length === 0) {
    aliveNonWolves = room.players.filter((p) => p.alive && p.currentTeam !== 'werewolf');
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

// === 4. BÁN SÓI (BỊ SÓI CẮN KHÔNG ĐƯỢC CỨU/BẢO VỆ -> HÓA SÓI) ===
function tryHalfWolfTransform({ room, game, victim, rolesMap, io, events }) {
  const role = rolesMap.get(victim.roleId);
  const isHalfWolf = role?.actionParams?.specialHandler === 'half_wolf' || victim.roleId === 'half_wolf';
  if (!isHalfWolf || victim.statuses?.turnedWolf) {
    return false;
  }

  victim.statuses.turnedWolf = true;
  victim.currentTeam = 'werewolf';

  const wolfList = getAllWolfTeammatesList(room);
  events.push(`${victim.displayName} (Bán sói) bị Ma sói cắn và đã hóa thành Ma sói!`);

  // Gửi thông báo riêng cho Bán sói vừa hóa sói
  io.to(`player:${victim.sessionId}`).emit('game:your_role', {
    role: {
      id: role.id,
      name: `${role.name} (Đã hóa sói)`,
      emoji: '🐺',
      team: 'werewolf',
      description: 'Bạn đã bị Ma sói cắn và hóa thành Ma sói! Từ đêm sau bạn tham gia bỏ phiếu cùng bầy sói.'
    },
    wolfTeammates: wolfList
  });
  io.to(`player:${victim.sessionId}`).emit('game:night_feedback', {
    message: '🌑 Bạn đã bị Ma sói cắn đêm qua nhưng không chết — bạn đã hóa thành Ma sói từ đêm sau!'
  });

  // Báo cho các Ma sói khác biết có đồng đội mới
  for (const wolf of room.players) {
    if (wolf.alive && wolf.currentTeam === 'werewolf' && wolf.publicId !== victim.publicId) {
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
        message: `🐺 ${victim.displayName} là Bán sói bị cắn đêm qua và đã gia nhập bầy Ma sói!`
      });
    }
  }

  if (game?.nightActions) {
    game.nightActions.halfWolfLog = `${victim.displayName} hóa thành Ma sói.`;
  }

  // Cập nhật trạng thái cặp đôi Cupid nếu Bán sói đang được ghép đôi
  if (victim.statuses?.loverId) {
    const partner = room.players.find((p) => p.publicId === victim.statuses.loverId);
    if (partner) {
      const isMixed = victim.currentTeam !== partner.currentTeam;
      io.to(`player:${victim.sessionId}`).emit('game:lover_assigned', {
        lover: { publicId: partner.publicId, displayName: partner.displayName },
        isMixedTeam: isMixed
      });
      io.to(`player:${partner.sessionId}`).emit('game:lover_assigned', {
        lover: { publicId: victim.publicId, displayName: victim.displayName },
        isMixedTeam: isMixed
      });
    }
  }

  return true;
}

// === 5. KIỂM TRA ĐIỀU KIỆN THẮNG (BAO GỒM PHE THỨ BA & CẶP ĐÔI CUPID) ===
function checkWinConditionWithSpecials({ room, game, rolesMap, justLynchedPlayer = null }) {
  // 1) Phe thứ ba thắng ngay khi bị treo cổ ban ngày (kiểu Kẻ chán đời / Jester)
  if (justLynchedPlayer && justLynchedPlayer.currentTeam === 'third_party') {
    const lynchRole = rolesMap.get(justLynchedPlayer.roleId);
    if (lynchRole?.thirdPartyWinCondition === 'lynched_day') {
      return {
        winnerTeam: 'third_party',
        winnerLabel: `🎭 Phe thứ ba (${lynchRole.name} - ${justLynchedPlayer.displayName}) chiến thắng vì bị treo cổ!`,
        winnerPlayerPublicId: justLynchedPlayer.publicId,
        winnerRoleId: lynchRole.id
      };
    }
  }

  const alive = room.players.filter((p) => p.alive);

  // 2) Cặp đôi Cupid khác phe sống sót cuối cùng (còn đúng 2 người là cặp đôi)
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

  // 3) Phe thứ ba có điều kiện sống sót một mình cuối cùng (last_standing)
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

  // 4) Điều kiện thắng chuẩn: chỉ kết thúc khi không còn phe thứ ba dạng last_standing đang sống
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
  getAliveWolfTeammatesList,
  getAllWolfTeammatesList,
  applyCupidPair,
  applyMaidMaster,
  applyMaidInheritanceOnDeath,
  generateLittleGirlHint,
  tryHalfWolfTransform,
  checkWinConditionWithSpecials
};
