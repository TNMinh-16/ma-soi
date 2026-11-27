const crypto = require('crypto');
const {
  applyCupidPair,
  applyMaidMaster,
  generateLittleGirlHint,
  tryHalfWolfTransform
} = require('./specialRoles');

/**
 * Bộ xử lý hành động ban đêm theo dữ liệu lá bài (data-driven).
 * Hỗ trợ đầy đủ: protect, wolf_vote, inspect_role, select_one, select_two,
 * witch_potions (Phù thủy), matchmake (Cupid), Hầu gái và Cô bé.
 */

function buildNightQueue(room, rolesMap, dayNumber) {
  const roleIdsInGame = new Set();

  for (const [roleId, qty] of Object.entries(room.deckConfig || {})) {
    if (Number(qty) > 0) roleIdsInGame.add(roleId);
  }
  for (const p of room.players) {
    if (p.roleId) roleIdsInGame.add(p.roleId);
    if (p.statuses?.turnedWolf) roleIdsInGame.add('werewolf');
  }

  const queue = [];
  for (const roleId of roleIdsInGame) {
    const role = rolesMap.get(roleId);
    if (!role) continue;
    if (role.activeNights === 'none') continue;
    if (role.activeNights === 'first_only' && dayNumber !== 1) continue;

    const hasSpecialNight = role.actionParams?.specialHandler === 'little_girl';
    if (role.actionType === 'none' && !hasSpecialNight) continue;

    queue.push({
      order: Number(role.nightOrder) || 999,
      roleId: role.id,
      label: role.name,
      emoji: role.emoji || '🌙',
      status: 'pending'
    });
  }

  queue.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.roleId.localeCompare(b.roleId);
  });

  return queue;
}

function getStepActors(room, stepRole) {
  if (!stepRole) return [];
  if (stepRole.actionType === 'wolf_vote') {
    return room.players.filter(
      (p) =>
        p.alive &&
        (p.roleId === stepRole.id || p.currentTeam === 'werewolf' || p.statuses?.turnedWolf)
    );
  }
  return room.players.filter((p) => p.alive && p.roleId === stepRole.id);
}

function buildPublicWolfVotes(room, game) {
  const votes = {};
  const aliveWolfIds = new Set(
    room.players
      .filter((p) => p.alive && p.currentTeam === 'werewolf')
      .map((p) => p.publicId)
  );
  for (const [pubId, target] of Object.entries(game.nightActions.wolfVotes || {})) {
    if (aliveWolfIds.has(pubId)) {
      votes[pubId] = target;
    }
  }
  return votes;
}

function chooseWolfTarget(room, game) {
  const votes = Object.values(buildPublicWolfVotes(room, game));
  if (votes.length === 0) return null;

  const counts = new Map();
  for (const choice of votes) {
    counts.set(choice, (counts.get(choice) || 0) + 1);
  }

  let maxVotes = 0;
  let topChoices = [];
  for (const [choice, count] of counts.entries()) {
    if (count > maxVotes) {
      maxVotes = count;
      topChoices = [choice];
    } else if (count === maxVotes) {
      topChoices.push(choice);
    }
  }

  if (topChoices.length === 0) return null;
  const picked = topChoices.length === 1 ? topChoices[0] : topChoices[crypto.randomInt(0, topChoices.length)];
  return picked === 'skip' ? null : picked;
}

