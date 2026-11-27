const crypto = require('crypto');

/**
 * Bộ xử lý hành động ban đêm theo dữ liệu lá bài (data-driven).
 * Mốc 2 hỗ trợ hoàn chỉnh: protect, wolf_vote, inspect_role, select_one, select_two.
 * Các vai đặc biệt phức tạp (Phù thủy, Thợ săn, Cupid, Bán sói, Hầu gái, Cô bé) sẽ mở rộng ở Mốc 3.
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

    // Bỏ qua các vai hoàn toàn thụ động trừ trường hợp đặc biệt có hook ban đêm (Cô bé)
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

function buildNightPromptForActor(room, stepRole, actor, actors, game) {
  const params = stepRole.actionParams || {};
  const allowSelf = Boolean(params.allowSelf);
  const allowSameConsecutive = params.allowSameConsecutive !== false;
  const actionType = stepRole.actionType;

  let candidates = room.players.filter((p) => p.alive);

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

  if (actionType === 'select_one' || actionType === 'select_two') {
    const targetCount = actionType === 'select_two' ? 2 : Number(params.targetCount) || 1;
    candidates = candidates.filter((p) => allowSelf || p.publicId !== actor.publicId);
    return {
      prompt: `Chọn ${targetCount} người chơi cho kỹ năng ${stepRole.name}.`,
      actionType,
      targetCount,
      allowSkip: true,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {}
    };
  }

  // Các vai Mốc 3 chưa kích hoạt hành động phức tạp -> chờ giả mượt mà
  return {
    prompt: `${stepRole.name}: đang trong lượt đêm (kỹ năng đặc biệt sẽ hoàn thiện ở Mốc 3).`,
    actionType: 'none',
    targetCount: 0,
    allowSkip: true,
    options: [],
    extra: {}
  };
}

function submitNightAction({ room, game, stepRole, actor, actors, action, targets, confirm, rolesMap }) {
  const actionType = stepRole.actionType;
  const params = stepRole.actionParams || {};
  const targetList = Array.isArray(targets) ? targets.filter(Boolean) : [];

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

    // Tự chốt nhanh nếu chỉ có 1 sói còn sống và bấm xác nhận, hoặc tất cả sói đã bấm chốt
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

function resolveNightOutcomes(room, game) {
  // Cập nhật lịch sử bảo vệ cho từng Bảo vệ còn sống
  for (const p of room.players) {
    if (p.alive && p.roleId === 'guard') {
      if (game.nightActions.protectActorId === p.publicId && game.nightActions.protectedTargetId) {
        p.statuses.lastProtectedTargetId = game.nightActions.protectedTargetId;
      } else if (!game.nightActions.protectActorId) {
        p.statuses.lastProtectedTargetId = null;
      }
    }
  }

  const wolfTargetId = chooseWolfTarget(room, game);
  game.nightActions.wolfTargetId = wolfTargetId;

  const events = [];
  const deaths = [];

  if (game.nightActions.protectedTargetId) {
    const protTarget = room.players.find((p) => p.publicId === game.nightActions.protectedTargetId);
    if (protTarget) events.push(`Bảo vệ đã che chở cho ${protTarget.displayName}.`);
  }

  if (wolfTargetId) {
    const victim = room.players.find((p) => p.alive && p.publicId === wolfTargetId);
    if (victim) {
      if (wolfTargetId === game.nightActions.protectedTargetId) {
        events.push(`Ma sói định cắn ${victim.displayName} nhưng đã được Bảo vệ cứu thoát.`);
      } else if (game.nightActions.witchSaved) {
        events.push(`Ma sói cắn ${victim.displayName} nhưng được Phù thủy cứu.`);
      } else {
        victim.alive = false;
        victim.deathInfo = {
          cycle: `Đêm ${game.dayNumber}`,
          reason: 'werewolf_bite'
        };
        deaths.push({
          publicId: victim.publicId,
          displayName: victim.displayName,
          reason: 'Bị Ma sói cắn'
        });
        events.push(`${victim.displayName} đã bị Ma sói cắn trong đêm.`);
      }
    }
  } else {
    events.push('Ma sói không cắn ai trong đêm nay.');
  }

  game.timeline.push({
    cycle: `Đêm ${game.dayNumber}`,
    type: 'night_summary',
    events,
    deaths
  });

  const announcement =
    deaths.length > 0
      ? `Sáng ngày ${game.dayNumber}: Đêm qua ${deaths.map((d) => d.displayName).join(', ')} đã bị loại khỏi làng!`
      : `Sáng ngày ${game.dayNumber}: Đêm qua là một đêm bình yên, không có ai chết.`;

  return { deaths, events, announcement };
}

module.exports = {
  buildNightQueue,
  getStepActors,
  buildPublicWolfVotes,
  buildNightPromptForActor,
  submitNightAction,
  resolveNightOutcomes
};
