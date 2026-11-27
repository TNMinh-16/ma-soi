const crypto = require('crypto');
const {
  hasSpecial,
  isWolfPackParticipant,
  isWolfForInspect,
  getWolfVoteWeight,
  transformPlayerToWerewolf,
  applyCupidPair,
  applyMaidMaster,
  applyWildChildModel,
  generateLittleGirlHint,
  buildTwoSistersMessage,
  tryHalfWolfTransform,
  inspectDetectivePair,
  inspectFoxArea,
  triggerRustyKnightOnWolfBite
} = require('./specialRoles');

/**
 * Bộ xử lý hành động ban đêm theo dữ liệu lá bài (data-driven).
 * Hỗ trợ toàn bộ vai chuẩn & mở rộng: protect, wolf_vote (gồm Sói Con, Sói Đầu Đàn,
 * Sói Ẩn Mình, Bạch Lang Vương), cursed_wolf, inspect_role (team & exact_role),
 * detective, fox, jailer, silencer, serial_killer, witch_potions, pied_piper,
 * troublemaker, matchmake (Cupid), maid, wild_child, little_girl, two_sisters.
 */

function buildNightQueue(room, rolesMap, dayNumber, game = null) {
  const roleIdsInGame = new Set();

  for (const [roleId, qty] of Object.entries(room.deckConfig || {})) {
    if (Number(qty) > 0) roleIdsInGame.add(roleId);
  }
  for (const p of room.players) {
    if (p.roleId) roleIdsInGame.add(p.roleId);
    if (p.statuses?.turnedWolf) roleIdsInGame.add('werewolf');
  }

  const queue = [];
  let addedWolfPackStep = false;

  for (const roleId of roleIdsInGame) {
    const role = rolesMap.get(roleId);
    if (!role) continue;
    if (role.activeNights === 'none') continue;
    if (role.activeNights === 'first_only' && dayNumber !== 1) continue;

    // Nếu Già làng đã chết bởi Dân làng -> toàn bộ phe Dân mất kỹ năng ban đêm
    if (game?.villagerPowersLost && role.team === 'villager') {
      continue;
    }

    const special = role.actionParams?.specialHandler;
    const isSpecialNightAction =
      special === 'little_girl' ||
      special === 'two_sisters' ||
      special === 'cursed_wolf' ||
      special === 'troublemaker';

    if (role.actionType === 'none' && !isSpecialNightAction) continue;

    // Gộp mọi vai wolf_vote (Ma sói, Sói Con, Sói Đầu Đàn, Sói Ẩn Mình) thành 1 lượt bầy Sói duy nhất
    if (role.actionType === 'wolf_vote') {
      if (addedWolfPackStep) continue;
      addedWolfPackStep = true;
      const wolfBase = rolesMap.get('werewolf') || role;
      queue.push({
        order: Number(wolfBase.nightOrder) || 30,
        roleId: wolfBase.id,
        label: wolfBase.name || 'Ma sói',
        emoji: wolfBase.emoji || '🐺',
        status: 'pending'
      });
      continue;
    }

    // Kiểm tra điều kiện gọi riêng cho từng vai đặc biệt
    if (special === 'white_wolf') {
      if (dayNumber % 2 !== 0) continue; // Chỉ thức dậy riêng vào đêm chẵn (2, 4, 6...)
      const otherWolvesAlive = room.players.some(
        (p) => p.alive && isWolfPackParticipant(p, rolesMap) && !hasSpecial(p, rolesMap, 'white_wolf')
      );
      if (!otherWolvesAlive) continue;
    }

    if (special === 'cursed_wolf') {
      const hasCurseLeft = room.players.some(
        (p) => p.alive && hasSpecial(p, rolesMap, 'cursed_wolf') && (p.statuses?.curseLeft ?? 1) > 0
      );
      if (!hasCurseLeft) continue;
    }

    if (special === 'troublemaker') {
      const hasTroubleLeft = room.players.some(
        (p) => p.alive && hasSpecial(p, rolesMap, 'troublemaker') && (p.statuses?.troublemakerLeft ?? 1) > 0
      );
      if (!hasTroubleLeft) continue;
    }

    if (special === 'fox') {
      const hasFoxPower = room.players.some(
        (p) => p.alive && hasSpecial(p, rolesMap, 'fox') && !p.statuses?.foxLostPower
      );
      if (!hasFoxPower) continue;
    }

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

function getStepActors(room, stepRole, rolesMap = null) {
  if (!stepRole) return [];
  if (stepRole.actionType === 'wolf_vote') {
    return room.players.filter((p) => p.alive && isWolfPackParticipant(p, rolesMap));
  }
  const special = stepRole.actionParams?.specialHandler;
  if (special === 'fox') {
    return room.players.filter((p) => p.alive && p.roleId === stepRole.id && !p.statuses?.foxLostPower);
  }
  if (special === 'cursed_wolf') {
    return room.players.filter((p) => p.alive && p.roleId === stepRole.id && (p.statuses?.curseLeft ?? 1) > 0);
  }
  if (special === 'troublemaker') {
    return room.players.filter((p) => p.alive && p.roleId === stepRole.id && (p.statuses?.troublemakerLeft ?? 1) > 0);
  }
  return room.players.filter((p) => p.alive && p.roleId === stepRole.id);
}

function buildPublicWolfVotes(room, game, rolesMap = null) {
  const votes = {};
  const aliveWolfIds = new Set(
    room.players
      .filter((p) => p.alive && isWolfPackParticipant(p, rolesMap))
      .map((p) => p.publicId)
  );
  for (const [pubId, target] of Object.entries(game.nightActions.wolfVotes || {})) {
    if (aliveWolfIds.has(pubId)) {
      votes[pubId] = target;
    }
  }
  return votes;
}

function getMaxWolfTargetsForNight(room, game, rolesMap = null) {
  const desired = game?.wolfEnrageNight === game?.dayNumber ? 2 : 1;
  const nonWolfAlive = room.players.filter((p) => p.alive && !isWolfPackParticipant(p, rolesMap)).length;
  return Math.max(1, Math.min(desired, nonWolfAlive || 1));
}

function chooseWolfTargets(room, game, rolesMap = null) {
  const maxTargets = getMaxWolfTargetsForNight(room, game, rolesMap);
  const byPub = new Map(room.players.map((p) => [p.publicId, p]));
  const jailedId = game.nightActions?.jailedTargetId || null;

  const scores = new Map();
  let skipScore = 0;

  for (const [wolfPubId, rawChoice] of Object.entries(buildPublicWolfVotes(room, game, rolesMap))) {
    if (wolfPubId === jailedId) continue; // Sói bị Giám ngục nhốt không được bỏ phiếu cắn
    const wolf = byPub.get(wolfPubId);
    const weight = getWolfVoteWeight(wolf, rolesMap);

    if (rawChoice === 'skip') {
      skipScore += weight;
      continue;
    }
    const list = Array.isArray(rawChoice) ? rawChoice : [rawChoice];
    for (const id of [...new Set(list)]) {
      if (!id || id === 'skip') {
        skipScore += weight;
      } else {
        scores.set(id, (scores.get(id) || 0) + weight);
      }
    }
  }

  if (scores.size === 0) return [];

  // Sắp xếp theo điểm giảm dần (ngẫu nhiên thứ tự khi đồng điểm)
  const entries = [...scores.entries()];
  // Xáo trộn trước khi sort để hòa phiếu được chia ngẫu nhiên công bằng
  for (let i = entries.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  entries.sort((a, b) => b[1] - a[1]);

  if (maxTargets === 1 && skipScore > entries[0][1]) {
    return [];
  }

  return entries.slice(0, maxTargets).map(([id]) => id);
}

function chooseWolfTarget(room, game, rolesMap = null) {
  const list = chooseWolfTargets(room, game, rolesMap);
  return list[0] || null;
}

function getPendingWolfVictims(room, game, rolesMap = null) {
  if (Array.isArray(game.nightActions.pendingWolfVictimIds) && game.nightActions.pendingWolfVictimIds.length > 0) {
    return game.nightActions.pendingWolfVictimIds;
  }
  if (game.nightActions.pendingWolfVictimId) {
    return [game.nightActions.pendingWolfVictimId];
  }
  return chooseWolfTargets(room, game, rolesMap);
}

function buildNightPromptForActor(room, stepRole, actor, actors, game, rolesMap = null) {
  const params = stepRole.actionParams || {};
  const allowSelf = Boolean(params.allowSelf);
  const allowSameConsecutive = params.allowSameConsecutive !== false;
  const actionType = stepRole.actionType;
  const special = params.specialHandler;

  // Nếu người chơi đang bị Giám ngục nhốt đêm nay -> khóa kỹ năng (với bước chạy sau Giám ngục)
  if (
    special !== 'jailer' &&
    game.nightActions?.jailedTargetId &&
    game.nightActions.jailedTargetId === actor.publicId
  ) {
    return {
      prompt: '⛓️ Đêm nay bạn đã bị Giám ngục nhốt! Bạn được bảo vệ nhưng không thể dùng kỹ năng đêm nay.',
      actionType: 'little_girl_hint',
      targetCount: 0,
      allowSkip: true,
      options: [],
      extra: {
        jailed: true,
        hintMessage: '⛓️ Bạn đã bị Giám ngục nhốt nên mất lượt hành động đêm nay.'
      }
    };
  }

  let candidates = room.players.filter((p) => p.alive);

  // Cô bé hoặc Hai chị em: nhận thông tin tự động
  if (special === 'little_girl' || special === 'two_sisters') {
    let hintMessage = '';
    if (special === 'little_girl') {
      if (!game.nightActions.littleGirlHints?.[actor.publicId]) {
        game.nightActions.littleGirlHints = game.nightActions.littleGirlHints || {};
        game.nightActions.littleGirlHints[actor.publicId] = generateLittleGirlHint(room, game, actor, rolesMap);
      }
      hintMessage = game.nightActions.littleGirlHints[actor.publicId];
    } else {
      hintMessage = buildTwoSistersMessage(room, rolesMap, actor);
    }
    return {
      prompt: hintMessage,
      actionType: 'little_girl_hint',
      targetCount: 0,
      allowSkip: true,
      options: [],
      extra: { hintMessage }
    };
  }

  // Sói Nguyền: chọn nguyền người vừa bị bầy Sói cắn (1 lần cả ván)
  if (special === 'cursed_wolf') {
    const victims = getPendingWolfVictims(room, game, rolesMap);
    const victimId = victims[0] || null;
    if (victimId && game.nightActions.pendingWolfVictimIds === undefined) {
      game.nightActions.pendingWolfVictimIds = victims;
      game.nightActions.pendingWolfVictimId = victimId;
    }
    const victim = victimId ? room.players.find((p) => p.alive && p.publicId === victimId) : null;
    if (!victim) {
      return {
        prompt: '😈 Đêm nay bầy Ma sói không cắn ai nên không thể dùng lời nguyền.',
        actionType: 'little_girl_hint',
        targetCount: 0,
        allowSkip: true,
        options: [],
        extra: { hintMessage: '😈 Đêm nay không có nạn nhân Sói để nguyền.' }
      };
    }
    return {
      prompt: `😈 Đêm nay Sói cắn ${victim.displayName}. Bạn có muốn dùng quyền Nguyền (1 lần) để biến họ thành Ma sói thay vì giết?`,
      actionType: 'confirm_ability',
      targetCount: 0,
      allowSkip: true,
      options: [],
      extra: {
        abilityAction: 'curse',
        confirmLabel: `😈 Nguyền ${victim.displayName} hóa Sói (1 lần)`
      }
    };
  }

  // Kẻ gây rối: kích hoạt treo cổ 2 người ngày hôm sau (1 lần cả ván)
  if (special === 'troublemaker') {
    return {
      prompt: '🌪️ Bạn có 1 lần duy nhất kích hoạt gây rối để ngày mai cả làng phải treo cổ 2 người.',
      actionType: 'confirm_ability',
      targetCount: 0,
      allowSkip: true,
      options: [],
      extra: {
        abilityAction: 'troublemaker',
        confirmLabel: '🌪️ Kích hoạt gây rối ngày mai (1 lần)'
      }
    };
  }

  if (actionType === 'wolf_vote') {
    const maxTargets = getMaxWolfTargetsForNight(room, game, rolesMap);
    candidates = candidates.filter((p) => !isWolfPackParticipant(p, rolesMap));
    return {
      prompt:
        maxTargets > 1
          ? `🐾 Bầy Ma sói đang nổi giận (Sói Con đã chết)! Hãy chọn ${maxTargets} nạn nhân để cắn đêm nay.`
          : 'Chọn 1 nạn nhân để Ma sói cắn đêm nay (có thể chọn bỏ qua).',
      actionType,
      targetCount: maxTargets,
      allowSkip: true,
      options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
      extra: {
        wolfTeammates: actors.map((w) => ({ publicId: w.publicId, displayName: w.displayName })),
        wolfVotes: buildPublicWolfVotes(room, game, rolesMap),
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
    const victims = getPendingWolfVictims(room, game, rolesMap);
    const victimId = victims[0] || null;
    if (victimId && game.nightActions.pendingWolfVictimId === undefined) {
      game.nightActions.pendingWolfVictimIds = victims;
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
    let targetCount = actionType === 'select_two' ? 2 : Number(params.targetCount) || 1;

    if (special === 'jailer') {
      candidates = candidates.filter(
        (p) => (allowSelf || p.publicId !== actor.publicId) && (allowSameConsecutive || p.publicId !== actor.statuses.lastJailedTargetId)
      );
      return {
        prompt: '⛓️ Chọn 1 người để nhốt vào ngục đêm nay (bảo vệ khỏi bị giết và khóa kỹ năng đêm).',
        actionType,
        targetCount: 1,
        allowSkip: true,
        options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
        extra: {}
      };
    }

    if (special === 'silencer') {
      candidates = candidates.filter(
        (p) => (allowSelf || p.publicId !== actor.publicId) && (allowSameConsecutive || p.publicId !== actor.statuses.lastSilencedTargetId)
      );
      return {
        prompt: '🤐 Chọn 1 người để bịt miệng vào ngày hôm sau (không thể chat).',
        actionType,
        targetCount: 1,
        allowSkip: true,
        options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
        extra: {}
      };
    }

    if (special === 'white_wolf') {
      candidates = candidates.filter((p) => p.publicId !== actor.publicId && isWolfPackParticipant(p, rolesMap));
      return {
        prompt: '🤍 Đêm chẵn của Bạch Lang Vương: Chọn 1 con Ma sói khác để giết (hoặc bỏ qua).',
        actionType,
        targetCount: 1,
        allowSkip: true,
        options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
        extra: {}
      };
    }

    if (special === 'pied_piper') {
      candidates = candidates.filter((p) => p.publicId !== actor.publicId && !p.statuses?.charmed);
      targetCount = Math.max(0, Math.min(2, candidates.length));
      return {
        prompt:
          targetCount > 0
            ? `🎶 Chọn ${targetCount} người chưa bị thôi miên để thổi sáo thôi miên đêm nay.`
            : '🎶 Tất cả mọi người còn lại đều đã bị thôi miên!',
        actionType,
        targetCount,
        allowSkip: true,
        options: candidates.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
        extra: {}
      };
    }

    candidates = candidates.filter((p) => allowSelf || p.publicId !== actor.publicId);
    const customPrompts = {
      maid: 'Chọn 1 Chủ nhân. Khi Chủ nhân chết, bạn sẽ lập tức thừa kế vai và phe của họ.',
      wild_child: '🧒 Chọn 1 Hình mẫu. Nếu người này chết, bạn sẽ hóa thành Ma sói.',
      detective: '🕵️ Chọn 2 người chơi để kiểm tra xem họ cùng phe hay khác phe.',
      fox: '🦊 Chọn 1 người để đánh hơi nhóm 3 người liền kề xem có Ma sói hay không.',
      serial_killer: '🔪 Chọn 1 nạn nhân để ám sát đêm nay (xuyên qua Bảo vệ).'
    };
    const prompt = customPrompts[special] || `Chọn ${targetCount} người chơi cho kỹ năng ${stepRole.name}.`;
    const allowSkip = special === 'maid' || special === 'wild_child' ? false : true;
    return {
      prompt,
      actionType,
      targetCount,
      allowSkip,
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
  const special = params.specialHandler;
  const targetList = Array.isArray(targets) ? targets.filter(Boolean) : [];

  // Nếu bị Giám ngục nhốt ở bước trước -> chỉ cho phép xác nhận qua lượt
  if (
    special !== 'jailer' &&
    game.nightActions?.jailedTargetId &&
    game.nightActions.jailedTargetId === actor.publicId
  ) {
    if (actionType === 'wolf_vote') {
      game.nightActions.wolfVotes[actor.publicId] = 'skip';
      game.nightActions.wolfConfirmed[actor.publicId] = true;
      const allConfirmed = actors.every((w) => Boolean(game.nightActions.wolfConfirmed[w.publicId]));
      return { ok: true, wolfSync: true, allActorsDone: allConfirmed, feedback: null };
    }
    game.nightActions.stepSubmitted[actor.publicId] = true;
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return { ok: true, allActorsDone: allDone, feedback: null };
  }

  // Cô bé hoặc Hai chị em: đóng thông báo nhận thông tin
  if (special === 'little_girl' || special === 'two_sisters') {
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

  if (game.nightActions.stepSubmitted[actor.publicId] && actionType !== 'wolf_vote') {
    return { ok: false, error: 'Bạn đã hoàn tất hành động cho lượt này rồi.' };
  }

  // Sói Nguyền: kích hoạt nguyền hóa Sói
  if (special === 'cursed_wolf') {
    if ((actor.statuses?.curseLeft ?? 1) <= 0) {
      return { ok: false, error: 'Bạn đã dùng hết lượt nguyền trong ván này.' };
    }
    const victims = getPendingWolfVictims(room, game, rolesMap);
    const victimId = victims[0];
    if (!victimId) {
      return { ok: false, error: 'Đêm nay bầy Ma sói không cắn ai để nguyền.' };
    }
    actor.statuses.curseLeft = (actor.statuses.curseLeft ?? 1) - 1;
    game.nightActions.cursedVictimId = victimId;
    game.nightActions.stepSubmitted[actor.publicId] = true;
    const victim = room.players.find((p) => p.publicId === victimId);
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message: `😈 Bạn đã dùng lời nguyền lên ${victim ? victim.displayName : 'nạn nhân'}!` }
    };
  }

  // Kẻ gây rối: kích hoạt treo cổ 2 người vào ngày mai
  if (special === 'troublemaker') {
    if ((actor.statuses?.troublemakerLeft ?? 1) <= 0) {
      return { ok: false, error: 'Bạn đã dùng hết quyền gây rối.' };
    }
    actor.statuses.troublemakerLeft = (actor.statuses.troublemakerLeft ?? 1) - 1;
    game.troubleNextDay = true;
    game.nightActions.troublemakerLog = `🌪️ Kẻ gây rối (${actor.displayName}) đã kích hoạt gây rối cho ngày mai.`;
    game.nightActions.stepSubmitted[actor.publicId] = true;
    const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
    return {
      ok: true,
      allActorsDone: allDone,
      feedback: { message: '🌪️ Đã kích hoạt Kẻ gây rối! Ngày mai cả làng sẽ treo cổ 2 người.' }
    };
  }

  if (actionType === 'wolf_vote') {
    const maxTargets = getMaxWolfTargetsForNight(room, game, rolesMap);
    const uniqueTargets = [...new Set(targetList)];
    const validTargets = [];
    for (const tid of uniqueTargets.slice(0, maxTargets)) {
      const target = room.players.find(
        (p) => p.alive && p.publicId === tid && !isWolfPackParticipant(p, rolesMap)
      );
      if (!target) {
        return { ok: false, error: 'Mục tiêu không hợp lệ cho Ma sói.' };
      }
      validTargets.push(target.publicId);
    }
    if (validTargets.length === 0) {
      return { ok: false, error: 'Vui lòng chọn ít nhất 1 mục tiêu.' };
    }

    game.nightActions.wolfVotes[actor.publicId] = maxTargets === 1 ? validTargets[0] : validTargets;
    game.nightActions.wolfConfirmed[actor.publicId] = Boolean(confirm);

    const allConfirmed = actors.every((w) => Boolean(game.nightActions.wolfConfirmed[w.publicId]));
    return {
      ok: true,
      wolfSync: true,
      allActorsDone: allConfirmed,
      feedback: null
    };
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
    const isWolf = isWolfForInspect(target, rolesMap);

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
    const victims = getPendingWolfVictims(room, game, rolesMap);
    const victimId = victims[0] || null;
    if (victimId && game.nightActions.pendingWolfVictimId === undefined) {
      game.nightActions.pendingWolfVictimIds = victims;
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

  // Chọn 1 hoặc 2 người (Hầu gái, Đứa trẻ hoang dã, Giám ngục, Pháp sư câm, Bạch Lang Vương, Thám tử, Cáo, Sát thủ, Kẻ thổi sáo...)
  if (actionType === 'select_one' || actionType === 'select_two') {
    let expectedCount = actionType === 'select_two' ? 2 : Number(params.targetCount) || 1;
    if (special === 'pied_piper') {
      const uncharmedCount = room.players.filter(
        (p) => p.alive && p.publicId !== actor.publicId && !p.statuses?.charmed
      ).length;
      expectedCount = Math.max(0, Math.min(2, uncharmedCount));
    }

    const allowSelf = Boolean(params.allowSelf);
    const allowSameConsec = params.allowSameConsecutive !== false;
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

    if (special === 'jailer') {
      if (!allowSameConsec && chosen[0].publicId === actor.statuses.lastJailedTargetId) {
        return { ok: false, error: 'Không được nhốt cùng một người 2 đêm liên tiếp.' };
      }
      game.nightActions.jailedTargetId = chosen[0].publicId;
      game.nightActions.jailerActorId = actor.publicId;
      game.nightActions.stepSubmitted[actor.publicId] = true;
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return {
        ok: true,
        allActorsDone: allDone,
        feedback: { message: `⛓️ Bạn đã nhốt ${chosen[0].displayName} vào ngục đêm nay.` }
      };
    }

    if (special === 'silencer') {
      if (!allowSameConsec && chosen[0].publicId === actor.statuses.lastSilencedTargetId) {
        return { ok: false, error: 'Không được bịt miệng cùng một người 2 đêm liên tiếp.' };
      }
      game.nightActions.silencedTargetIds = game.nightActions.silencedTargetIds || [];
      game.nightActions.silencedTargetIds.push(chosen[0].publicId);
      game.nightActions.silencerActorId = actor.publicId;
      game.nightActions.stepSubmitted[actor.publicId] = true;
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return {
        ok: true,
        allActorsDone: allDone,
        feedback: { message: `🤐 Bạn đã chọn bịt miệng ${chosen[0].displayName} vào ngày hôm nay.` }
      };
    }

    if (special === 'white_wolf') {
      if (!isWolfPackParticipant(chosen[0], rolesMap)) {
        return { ok: false, error: 'Bạch Lang Vương chỉ được chọn giết một Ma sói khác.' };
      }
      game.nightActions.whiteWolfTargetIds = game.nightActions.whiteWolfTargetIds || [];
      game.nightActions.whiteWolfTargetIds.push(chosen[0].publicId);
      game.nightActions.stepSubmitted[actor.publicId] = true;
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return {
        ok: true,
        allActorsDone: allDone,
        feedback: { message: `🤍 Bạn đã chọn hạ sát Ma sói ${chosen[0].displayName} đêm nay.` }
      };
    }

    if (special === 'serial_killer') {
      game.nightActions.serialKillerTargetIds = game.nightActions.serialKillerTargetIds || [];
      game.nightActions.serialKillerTargetIds.push(chosen[0].publicId);
      game.nightActions.stepSubmitted[actor.publicId] = true;
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return {
        ok: true,
        allActorsDone: allDone,
        feedback: { message: `🔪 Bạn đã chọn ám sát ${chosen[0].displayName} đêm nay.` }
      };
    }

    if (special === 'pied_piper') {
      for (const t of chosen) {
        t.statuses.charmed = true;
        if (io) {
          io.to(`player:${t.sessionId}`).emit('game:night_feedback', {
            message: '🎶 Đêm qua bạn đã bị Kẻ thổi sáo thôi miên!'
          });
        }
      }
      game.nightActions.piedPiperLog = game.nightActions.piedPiperLog || [];
      game.nightActions.piedPiperLog.push(
        `🎶 Kẻ thổi sáo (${actor.displayName}) thôi miên: ${chosen.map((c) => c.displayName).join(', ')}.`
      );
      game.nightActions.stepSubmitted[actor.publicId] = true;
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return {
        ok: true,
        allActorsDone: allDone,
        feedback: { message: `🎶 Bạn đã thôi miên thành công: ${chosen.map((c) => c.displayName).join(', ')}.` }
      };
    }

    game.nightActions.stepSubmitted[actor.publicId] = true;

    if (special === 'maid') {
      const feedbackMsg = applyMaidMaster({ game, actor, master: chosen[0] });
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return { ok: true, allActorsDone: allDone, feedback: { message: feedbackMsg } };
    }

    if (special === 'wild_child') {
      const feedbackMsg = applyWildChildModel({ game, actor, model: chosen[0] });
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return { ok: true, allActorsDone: allDone, feedback: { message: feedbackMsg } };
    }

    if (special === 'detective') {
      const resDet = inspectDetectivePair(rolesMap, chosen[0], chosen[1]);
      game.nightActions.inspectedLog.push({
        actorPublicId: actor.publicId,
        targetPublicId: `${chosen[0].publicId},${chosen[1].publicId}`,
        resultText: resDet.message
      });
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return { ok: true, allActorsDone: allDone, feedback: { message: resDet.message } };
    }

    if (special === 'fox') {
      const resFox = inspectFoxArea(room, rolesMap, actor, chosen[0]);
      game.nightActions.inspectedLog.push({
        actorPublicId: actor.publicId,
        targetPublicId: chosen[0].publicId,
        resultText: resFox.message
      });
      const allDone = actors.every((a) => Boolean(game.nightActions.stepSubmitted[a.publicId]));
      return { ok: true, allActorsDone: allDone, feedback: { message: resFox.message } };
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
  // Cập nhật lịch sử không chọn liên tiếp cho Bảo vệ, Giám ngục, Pháp sư câm
  for (const p of room.players) {
    if (!p.alive) continue;
    const pRole = rolesMap.get(p.roleId);
    if (pRole?.actionType === 'protect') {
      if (game.nightActions.protectActorId === p.publicId && game.nightActions.protectedTargetId) {
        p.statuses.lastProtectedTargetId = game.nightActions.protectedTargetId;
      } else if (!game.nightActions.protectActorId) {
        p.statuses.lastProtectedTargetId = null;
      }
    }
    if (hasSpecial(p, rolesMap, 'jailer')) {
      if (game.nightActions.jailerActorId === p.publicId && game.nightActions.jailedTargetId) {
        p.statuses.lastJailedTargetId = game.nightActions.jailedTargetId;
      } else if (!game.nightActions.jailerActorId) {
        p.statuses.lastJailedTargetId = null;
      }
    }
    if (hasSpecial(p, rolesMap, 'silencer')) {
      const sIds = game.nightActions.silencedTargetIds || [];
      if (game.nightActions.silencerActorId === p.publicId && sIds.length > 0) {
        p.statuses.lastSilencedTargetId = sIds[sIds.length - 1];
      } else if (!game.nightActions.silencerActorId) {
        p.statuses.lastSilencedTargetId = null;
      }
    }
  }

  const events = [];
  const pendingDeaths = [];
  const killedIds = new Set();
  const cycleLabel = `Đêm ${game.dayNumber}`;
  const jailedId = game.nightActions.jailedTargetId || null;

  const queueDeath = (player, reason, label, eventMsg) => {
    if (!player || !player.alive || killedIds.has(player.publicId)) return false;
    killedIds.add(player.publicId);
    pendingDeaths.push({ player, cycle: cycleLabel, reason, label });
    if (eventMsg) events.push(eventMsg);
    return true;
  };

  if (game.nightActions.protectedTargetId) {
    const protTarget = room.players.find((p) => p.publicId === game.nightActions.protectedTargetId);
    if (protTarget) events.push(`Bảo vệ đã che chở cho ${protTarget.displayName}.`);
  }

  if (jailedId) {
    const jailedTarget = room.players.find((p) => p.publicId === jailedId);
    if (jailedTarget) events.push(`⛓️ Giám ngục đã nhốt ${jailedTarget.displayName} trong đêm.`);
  }

  // Áp dụng bịt miệng cho ngày sắp tới
  for (const sId of [...new Set(game.nightActions.silencedTargetIds || [])]) {
    const sPlayer = room.players.find((p) => p.alive && p.publicId === sId);
    if (sPlayer) {
      sPlayer.statuses.silencedDay = game.dayNumber;
      events.push(`🤐 ${sPlayer.displayName} đã bị Pháp sư câm khóa miệng trong ngày hôm nay.`);
    }
  }

  // Nạn nhân của bầy Ma sói (1 người hoặc 2 người khi Sói Con chết đêm trước)
  const wolfTargets = getPendingWolfVictims(room, game, rolesMap);
  game.nightActions.wolfTargetId = wolfTargets[0] || null;
  game.nightActions.wolfTargetIds = wolfTargets;

  if (wolfTargets.length > 0) {
    wolfTargets.forEach((wolfTargetId, idx) => {
      const victim = room.players.find((p) => p.alive && p.publicId === wolfTargetId);
      if (!victim) return;

      if (wolfTargetId === game.nightActions.protectedTargetId) {
        events.push(`Ma sói định cắn ${victim.displayName} nhưng đã được Bảo vệ cứu thoát.`);
        return;
      }
      if (wolfTargetId === jailedId) {
        events.push(`Ma sói định cắn ${victim.displayName} nhưng người này đang bị nhốt trong ngục an toàn.`);
        return;
      }
      if (idx === 0 && game.nightActions.witchSaved) {
        events.push(`Ma sói cắn ${victim.displayName} nhưng được Phù thủy cứu.`);
        return;
      }
      if (idx === 0 && game.nightActions.cursedVictimId === wolfTargetId) {
        transformPlayerToWerewolf({
          room,
          game,
          player: victim,
          rolesMap,
          io,
          events,
          publicEvent: `😈 ${victim.displayName} đã bị Sói Nguyền nguyền rủa và gia nhập bầy Ma sói!`,
          playerNotice: '😈 Đêm qua bạn bị Sói Nguyền nguyền rủa! Bạn không chết mà đã hóa thành Ma sói từ đêm sau.',
          wolfNotice: `😈 ${victim.displayName} đã bị Sói Nguyền biến thành Ma sói và gia nhập bầy!`,
          logKey: 'cursedWolfLog',
          logText: `${victim.displayName} bị Sói Nguyền nguyền hóa sói.`
        });
        return;
      }
      if (hasSpecial(victim, rolesMap, 'serial_killer')) {
        events.push(`🔪 Ma sói định cắn ${victim.displayName} (Sát thủ) nhưng không thể hạ sát được!`);
        return;
      }
      if (hasSpecial(victim, rolesMap, 'elder') && (victim.statuses.elderLives ?? 2) > 1) {
        victim.statuses.elderLives -= 1;
        events.push(`👴 Già làng (${victim.displayName}) đã dùng mạng dự phòng chống lại cú cắn của Ma sói!`);
        return;
      }

      const transformed = tryHalfWolfTransform({ room, game, victim, rolesMap, io, events });
      if (!transformed) {
        if (queueDeath(victim, 'werewolf_bite', 'Bị Ma sói cắn', `${victim.displayName} đã bị Ma sói cắn trong đêm.`)) {
          triggerRustyKnightOnWolfBite({ room, game, victim, rolesMap, events });
        }
      }
    });
  } else {
    events.push('Ma sói không cắn ai trong đêm nay.');
  }

  // Nạn nhân Bạch Lang Vương (đêm chẵn)
  for (const wwTargetId of [...new Set(game.nightActions.whiteWolfTargetIds || [])]) {
    const target = room.players.find((p) => p.alive && p.publicId === wwTargetId);
    if (!target) continue;
    if (wwTargetId === jailedId) {
      events.push(`🤍 Bạch Lang Vương định hạ sát ${target.displayName} nhưng người này đang ở trong ngục.`);
      continue;
    }
    queueDeath(target, 'white_wolf_kill', 'Bị Bạch Lang Vương hạ sát', `🤍 ${target.displayName} đã bị Bạch Lang Vương hạ sát trong đêm.`);
  }

  // Nạn nhân Sát thủ (xuyên Bảo vệ, bị chặn bởi Giám ngục)
  for (const skTargetId of [...new Set(game.nightActions.serialKillerTargetIds || [])]) {
    const target = room.players.find((p) => p.alive && p.publicId === skTargetId);
    if (!target) continue;
    if (skTargetId === jailedId) {
      events.push(`🔪 Sát thủ định ám sát ${target.displayName} nhưng người này đang ở trong ngục.`);
      continue;
    }
    queueDeath(target, 'serial_killer', 'Bị Sát thủ ám sát', `🔪 ${target.displayName} đã bị Sát thủ ám sát trong đêm.`);
  }

  // Nạn nhân thuốc độc của Phù thủy
  const poisonIds = Array.isArray(game.nightActions.witchKillTargetIds)
    ? game.nightActions.witchKillTargetIds
    : game.nightActions.witchKillTargetId
      ? [game.nightActions.witchKillTargetId]
      : [];
  for (const poisonId of [...new Set(poisonIds)]) {
    const poisonVictim = room.players.find((p) => p.alive && p.publicId === poisonId);
    if (poisonVictim) {
      queueDeath(
        poisonVictim,
        'witch_poison',
        'Bị Phù thủy đầu độc',
        `${poisonVictim.displayName} bị đầu độc bởi thuốc của Phù thủy.`
      );
    }
  }

  // Ma sói bị nhiễm uốn ván từ Hiệp sĩ gỉ sét đêm trước
  for (const p of room.players) {
    if (p.alive && p.statuses?.rustyDieDay === game.dayNumber) {
      queueDeath(
        p,
        'rusty_knight_tetanus',
        'Nhiễm gỉ sét từ Hiệp sĩ',
        `⚔️ ${p.displayName} đã chết do nhiễm gỉ sét từ Hiệp sĩ!`
      );
    }
  }

  // Nếu Kẻ gây rối kích hoạt đêm nay -> kích hoạt treo cổ 2 người cho ngày hôm nay
  if (game.troubleNextDay) {
    game.troubleToday = true;
    game.troubleNextDay = false;
    events.push('🌪️ Kẻ gây rối đã ra tay! Hôm nay cả làng sẽ treo cổ 2 người có số phiếu cao nhất!');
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
  chooseWolfTargets,
  buildNightPromptForActor,
  submitNightAction,
  resolveNightOutcomes
};