function buildNightPromptForActor(room, stepRole, actor, actors, game) {
  const params = stepRole.actionParams || {};
  const allowSelf = Boolean(params.allowSelf);
  const allowSameConsecutive = params.allowSameConsecutive !== false;
  const actionType = stepRole.actionType;

  let candidates = room.players.filter((p) => p.alive);

  // Cô bé: nhận 1 manh mối tự động khi tới lượt đêm
  if (params.specialHandler === 'little_girl') {
    if (!game.nightActions.littleGirlHints?.[actor.publicId]) {
      game.nightActions.littleGirlHints = game.nightActions.littleGirlHints || {};
      game.nightActions.littleGirlHints[actor.publicId] = generateLittleGirlHint(room, game, actor);
    }
    const hintMessage = game.nightActions.littleGirlHints[actor.publicId];
    return {
      prompt: hintMessage,
      actionType: 'little_girl_hint',
      targetCount: 0,
      allowSkip: true,
      options: [],
      extra: { hintMessage }
    };
  }

  if (actionType === 'wolf_vote') {
    candidates = candidates.filter((p) => p.currentTeam !== 'werewolf');
    return {
      prompt: 'Chọn 1 nạn nhân để Ma sói cắn đêm nay (có thể chọn bỏ qua).',
      actionType,
      targetCount: 1,
      allowSkip: true,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {
        wolfTeammates: actors.map((w) => ({ publicId: w.publicId, displayName: w.displayName })),
        wolfVotes: buildPublicWolfVotes(room, game),
        wolfConfirmed: { ...(game.nightActions.wolfConfirmed || {}) }
      }
    };
  }

  if (actionType === 'protect') {
    candidates = candidates.filter((p) => {
      if (!allowSelf && p.publicId === actor.publicId) return false;
      if (!allowSameConsecutive && p.publicId === actor.statuses.lastProtectedTargetId) return false;
      return true;
    });
    return {
      prompt: 'Chọn 1 người để bảo vệ khỏi bị Ma sói cắn đêm nay.',
      actionType,
      targetCount: 1,
      allowSkip: true,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {
        lastProtectedTargetId: actor.statuses.lastProtectedTargetId || null
      }
    };
  }

  if (actionType === 'inspect_role') {
    candidates = candidates.filter((p) => allowSelf || p.publicId !== actor.publicId);
    return {
      prompt: 'Chọn 1 người chơi để soi danh tính đêm nay.',
      actionType,
      targetCount: 1,
      allowSkip: true,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {
        revealMode: params.revealMode || 'team'
      }
    };
  }

  if (actionType === 'witch_potions') {
    const victimId = game.nightActions.pendingWolfVictimId || chooseWolfTarget(room, game);
    if (victimId && game.nightActions.pendingWolfVictimId === undefined) {
      game.nightActions.pendingWolfVictimId = victimId;
    }
    const victim = victimId ? room.players.find((p) => p.alive && p.publicId === victimId) : null;
    const killCandidates = room.players.filter((p) => p.alive && (allowSelf || p.publicId !== actor.publicId));

    return {
      prompt: victim
        ? `Đêm nay Ma sói cắn: ${victim.displayName}. Bạn có thể dùng thuốc cứu hoặc thuốc độc (mỗi loại 1 lần).`
        : 'Đêm nay Ma sói không cắn ai. Bạn có muốn dùng thuốc độc không?',
      actionType,
      targetCount: 1,
      allowSkip: true,
      options: killCandidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {
        pendingWolfVictim: victim ? { publicId: victim.publicId, displayName: victim.displayName } : null,
        saveLeft: actor.statuses.witchSaveLeft ?? 0,
        killLeft: actor.statuses.witchKillLeft ?? 0,
        allowBothPotionsSameNight: Boolean(params.allowBothPotionsSameNight)
      }
    };
  }

  if (actionType === 'matchmake') {
    candidates = candidates.filter((p) => allowSelf || p.publicId !== actor.publicId);
    return {
      prompt: 'Chọn 2 người chơi để ghép đôi (nếu 1 người chết, người kia sẽ chết theo).',
      actionType,
      targetCount: 2,
      allowSkip: false,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {}
    };
  }

  if (actionType === 'select_one' || actionType === 'select_two') {
    const targetCount = actionType === 'select_two' ? 2 : Number(params.targetCount) || 1;
    candidates = candidates.filter((p) => allowSelf || p.publicId !== actor.publicId);
    const prompt =
      params.specialHandler === 'maid'
        ? 'Chọn 1 Chủ nhân. Khi Chủ nhân chết, bạn sẽ lập tức thừa kế vai và phe của họ.'
        : `Chọn ${targetCount} người chơi cho kỹ năng ${stepRole.name}.`;
    return {
      prompt,
      actionType,
      targetCount,
      allowSkip: params.specialHandler === 'maid' ? false : true,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {}
    };
  }

  return {
    prompt: `${stepRole.name}: đang trong lượt đêm.`,
    actionType: 'none',
    targetCount: 0,
    allowSkip: true,
    options: [],
    extra: {}
  };
}

function submitNightAction({ room, game, stepRole, actor, actors, action, targets, confirm, rolesMap, io }) {
  const actionType = stepRole.actionType;
  const params = stepRole.actionParams || {};
  const targetList = Array.isArray(targets) ? targets.filter(Boolean) : [];

  // Cô bé đóng thông báo manh mối
  if (params.specialHandler === 'little_girl') {
    game.nightActions.stepSubmitted[actor.publicId] = true;
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return { ok: true, allActorsDone: allDone, feedback: null };
  }

  if (action === 'skip' || targetList[0] === 'skip') {
    if (actionType === 'wolf_vote') {
      game.nightActions.wolfVotes[actor.publicId] = 'skip';
      game.nightActions.wolfConfirmed[actor.publicId] = confirm !== false;
      const allConfirmed = actors.every((w) => Boolean(game.nightActions.wolfConfirmed[w.publicId]));
      return {
        ok: true,
        wolfSync: true,
        allActorsDone: allConfirmed,
        feedback: null
      };
    }

    game.nightActions.stepSubmitted[actor.publicId] = true;
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message: 'Bạn đã chọn bỏ qua lượt đêm nay.' }
    };
  }

  if (actionType === 'wolf_vote') {
    const targetId = targetList[0];
    const target = room.players.find((p) => p.alive && p.publicId === targetId && p.currentTeam !== 'werewolf');
    if (!target) {
      return { ok: false, error: 'Mục tiêu không hợp lệ cho Ma sói.' };
    }
    game.nightActions.wolfVotes[actor.publicId] = target.publicId;
    game.nightActions.wolfConfirmed[actor.publicId] = Boolean(confirm);

    const allConfirmed = actors.every((w) => Boolean(game.nightActions.wolfConfirmed[w.publicId]));
    return {
      ok: true,
      wolfSync: true,
      allActorsDone: allConfirmed,
      feedback: null
    };
  }

  if (game.nightActions.stepSubmitted[actor.publicId]) {
    return { ok: false, error: 'Bạn đã hoàn tất hành động cho lượt này rồi.' };
  }

  if (actionType === 'protect') {
    const targetId = targetList[0];
    const allowSelf = Boolean(params.allowSelf);
    const allowSameConsecutive = params.allowSameConsecutive !== false;
    const target = room.players.find((p) => p.alive && p.publicId === targetId);
    if (!target) return { ok: false, error: 'Người chơi không hợp lệ hoặc đã chết.' };
    if (!allowSelf && target.publicId === actor.publicId) {
      return { ok: false, error: 'Bạn không thể tự bảo vệ bản thân.' };
    }
    if (!allowSameConsecutive && target.publicId === actor.statuses.lastProtectedTargetId) {
      return { ok: false, error: 'Không được bảo vệ cùng một người 2 đêm liên tiếp.' };
    }

    game.nightActions.protectedTargetId = target.publicId;
    game.nightActions.protectActorId = actor.publicId;
    game.nightActions.stepSubmitted[actor.publicId] = true;

    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message: `Bạn đã bảo vệ ${target.displayName} trong đêm nay.` }
    };
  }

  if (actionType === 'inspect_role') {
    const targetId = targetList[0];
    const allowSelf = Boolean(params.allowSelf);
    const target = room.players.find((p) => p.alive && p.publicId === targetId);
    if (!target) return { ok: false, error: 'Người chơi không hợp lệ hoặc đã chết.' };
    if (!allowSelf && target.publicId === actor.publicId) {
      return { ok: false, error: 'Bạn không thể tự soi bản thân.' };
    }

    game.nightActions.stepSubmitted[actor.publicId] = true;
    const revealMode = params.revealMode || 'team';
    const targetRole = rolesMap.get(target.roleId);
    const isWolf = target.currentTeam === 'werewolf';

    let message = '';
    let revealed = null;
    if (revealMode === 'exact_role' && targetRole) {
      message = `Kết quả soi ${target.displayName}: ${targetRole.emoji || ''} ${targetRole.name}.`;
      revealed = {
        targetPublicId: target.publicId,
        targetName: target.displayName,
        mode: 'exact_role',
        roleName: targetRole.name,
        emoji: targetRole.emoji,
        team: target.currentTeam
      };
    } else {
      message = isWolf
        ? `Kết quả soi ${target.displayName}: 🐺 Thuộc phe Ma sói!`
        : `Kết quả soi ${target.displayName}: 👤 Không phải Ma sói.`;
      revealed = {
        targetPublicId: target.publicId,
        targetName: target.displayName,
        mode: 'team',
        isWolf
      };
    }

    game.nightActions.inspectedLog.push({
      actorPublicId: actor.publicId,
      targetPublicId: target.publicId,
      resultText: message
    });

    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message, revealed }
    };
  }

  // Phù thủy: cứu / giết
  if (actionType === 'witch_potions') {
    const victimId = game.nightActions.pendingWolfVictimId || chooseWolfTarget(room, game);
    if (victimId && game.nightActions.pendingWolfVictimId === undefined) {
      game.nightActions.pendingWolfVictimId = victimId;
    }
    const allowBoth = Boolean(params.allowBothPotionsSameNight);
    const mode = action; // 'save' | 'kill' | 'both'

    if (mode === 'both' && !allowBoth) {
      return { ok: false, error: 'Không được dùng cả hai bình thuốc trong cùng một đêm.' };
    }

    if (mode === 'save' || mode === 'both') {
      if ((actor.statuses.witchSaveLeft ?? 0) <= 0) {
        return { ok: false, error: 'Bạn đã hết bình thuốc cứu.' };
      }
      if (!victimId) {
        return { ok: false, error: 'Đêm nay không có nạn nhân bị Ma sói cắn để cứu.' };
      }
    }

    let killTarget = null;
    if (mode === 'kill' || mode === 'both') {
      if ((actor.statuses.witchKillLeft ?? 0) <= 0) {
        return { ok: false, error: 'Bạn đã hết bình thuốc độc.' };
      }
      const killId = targetList[0];
      killTarget = room.players.find((p) => p.alive && p.publicId === killId);
      if (!killTarget) {
        return { ok: false, error: 'Vui lòng chọn 1 người còn sống để dùng thuốc độc.' };
      }
    }

    const msgParts = [];
    if (mode === 'save' || mode === 'both') {
      actor.statuses.witchSaveLeft -= 1;
      game.nightActions.witchSaved = true;
      const v = room.players.find((p) => p.publicId === victimId);
      const saveMsg = `🧪 Phù thủy (${actor.displayName}) đã cứu ${v ? v.displayName : 'nạn nhân'}.`;
      game.nightActions.witchLog = game.nightActions.witchLog || [];
      game.nightActions.witchLog.push(saveMsg);
      msgParts.push(`Bạn đã dùng thuốc cứu ${v ? v.displayName : 'nạn nhân'}.`);
    }

    if (mode === 'kill' || mode === 'both') {
      actor.statuses.witchKillLeft -= 1;
      game.nightActions.witchKillTargetIds = game.nightActions.witchKillTargetIds || [];
      if (!game.nightActions.witchKillTargetIds.includes(killTarget.publicId)) {
        game.nightActions.witchKillTargetIds.push(killTarget.publicId);
      }
      game.nightActions.witchKillTargetId = killTarget.publicId;
      const killMsg = `☠️ Phù thủy (${actor.displayName}) đã đầu độc ${killTarget.displayName}.`;
      game.nightActions.witchLog = game.nightActions.witchLog || [];
      game.nightActions.witchLog.push(killMsg);
      msgParts.push(`Bạn đã dùng thuốc độc giết ${killTarget.displayName}.`);
    }

    if (msgParts.length === 0) {
      return { ok: false, error: 'Hành động Phù thủy không hợp lệ.' };
    }

    game.nightActions.stepSubmitted[actor.publicId] = true;
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message: msgParts.join(' ') }
    };
  }

  // Cupid: ghép đôi 2 người
  if (actionType === 'matchmake') {
    const allowSelf = Boolean(params.allowSelf);
    const uniqueTargets = [...new Set(targetList)];
    if (uniqueTargets.length !== 2) {
      return { ok: false, error: 'Vui lòng chọn đúng 2 người khác nhau để ghép đôi.' };
    }
    const p1 = room.players.find((p) => p.alive && p.publicId === uniqueTargets[0]);
    const p2 = room.players.find((p) => p.alive && p.publicId === uniqueTargets[1]);
    if (!p1 || !p2) return { ok: false, error: 'Người chơi được chọn không hợp lệ.' };
    if (!allowSelf && (p1.publicId === actor.publicId || p2.publicId === actor.publicId)) {
      return { ok: false, error: 'Không được chọn chính mình.' };
    }

    game.nightActions.stepSubmitted[actor.publicId] = true;
    const feedbackMsg = applyCupidPair({ room, game, actor, p1, p2, io });
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message: feedbackMsg }
    };
  }

  // Chọn 1 hoặc 2 người (bao gồm Hầu gái chọn Chủ nhân)
  if (actionType === 'select_one' || actionType === 'select_two') {
    const expectedCount = actionType === 'select_two' ? 2 : Number(params.targetCount) || 1;
    const allowSelf = Boolean(params.allowSelf);
    const uniqueTargets = [...new Set(targetList)];
    if (uniqueTargets.length !== expectedCount) {
      return { ok: false, error: `Vui lòng chọn đúng ${expectedCount} người chơi.` };
    }
    const chosen = [];
    for (const tid of uniqueTargets) {
      const target = room.players.find((p) => p.alive && p.publicId === tid);
      if (!target) return { ok: false, error: 'Có người chơi không hợp lệ hoặc đã chết.' };
      if (!allowSelf && target.publicId === actor.publicId) {
        return { ok: false, error: 'Không được chọn chính bản thân.' };
      }
      chosen.push(target);
    }

    game.nightActions.stepSubmitted[actor.publicId] = true;

    if (params.specialHandler === 'maid') {
      const feedbackMsg = applyMaidMaster({ game, actor, master: chosen[0] });
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return {
        ok: true,
        allActorsDone: allDone,
        feedback: { message: feedbackMsg }
      };
    }

    game.nightActions.customSelections.push({
      roleId: stepRole.id,
      actorPublicId: actor.publicId,
      targetPublicIds: chosen.map((c) => c.publicId)
    });

    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: {
        message: `Bạn đã chọn: ${chosen.map((c) => c.displayName).join(', ')}.`
      }
    };
  }

  game.nightActions.stepSubmitted[actor.publicId] = true;
  const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
  return { ok: true, allActorsDone: allDone, feedback: null };
}

function resolveNightOutcomes(room, game, rolesMap, io) {
  // Cập nhật lịch sử bảo vệ cho từng người giữ vai có actionType = 'protect'
  for (const p of room.players) {
    const pRole = rolesMap.get(p.roleId);
    if (p.alive && pRole?.actionType === 'protect') {
      if (game.nightActions.protectActorId === p.publicId && game.nightActions.protectedTargetId) {
        p.statuses.lastProtectedTargetId = game.nightActions.protectedTargetId;
      } else if (!game.nightActions.protectActorId) {
        p.statuses.lastProtectedTargetId = null;
      }
    }
  }

  const wolfTargetId = game.nightActions.pendingWolfVictimId || chooseWolfTarget(room, game);
  game.nightActions.wolfTargetId = wolfTargetId;

  const events = [];
  const pendingDeaths = [];
  const cycleLabel = `Đêm ${game.dayNumber}`;

  if (game.nightActions.protectedTargetId) {
    const protTarget = room.players.find((p) => p.publicId === game.nightActions.protectedTargetId);
    if (protTarget) events.push(`Bảo vệ đã che chở cho ${protTarget.displayName}.`);
  }

  let wolfVictimKilledId = null;
  if (wolfTargetId) {
    const victim = room.players.find((p) => p.alive && p.publicId === wolfTargetId);
    if (victim) {
      if (wolfTargetId === game.nightActions.protectedTargetId) {
        events.push(`Ma sói định cắn ${victim.displayName} nhưng đã được Bảo vệ cứu thoát.`);
      } else if (game.nightActions.witchSaved) {
        events.push(`Ma sói cắn ${victim.displayName} nhưng được Phù thủy cứu.`);
      } else {
        const transformed = tryHalfWolfTransform({ room, game, victim, rolesMap, io, events });
        if (!transformed) {
          wolfVictimKilledId = victim.publicId;
          pendingDeaths.push({
            player: victim,
            cycle: cycleLabel,
            reason: 'werewolf_bite',
            label: 'Bị Ma sói cắn'
          });
          events.push(`${victim.displayName} đã bị Ma sói cắn trong đêm.`);
        }
      }
    }
  } else {
    events.push('Ma sói không cắn ai trong đêm nay.');
  }

  // Nạn nhân thuốc độc của Phù thủy (hỗ trợ nhiều Phù thủy đầu độc nhiều mục tiêu khác nhau)
  const poisonIds = Array.isArray(game.nightActions.witchKillTargetIds)
    ? game.nightActions.witchKillTargetIds
    : game.nightActions.witchKillTargetId
      ? [game.nightActions.witchKillTargetId]
      : [];
  for (const poisonId of [...new Set(poisonIds)]) {
    const poisonVictim = room.players.find((p) => p.alive && p.publicId === poisonId);
    if (poisonVictim && poisonVictim.publicId !== wolfVictimKilledId) {
      pendingDeaths.push({
        player: poisonVictim,
        cycle: cycleLabel,
        reason: 'witch_poison',
        label: 'Bị Phù thủy đầu độc'
      });
      events.push(`${poisonVictim.displayName} bị đầu độc bởi thuốc của Phù thủy.`);
    }
  }

  const timelineEntry = {
    cycle: cycleLabel,
    type: 'night_summary',
    events,
    deaths: []
  };
  game.timeline.push(timelineEntry);

  return { pendingDeaths, events, timelineEntry };
}

module.exports = {
  buildNightQueue,
  getStepActors,
  buildPublicWolfVotes,
  chooseWolfTarget,
  buildNightPromptForActor,
  submitNightAction,
  resolveNightOutcomes
};
