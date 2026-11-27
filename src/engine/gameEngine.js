const crypto = require('crypto');
const { shuffleSecure } = require('./dealMode');
const {
  buildNightQueue,
  getStepActors,
  buildPublicWolfVotes,
  buildNightPromptForActor,
  submitNightAction,
  resolveNightOutcomes
} = require('./nightResolver');
const {
  hasSpecial,
  isWolfPackParticipant,
  applyMaidInheritanceOnDeath,
  triggerWildChildOnDeath,
  triggerBearTamerMorning,
  checkWinConditionWithSpecials
} = require('./specialRoles');
const { cleanDisplayName } = require('../utils/text');

/**
 * Engine điều phối Chế độ 2: ONLINE HOÀN TOÀN.
 * Hỗ trợ dữ liệu lá bài tùy chỉnh, dây chuyền cái chết (Thợ săn, Cupid, Hầu gái) và Phe thứ ba.
 */
class GameEngine {
  constructor({ io, roomManager, loadRoles, appendGameHistory, broadcastRoomState, onAdminTts, onStatsUpdated }) {
    this.io = io;
    this.roomManager = roomManager;
    this.loadRoles = loadRoles;
    this.appendGameHistory = appendGameHistory;
    this.broadcastRoomState = broadcastRoomState;
    this.onAdminTts = onAdminTts;
    this.onStatsUpdated = onStatsUpdated;
    this.roomTimers = new Map();
  }

  scheduleTimer(roomCode, fn, delayMs) {
    let set = this.roomTimers.get(roomCode);
    if (!set) {
      set = new Set();
      this.roomTimers.set(roomCode, set);
    }
    const timer = setTimeout(() => {
      set.delete(timer);
      fn();
    }, Math.max(0, delayMs));
    set.add(timer);
    return timer;
  }

  clearRoomTimers(roomCode) {
    const set = this.roomTimers.get(roomCode);
    if (!set) return;
    for (const timer of set) {
      clearTimeout(timer);
    }
    set.clear();
  }

  clearAllTimers() {
    for (const code of this.roomTimers.keys()) {
      this.clearRoomTimers(code);
    }
  }

  getPublicLists(room) {
    const alivePlayers = [];
    const deadPlayers = [];
    for (const p of room.players) {
      const item = { publicId: p.publicId, displayName: p.displayName };
      if (p.alive) alivePlayers.push(item);
      else deadPlayers.push({ ...item, deathCycle: p.deathInfo?.cycle || '' });
    }
    return { alivePlayers, deadPlayers };
  }

  checkWinCondition(room, justLynchedPlayer = null) {
    const rolesMap = new Map(this.loadRoles().map((r) => [r.id, r]));
    return checkWinConditionWithSpecials({
      room,
      game: room.currentGame,
      rolesMap,
      justLynchedPlayer
    });
  }

  startOnlineGame(room) {
    if (!room) return { ok: false, error: 'Không tìm thấy phòng.' };
    if (room.status !== 'lobby' && room.status !== 'resolving_names') {
      return { ok: false, error: 'Ván chơi đã bắt đầu rồi.' };
    }
    if (room.players.length < 4) {
      return { ok: false, error: 'Chế độ Online cần tối thiểu 4 người chơi trong phòng.' };
    }

    const conflicts = this.roomManager.validateRoomNamesForStart(room);
    if (conflicts.length > 0) {
      room.status = 'resolving_names';
      room.locked = true;
      for (const c of conflicts) {
        this.io.to(`player:${c.sessionId}`).emit('player:name_conflict', {
          field: c.field,
          message: c.message
        });
      }
      this.broadcastRoomState(room.code);
      return {
        ok: false,
        conflicts,
        error: 'Có người chơi bị trùng tên hoặc nickname. Hãy đợi họ đổi trước khi bắt đầu.'
      };
    }

    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));
    const deckCards = [];

    for (const [roleId, rawQty] of Object.entries(room.deckConfig || {})) {
      const qty = Math.floor(Number(rawQty) || 0);
      if (qty <= 0) continue;
      const role = rolesMap.get(roleId);
      if (!role) return { ok: false, error: `Lá bài "${roleId}" không tồn tại.` };
      for (let i = 0; i < qty; i += 1) deckCards.push(role);
    }

    if (deckCards.length !== room.players.length) {
      return {
        ok: false,
        error: `Tổng số lá bài (${deckCards.length}) phải đúng bằng số người chơi (${room.players.length}).`
      };
    }

    this.clearRoomTimers(room.code);

    const shuffled = shuffleSecure(deckCards);
    room.players.forEach((player, idx) => {
      const role = shuffled[idx];
      const sp = role.actionParams?.specialHandler;
      player.roleId = role.id;
      player.initialRoleId = role.id;
      player.currentTeam = role.team;
      player.alive = true;
      player.deathInfo = null;
      player.nameConflictMessage = null;
      player.statuses = {
        lastProtectedTargetId: null,
        lastJailedTargetId: null,
        lastSilencedTargetId: null,
        loverId: null,
        masterId: null,
        roleModelId: null,
        turnedWolf: false,
        witchSaveLeft: role.actionParams?.saveUses ?? 1,
        witchKillLeft: role.actionParams?.killUses ?? 1,
        curseLeft: sp === 'cursed_wolf' ? (role.actionParams?.usesPerGame ?? 1) : 0,
        troublemakerLeft: sp === 'troublemaker' ? (role.actionParams?.usesPerGame ?? 1) : 0,
        elderLives: sp === 'elder' ? 2 : 0,
        foxLostPower: false,
        silencedDay: null,
        lostVote: false,
        idiotRevealed: false,
        charmed: false,
        rustyDieDay: null
      };
    });

    room.locked = true;
    room.status = 'playing';
    room.currentGame = {
      gameId: `game_${Date.now()}`,
      startedAt: new Date().toISOString(),
      endedAt: null,
      phase: 'night',
      dayNumber: 1,
      phaseEndsAt: null,
      nightQueue: [],
      currentNightStepIndex: -1,
      nightActions: null,
      stepRuntime: null,
      lovers: null,
      pendingDeathState: null,
      villagerPowersLost: false,
      wolfEnrageNight: null,
      troubleNextDay: false,
      troubleToday: false,
      dayVotes: { round: 1, candidates: null, ballots: {} },
      chatMessages: [],
      timeline: [],
      winner: null,
      lastAnnouncement: 'Màn đêm buông xuống... Mọi người hãy nhắm mắt lại.'
    };

    const wolfList = room.players
      .filter((p) => isWolfPackParticipant(p, rolesMap))
      .map((w) => ({ publicId: w.publicId, displayName: w.displayName }));

    for (const player of room.players) {
      const role = rolesMap.get(player.roleId);
      const isWolfView = isWolfPackParticipant(player, rolesMap);
      this.io.to(`player:${player.sessionId}`).emit('game:your_role', {
        role: {
          id: role.id,
          name: role.name,
          emoji: role.emoji,
          team: role.team,
          description: role.description
        },
        wolfTeammates: isWolfView ? wolfList : null
      });
    }

    this.beginNight(room);
    return { ok: true };
  }

  resetNightActions() {
    return {
      wolfVotes: {},
      wolfConfirmed: {},
      wolfTargetId: null,
      wolfTargetIds: [],
      pendingWolfVictimId: undefined,
      pendingWolfVictimIds: undefined,
      protectedTargetId: null,
      protectActorId: null,
      jailedTargetId: null,
      jailerActorId: null,
      silencedTargetIds: [],
      silencerActorId: null,
      whiteWolfTargetIds: [],
      serialKillerTargetIds: [],
      cursedVictimId: null,
      cursedWolfLog: null,
      inspectedLog: [],
      witchSaved: false,
      witchKillTargetId: null,
      witchLog: [],
      littleGirlHints: {},
      littleGirlLog: [],
      cupidLog: null,
      maidLog: null,
      maidInheritLog: [],
      wildChildLog: null,
      wildChildTransformLog: null,
      piedPiperLog: [],
      troublemakerLog: null,
      halfWolfLog: null,
      hunterLog: [],
      customSelections: [],
      stepSubmitted: {}
    };
  }

  emitPhaseChanged(room, extra = {}) {
    const game = room.currentGame;
    if (!game) return;
    const { alivePlayers, deadPlayers } = this.getPublicLists(room);
    const silencedPublicIds = room.players
      .filter((p) => p.alive && p.statuses?.silencedDay === game.dayNumber)
      .map((p) => p.publicId);
    const lostVotePublicIds = room.players
      .filter((p) => p.alive && p.statuses?.lostVote)
      .map((p) => p.publicId);

    this.io.to(`room:${room.code}`).emit('game:phase_changed', {
      phase: game.phase,
      dayNumber: game.dayNumber,
      phaseEndsAt: game.phaseEndsAt,
      announcement: game.lastAnnouncement,
      alivePlayers,
      deadPlayers,
      silencedPublicIds,
      lostVotePublicIds,
      enableDayChat: Boolean(room.settings.enableDayChat),
      enableSpectatorForDead: Boolean(room.settings.enableSpectatorForDead),
      allowSelfVote: Boolean(room.settings.allowSelfVote),
      voteRound: game.dayVotes?.round || 1,
      revoteCandidates: game.dayVotes?.candidates || null,
      ...extra
    });
  }

  /**
   * Phát lời đọc quản trò tiếng Việt theo cài đặt voiceMode của phòng ('off' | 'admin' | 'players').
   * Tuyệt đối không đưa thông tin bí mật (vai trò hay danh tính người đang hành động) vào lời đọc công khai.
   */
  emitTtsCue(room, text, category = 'phase') {
    if (!room || !text) return;
    const mode = room.settings?.voiceMode || 'off';
    if (mode === 'off') return;
    const payload = {
      text: String(text),
      category,
      dayNumber: room.currentGame?.dayNumber || 1,
      phase: room.currentGame?.phase || ''
    };
    if (mode === 'admin') {
      if (typeof this.onAdminTts === 'function') {
        this.onAdminTts(payload);
      }
      return;
    }
    if (mode === 'players') {
      this.io.to(`room:${room.code}`).emit('game:tts_speak', payload);
    }
  }

  beginNight(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));

    game.troubleToday = false;

    // Thiên sứ sống sót qua hết Ngày 1 -> từ Đêm 2 trở thành Dân làng bình thường
    if (game.dayNumber >= 2) {
      const villagerRole = rolesMap.get('villager');
      for (const p of room.players) {
        if (p.alive && hasSpecial(p, rolesMap, 'angel') && p.currentTeam === 'third_party') {
          p.roleId = 'villager';
          p.currentTeam = 'villager';
          if (villagerRole) {
            this.io.to(`player:${p.sessionId}`).emit('game:your_role', {
              role: {
                id: villagerRole.id,
                name: villagerRole.name,
                emoji: villagerRole.emoji,
                team: 'villager',
                description: 'Bạn đã sống sót qua Ngày 1 và trở thành Dân làng bình thường!'
              },
              wolfTeammates: null
            });
          }
          this.io.to(`player:${p.sessionId}`).emit('game:night_feedback', {
            message: '😇 Bạn đã sống qua Ngày 1 — từ nay bạn trở thành Dân làng!'
          });
        }
      }
    }

    game.phase = 'night';
    game.nightQueue = buildNightQueue(room, rolesMap, game.dayNumber, game);
    game.currentNightStepIndex = -1;
    game.nightActions = this.resetNightActions();
    game.lastAnnouncement =
      game.wolfEnrageNight === game.dayNumber
        ? `Đêm thứ ${game.dayNumber} bắt đầu... 🐾 Bầy Ma sói đang nổi giận (được cắn 2 người)!`
        : `Đêm thứ ${game.dayNumber} bắt đầu... Cả làng đi ngủ.`;
    game.phaseEndsAt = null;

    this.emitPhaseChanged(room);
    this.emitTtsCue(room, `Đêm thứ ${game.dayNumber} bắt đầu. Cả làng hãy nhắm mắt lại.`, 'night_start');
    this.broadcastSpectatorState(room);
    this.broadcastRoomState(room.code);

    if (game.nightQueue.length === 0) {
      const minMs = Math.max(0, Number(room.settings.minNightSeconds ?? 5)) * 1000;
      const maxMs = Math.max(minMs, Number(room.settings.nightSeconds ?? 25) * 1000);
      const waitMs = minMs === maxMs ? minMs : crypto.randomInt(Math.round(minMs), Math.round(maxMs) + 1);
      this.scheduleTimer(room.code, () => this.finishNight(room), waitMs);
      return;
    }

    this.advanceNightStep(room);
  }

  advanceNightStep(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing' || game.phase !== 'night') return;

    this.clearRoomTimers(room.code);
    game.currentNightStepIndex += 1;

    if (game.currentNightStepIndex >= game.nightQueue.length) {
      this.finishNight(room);
      return;
    }

    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));

    game.nightQueue.forEach((step, idx) => {
      if (idx < game.currentNightStepIndex) step.status = 'done';
      else if (idx === game.currentNightStepIndex) step.status = 'active';
      else step.status = 'pending';
    });

    const currentStep = game.nightQueue[game.currentNightStepIndex];
    const stepRole = rolesMap.get(currentStep.roleId);
    const actors = getStepActors(room, stepRole, rolesMap);

    const minMs = Math.max(0, Number(room.settings.minNightSeconds ?? 5)) * 1000;
    const maxMs = Math.max(minMs, Number(room.settings.nightSeconds ?? 25) * 1000);
    const randomFloorMs = minMs === maxMs ? minMs : crypto.randomInt(Math.round(minMs), Math.round(maxMs) + 1);

    const now = Date.now();
    const stepEndsAt = now + maxMs;
    game.phaseEndsAt = stepEndsAt;
    game.stepRuntime = {
      stepIndex: game.currentNightStepIndex,
      roleId: stepRole.id,
      actorPublicIds: new Set(actors.map((a) => a.publicId)),
      floorElapsed: randomFloorMs <= 0,
      allActorsDone: false,
      completed: false,
      stepEndsAt
    };

    for (const player of room.players) {
      const isActor = actors.some((a) => a.publicId === player.publicId);
      if (isActor) {
        const promptData = buildNightPromptForActor(room, stepRole, player, actors, game, rolesMap);
        if (promptData.actionType === 'little_girl_hint' && promptData.extra?.hintMessage) {
          this.io.to(`player:${player.sessionId}`).emit('game:night_feedback', {
            message: promptData.extra.hintMessage
          });
        }
        this.io.to(`player:${player.sessionId}`).emit('game:night_step', {
          stepIndex: game.currentNightStepIndex,
          roleId: stepRole.id,
          activeLabel: currentStep.label,
          isYourTurn: true,
          isFakeWait: false,
          durationMs: maxMs,
          stepEndsAt,
          ...promptData
        });
      } else {
        this.io.to(`player:${player.sessionId}`).emit('game:night_step', {
          stepIndex: game.currentNightStepIndex,
          activeLabel: currentStep.label,
          isYourTurn: false,
          isFakeWait: true,
          durationMs: maxMs
        });
      }
    }

    this.emitTtsCue(room, `Mời ${currentStep.label} thức dậy.`, 'night_step');
    this.broadcastSpectatorState(room);
    this.broadcastRoomState(room.code);

    const tryCompleteStep = () => {
      if (!game.stepRuntime || game.stepRuntime.completed) return;
      if (game.stepRuntime.floorElapsed && (actors.length === 0 || game.stepRuntime.allActorsDone)) {
        game.stepRuntime.completed = true;
        this.advanceNightStep(room);
      }
    };

    game.stepRuntime.tryCompleteStep = tryCompleteStep;

    this.scheduleTimer(
      room.code,
      () => {
        if (!game.stepRuntime || game.stepRuntime.completed) return;
        game.stepRuntime.floorElapsed = true;
        tryCompleteStep();
      },
      randomFloorMs
    );

    this.scheduleTimer(
      room.code,
      () => {
        if (!game.stepRuntime || game.stepRuntime.completed) return;
        game.stepRuntime.completed = true;
        this.advanceNightStep(room);
      },
      maxMs
    );
  }

  handleNightAction({ room, player, stepRoleId, action, targets, confirm }) {
    const game = room?.currentGame;
    if (!game || room.status !== 'playing' || game.phase !== 'night') {
      return { ok: false, error: 'Hiện không phải ban đêm.' };
    }
    if (!player.alive) {
      return { ok: false, error: 'Người chơi đã chết không thể hành động ban đêm.' };
    }
    const currentStep = game.nightQueue[game.currentNightStepIndex];
    if (!currentStep || (stepRoleId && currentStep.roleId !== stepRoleId)) {
      return { ok: false, error: 'Đã qua lượt gọi vai này.' };
    }
    if (!game.stepRuntime?.actorPublicIds?.has(player.publicId)) {
      return { ok: false, error: 'Không phải lượt vai của bạn.' };
    }

    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));
    const stepRole = rolesMap.get(currentStep.roleId);
    const actors = getStepActors(room, stepRole, rolesMap);

    const res = submitNightAction({
      room,
      game,
      stepRole,
      actor: player,
      actors,
      action,
      targets,
      confirm,
      rolesMap,
      io: this.io
    });

    if (!res.ok) return res;

    if (res.wolfSync) {
      const wolfVotes = buildPublicWolfVotes(room, game, rolesMap);
      const wolfConfirmed = { ...(game.nightActions.wolfConfirmed || {}) };
      for (const w of actors) {
        this.io.to(`player:${w.sessionId}`).emit('game:wolf_sync', {
          votes: wolfVotes,
          confirmed: wolfConfirmed
        });
      }
    }

    if (res.feedback) {
      this.io.to(`player:${player.sessionId}`).emit('game:night_feedback', res.feedback);
    }

    this.broadcastSpectatorState(room);

    if (res.allActorsDone && game.stepRuntime) {
      game.stepRuntime.allActorsDone = true;
      if (typeof game.stepRuntime.tryCompleteStep === 'function') {
        game.stepRuntime.tryCompleteStep();
      }
    }

    return { ok: true };
  }

  // Xử lý dây chuyền cái chết (Chết -> Hầu gái/Đứa trẻ hoang dã + Sói Con + Già làng + Người yêu Cupid + Thợ săn)
  processDeathQueue(room, initialDeaths, { timelineEntry, justLynchedPlayer = null, justLynchedPlayers = null, onComplete }) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    const rolesMap = new Map(this.loadRoles().map((r) => [r.id, r]));
    const isContinuing = Boolean(game.pendingDeathState);
    const lynchedArray = Array.isArray(justLynchedPlayers)
      ? justLynchedPlayers
      : justLynchedPlayer
        ? [justLynchedPlayer]
        : [];
    const state = game.pendingDeathState || {
      queue: [],
      pendingHunterQueue: [],
      roundDeaths: [],
      diedPlayers: [],
      timelineEntry,
      justLynchedPlayers: lynchedArray,
      onComplete,
      activeHunter: null
    };
    if (Array.isArray(initialDeaths) && initialDeaths.length > 0) {
      state.queue.push(...initialDeaths);
    }
    if (!isContinuing) {
      game.pendingDeathState = state;
    }

    const applySingleDeath = (entry) => {
      const p = entry.player;
      if (!p || !p.alive) return;

      p.alive = false;
      p.deathInfo = {
        cycle: entry.cycle,
        reason: entry.reason,
        dayNumber: game.dayNumber
      };
      state.diedPlayers.push(p);
      const deathRecord = {
        publicId: p.publicId,
        displayName: p.displayName,
        reason: entry.label
      };
      state.roundDeaths.push(deathRecord);
      if (state.timelineEntry) {
        state.timelineEntry.deaths.push(deathRecord);
        if (entry.extraEvent) {
          state.timelineEntry.events.push(entry.extraEvent);
        }
      }

      // 0) Sói Con chết -> đêm tiếp theo bầy Sói cắn 2 người
      if (hasSpecial(p, rolesMap, 'wolf_cub')) {
        game.wolfEnrageNight = game.dayNumber + 1;
        if (state.timelineEntry) {
          state.timelineEntry.events.push(`🐾 Sói Con (${p.displayName}) đã chết — đêm tới bầy Ma sói sẽ cắn tối đa 2 người!`);
        }
      }

      // 0b) Già làng chết bởi Dân làng (treo cổ, Thợ săn, Phù thủy) -> toàn bộ phe Dân mất kỹ năng ban đêm
      if (
        hasSpecial(p, rolesMap, 'elder') &&
        ['lynched', 'hunter_shot', 'witch_poison'].includes(entry.reason) &&
        !game.villagerPowersLost
      ) {
        game.villagerPowersLost = true;
        if (state.timelineEntry) {
          state.timelineEntry.events.push(
            `👴 Già làng (${p.displayName}) đã chết dưới tay dân làng — toàn bộ phe Dân làng mất kỹ năng đặc biệt!`
          );
        }
      }

      // 1) Hầu gái thừa kế ngay nếu Chủ nhân vừa chết + Đứa trẻ hoang dã hóa sói nếu Hình mẫu chết
      applyMaidInheritanceOnDeath({ room, game, deadPlayer: p, rolesMap, io: this.io });
      triggerWildChildOnDeath({ room, game, deadPlayer: p, rolesMap, io: this.io });

      // 2) Thợ săn được đưa vào hàng đợi bắn khi chết
      const pRole = rolesMap.get(p.roleId);
      if (pRole?.actionType === 'shoot_on_death') {
        state.pendingHunterQueue.push(p);
      }

      // 3) Kiểm tra người yêu Cupid chết theo ngay lập tức
      if (p.statuses?.loverId) {
        const lover = room.players.find((x) => x.alive && x.publicId === p.statuses.loverId);
        if (lover) {
          state.queue.unshift({
            player: lover,
            cycle: entry.cycle,
            reason: 'lover_heartbreak',
            label: `Chết theo người yêu ${p.displayName}`,
            extraEvent: `💔 ${lover.displayName} đã chết theo người yêu ${p.displayName}.`
          });
        }
      }
    };

    while (state.queue.length > 0) {
      const next = state.queue.shift();
      applySingleDeath(next);
    }

    // Kiểm tra thắng ngay nếu vừa treo cổ Phe thứ ba lynched_day (hoặc Thiên sứ chết ở Ngày/Đêm 1)
    for (const lp of state.justLynchedPlayers) {
      const instantWin = checkWinConditionWithSpecials({
        room,
        game,
        rolesMap,
        justLynchedPlayer: lp,
        justDiedPlayers: state.diedPlayers
      });
      if (instantWin && instantWin.winnerTeam === 'third_party') {
        game.pendingDeathState = null;
        this.endGame(room, instantWin);
        return;
      }
    }

    // Nếu có Thợ săn vừa chết và còn ít nhất 1 người sống để ngắm bắn -> tạm dừng sang death_action
    while (state.pendingHunterQueue.length > 0) {
      const hunter = state.pendingHunterQueue.shift();
      const candidates = room.players.filter((p) => p.alive);
      if (candidates.length === 0) continue;

      this.clearRoomTimers(room.code);
      const shootMs = Math.max(1, Number(room.settings.deathActionSeconds ?? room.settings.nightSeconds ?? 25)) * 1000;
      state.activeHunter = hunter;
      game.phase = 'death_action';
      game.phaseEndsAt = Date.now() + shootMs;
      game.lastAnnouncement = `🏹 ${hunter.displayName} là Thợ săn! Trước khi ngã xuống, họ đang chọn 1 người để bắn kéo theo...`;

      this.emitPhaseChanged(room);
      this.emitTtsCue(room, `${hunter.displayName} là Thợ săn! Hãy chờ Thợ săn chọn mục tiêu bắn kéo theo.`, 'death_action');
      this.broadcastSpectatorState(room);
      this.broadcastRoomState(room.code);

      this.io.to(`player:${hunter.sessionId}`).emit('game:death_prompt', {
        roleId: hunter.roleId,
        durationMs: shootMs,
        stepEndsAt: game.phaseEndsAt,
        candidates: candidates.map((c) => ({ publicId: c.publicId, displayName: c.displayName }))
      });

      this.scheduleTimer(
        room.code,
        () => {
          if (!game.pendingDeathState || game.pendingDeathState.activeHunter?.publicId !== hunter.publicId) {
            return;
          }
          if (state.timelineEntry) {
            state.timelineEntry.events.push(`🏹 Thợ săn ${hunter.displayName} hết giờ và không bắn ai.`);
          }
          state.activeHunter = null;
          this.processDeathQueue(room, [], {});
        },
        shootMs
      );
      return;
    }

    // Hoàn tất dây chuyền cái chết
    const finalDeaths = state.roundDeaths;
    const diedPlayers = state.diedPlayers;
    const cb = state.onComplete;
    game.pendingDeathState = null;

    this.broadcastSpectatorState(room);

    const winner = checkWinConditionWithSpecials({
      room,
      game,
      rolesMap,
      justLynchedPlayer: null,
      justDiedPlayers: diedPlayers
    });
    if (winner) {
      this.endGame(room, winner);
      return;
    }

    if (typeof cb === 'function') {
      cb(finalDeaths);
    }
  }

  handleDeathAction({ room, player, targetPublicId }) {
    const game = room?.currentGame;
    const state = game?.pendingDeathState;
    if (!game || room.status !== 'playing' || game.phase !== 'death_action' || !state) {
      return { ok: false, error: 'Hiện không ở lượt bắn khi chết.' };
    }
    if (state.activeHunter?.publicId !== player.publicId) {
      return { ok: false, error: 'Không phải lượt bắn của bạn.' };
    }

    const isSkip = !targetPublicId || targetPublicId === 'skip';
    let target = null;
    if (!isSkip) {
      target = room.players.find((p) => p.alive && p.publicId === targetPublicId);
      if (!target) {
        return { ok: false, error: 'Mục tiêu bắn không hợp lệ hoặc đã chết.' };
      }
    }

    this.clearRoomTimers(room.code);
    state.activeHunter = null;

    if (isSkip) {
      if (state.timelineEntry) {
        state.timelineEntry.events.push(`🏹 Thợ săn ${player.displayName} chọn không bắn ai.`);
      }
      this.processDeathQueue(room, [], {});
      return { ok: true };
    }

    const cycleLabel = state.timelineEntry?.cycle || `Ngày ${game.dayNumber}`;
    if (game.nightActions?.hunterLog) {
      game.nightActions.hunterLog.push(`Thợ săn ${player.displayName} bắn ${target.displayName}.`);
    }

    this.processDeathQueue(
      room,
      [
        {
          player: target,
          cycle: cycleLabel,
          reason: 'hunter_shot',
          label: `Bị Thợ săn ${player.displayName} bắn`,
          extraEvent: `🏹 Thợ săn ${player.displayName} đã bắn kéo theo ${target.displayName}!`
        }
      ],
      {}
    );
    return { ok: true };
  }

  finishNight(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    game.stepRuntime = null;

    const rolesMap = new Map(this.loadRoles().map((r) => [r.id, r]));
    const { pendingDeaths, timelineEntry } = resolveNightOutcomes(room, game, rolesMap, this.io);

    this.processDeathQueue(room, pendingDeaths, {
      timelineEntry,
      onComplete: (finalDeaths) => {
        const bearEvents = [];
        triggerBearTamerMorning(room, rolesMap, bearEvents);
        if (bearEvents.length > 0 && timelineEntry) {
          timelineEntry.events.push(...bearEvents);
        }

        const silencedNames = room.players
          .filter((p) => p.alive && p.statuses?.silencedDay === game.dayNumber)
          .map((p) => p.displayName);

        const baseAnnouncement =
          finalDeaths.length > 0
            ? `Sáng ngày ${game.dayNumber}: Đêm qua ${finalDeaths.map((d) => d.displayName).join(', ')} đã bị loại khỏi làng!`
            : `Sáng ngày ${game.dayNumber}: Đêm qua là một đêm bình yên, không có ai chết.`;

        const extras = [];
        if (bearEvents.length > 0) extras.push(bearEvents.join(' '));
        if (silencedNames.length > 0) extras.push(`🤐 ${silencedNames.join(', ')} bị khóa miệng hôm nay.`);
        if (game.troubleToday) extras.push('🌪️ Kẻ gây rối đã kích hoạt: Hôm nay treo cổ 2 người!');

        game.lastAnnouncement = extras.length > 0 ? `${baseAnnouncement} ${extras.join(' ')}` : baseAnnouncement;
        this.beginDayDiscussion(room);
      }
    });
  }

  beginDayDiscussion(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    game.dayVotes = { round: 1, candidates: null, ballots: {} };

    const discussionSec = Math.max(0, Number(room.settings.discussionSeconds ?? 120));
    const morningSpeech = game.lastAnnouncement || `Trời sáng rồi! Ngày thứ ${game.dayNumber} bắt đầu.`;
    if (discussionSec === 0) {
      this.emitTtsCue(room, morningSpeech, 'day_morning');
      this.beginDayVote(room);
      return;
    }

    const discussionMs = discussionSec * 1000;
    game.phase = 'day_discussion';
    game.phaseEndsAt = Date.now() + discussionMs;

    this.emitPhaseChanged(room);
    this.emitVoteProgress(room);
    this.emitTtsCue(room, `${morningSpeech} Bắt đầu thời gian thảo luận.`, 'day_discussion');
    this.broadcastSpectatorState(room);
    this.broadcastRoomState(room.code);

    this.scheduleTimer(room.code, () => this.beginDayVote(room), discussionMs);
  }

  beginDayVote(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    const voteSec = Math.max(0, Number(room.settings.voteSeconds ?? 45));

    if (voteSec === 0) {
      this.tallyDayVotes(room);
      return;
    }

    const voteMs = voteSec * 1000;
    game.phase = 'day_vote';
    game.phaseEndsAt = Date.now() + voteMs;
    game.lastAnnouncement = `Ngày ${game.dayNumber}: Hết giờ thảo luận — hãy chốt phiếu bầu!`;

    this.emitPhaseChanged(room);
    this.emitTtsCue(room, `Mời cả làng chốt phiếu bầu cho ngày thứ ${game.dayNumber}.`, 'day_vote');
    this.emitVoteProgress(room);
    this.broadcastRoomState(room.code);

    const eligibleVotersCount = room.players.filter((p) => p.alive && !p.statuses?.lostVote).length;
    if (Object.keys(game.dayVotes.ballots).length >= eligibleVotersCount) {
      this.tallyDayVotes(room);
      return;
    }

    this.broadcastSpectatorState(room);
    this.scheduleTimer(room.code, () => this.tallyDayVotes(room), voteMs);
  }

  handleCastVote({ room, player, targetPublicId }) {
    const game = room?.currentGame;
    if (!game || room.status !== 'playing') {
      return { ok: false, error: 'Ván chơi chưa bắt đầu hoặc đã kết thúc.' };
    }
    if (!player.alive) {
      return { ok: false, error: 'Người đã chết không có quyền bỏ phiếu.' };
    }
    if (player.statuses?.lostVote) {
      return { ok: false, error: 'Bạn đã mất quyền bỏ phiếu sau khi lật bài Chàng ngốc.' };
    }
    if (!['day_discussion', 'day_vote', 'day_revote'].includes(game.phase)) {
      return { ok: false, error: 'Hiện chưa tới lúc bỏ phiếu.' };
    }

    if (targetPublicId !== 'skip') {
      if (!room.settings.allowSelfVote && targetPublicId === player.publicId) {
        return { ok: false, error: 'Phòng đang tắt tính năng tự vote cho chính mình.' };
      }
      const target = room.players.find((p) => p.alive && p.publicId === targetPublicId);
      if (!target) {
        return { ok: false, error: 'Người được vote không hợp lệ hoặc đã chết.' };
      }
      if (game.phase === 'day_revote' && Array.isArray(game.dayVotes.candidates)) {
        if (!game.dayVotes.candidates.includes(targetPublicId)) {
          return { ok: false, error: 'Chỉ được bỏ phiếu lại cho những người đang hòa phiếu hoặc Không vote.' };
        }
      }
    }

    game.dayVotes.ballots[player.publicId] = targetPublicId;
    this.emitVoteProgress(room);

    if (game.phase === 'day_vote' || game.phase === 'day_revote') {
      const eligibleVotersCount = room.players.filter((p) => p.alive && !p.statuses?.lostVote).length;
      if (Object.keys(game.dayVotes.ballots).length >= eligibleVotersCount) {
        this.tallyDayVotes(room);
      }
    }

    return { ok: true };
  }

  emitVoteProgress(room) {
    const game = room.currentGame;
    if (!game) return;
    const eligibleVoters = room.players.filter((p) => p.alive && !p.statuses?.lostVote);
    const votedCount = eligibleVoters.filter((p) => Boolean(game.dayVotes.ballots[p.publicId])).length;

    this.io.to(`room:${room.code}`).emit('game:vote_update', {
      votedCount,
      totalAlive: eligibleVoters.length,
      round: game.dayVotes.round,
      result: null
    });
  }

  tallyDayVotes(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;
    if (!['day_discussion', 'day_vote', 'day_revote'].includes(game.phase)) return;

    this.clearRoomTimers(room.code);
    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));
    const alivePlayers = room.players.filter((p) => p.alive);
    const eligibleVoters = alivePlayers.filter((p) => !p.statuses?.lostVote);
    const playersByPub = new Map(room.players.map((p) => [p.publicId, p]));

    const counts = { skip: 0 };
    if (game.phase === 'day_revote' && Array.isArray(game.dayVotes.candidates)) {
      for (const cid of game.dayVotes.candidates) counts[cid] = 0;
    } else {
      for (const p of alivePlayers) counts[p.publicId] = 0;
    }

    const ballotDetails = [];
    for (const voter of eligibleVoters) {
      const weight = hasSpecial(voter, rolesMap, 'mayor') ? 2 : 1;
      const choice = game.dayVotes.ballots[voter.publicId] || 'skip';
      counts[choice] = (counts[choice] || 0) + weight;
      const targetPlayer = choice === 'skip' ? null : playersByPub.get(choice);
      ballotDetails.push({
        voterPublicId: voter.publicId,
        voterName: weight > 1 ? `${voter.displayName} (Thị trưởng x2)` : voter.displayName,
        weight,
        targetPublicId: choice,
        targetName: targetPlayer ? targetPlayer.displayName : 'Không vote (chưa đủ dữ kiện)'
      });
    }

    let maxVotes = -1;
    let topChoices = [];
    for (const [choice, count] of Object.entries(counts)) {
      if (count > maxVotes) {
        maxVotes = count;
        topChoices = [choice];
      } else if (count === maxVotes) {
        topChoices.push(choice);
      }
    }

    const tieRule = room.settings.tieRule || 'no_lynch';
    if (!game.troubleToday && topChoices.length > 1 && tieRule === 'revote' && game.dayVotes.round === 1) {
      const tiedPlayers = topChoices.filter((c) => c !== 'skip');
      if (tiedPlayers.length > 0) {
        const revoteSec = Math.max(10, Number(room.settings.voteSeconds ?? 45) || 30);
        const revoteMs = revoteSec * 1000;

        this.io.to(`room:${room.code}`).emit('game:vote_update', {
          votedCount: eligibleVoters.length,
          totalAlive: eligibleVoters.length,
          round: 1,
          result: {
            isTie: true,
            willRevote: true,
            lynched: null,
            counts,
            ballotDetails,
            message: 'Hòa phiếu! Bắt đầu bỏ phiếu lại giữa các lựa chọn hòa.'
          }
        });

        game.phase = 'day_revote';
        game.dayVotes = {
          round: 2,
          candidates: tiedPlayers,
          ballots: {}
        };
        game.phaseEndsAt = Date.now() + revoteMs;
        game.lastAnnouncement = `Bỏ phiếu lại giữa: ${tiedPlayers.map((id) => playersByPub.get(id)?.displayName).join(', ')} (hoặc Không vote).`;

        this.emitPhaseChanged(room);
        this.emitTtsCue(room, game.lastAnnouncement, 'day_revote');
        this.emitVoteProgress(room);
        this.broadcastRoomState(room.code);

        this.scheduleTimer(room.code, () => this.tallyDayVotes(room), revoteMs);
        return;
      }
    }

    // Khóa pha bỏ phiếu ngay khi đã chốt kết quả trong ngày, tránh đổi phiếu / treo cổ 2 lần lúc chuyển pha
    game.phase = 'day_result';

    let candidateTargets = [];
    const extraNotices = [];

    if (game.troubleToday) {
      // Kẻ gây rối: treo cổ tối đa 2 người có số phiếu cao nhất (khác skip và > 0)
      const ranked = Object.entries(counts)
        .filter(([id, cnt]) => id !== 'skip' && cnt > 0)
        .sort((a, b) => b[1] - a[1]);
      candidateTargets = ranked.slice(0, 2).map(([id]) => playersByPub.get(id)).filter(Boolean);
    } else if (topChoices.length === 1 && topChoices[0] !== 'skip') {
      const p = playersByPub.get(topChoices[0]);
      if (p) candidateTargets = [p];
    } else if (topChoices.length > 1) {
      // Hòa phiếu (hoặc hòa nhiều người): nếu có Kẻ đỡ đòn đang sống -> chết thay!
      const scapegoat = alivePlayers.find((p) => hasSpecial(p, rolesMap, 'scapegoat'));
      if (scapegoat) {
        candidateTargets = [scapegoat];
        extraNotices.push(`🐐 Hòa phiếu! Kẻ đỡ đòn (${scapegoat.displayName}) phải chịu treo cổ thay!`);
      }
    }

    // Kiểm tra Chàng ngốc được tha mạng & mất quyền bỏ phiếu
    const actualLynched = [];
    for (const target of candidateTargets) {
      if (hasSpecial(target, rolesMap, 'idiot') && !target.statuses?.idiotRevealed) {
        target.statuses.idiotRevealed = true;
        target.statuses.lostVote = true;
        extraNotices.push(
          `🤪 ${target.displayName} là Chàng ngốc! Được tha chết khi bị treo cổ nhưng từ nay mất quyền bỏ phiếu!`
        );
      } else {
        actualLynched.push(target);
      }
    }

    let resultMessage = '';
    if (actualLynched.length > 0 && extraNotices.length === 0) {
      resultMessage =
        actualLynched.length === 1
          ? `${actualLynched[0].displayName} bị treo cổ với ${counts[actualLynched[0].publicId]} phiếu!`
          : `🌪️ Kẻ gây rối! ${actualLynched.map((p) => p.displayName).join(' và ')} cùng bị treo cổ!`;
    } else if (extraNotices.length > 0) {
      const base =
        actualLynched.length > 0
          ? `${actualLynched.map((p) => p.displayName).join(', ')} bị treo cổ!`
          : '';
      resultMessage = [base, ...extraNotices].filter(Boolean).join(' ');
    } else if (topChoices.length === 1 && topChoices[0] === 'skip') {
      resultMessage = `Phiếu "Không vote" cao nhất (${maxVotes} phiếu) — không ai bị loại hôm nay.`;
    } else {
      resultMessage = 'Hòa phiếu — theo luật phòng, không ai bị loại hôm nay.';
    }

    const timelineEntry = {
      cycle: `Ngày ${game.dayNumber}`,
      type: 'day_vote',
      events: [resultMessage],
      deaths: [],
      ballotDetails
    };
    game.timeline.push(timelineEntry);
    game.lastAnnouncement = resultMessage;
    this.emitTtsCue(room, resultMessage, 'vote_result');

    const primaryLynched = actualLynched[0] || null;
    this.io.to(`room:${room.code}`).emit('game:vote_update', {
      votedCount: eligibleVoters.length,
      totalAlive: eligibleVoters.length,
      round: game.dayVotes.round,
      result: {
        isTie: topChoices.length > 1,
        willRevote: false,
        lynched: primaryLynched ? { publicId: primaryLynched.publicId, displayName: primaryLynched.displayName } : null,
        lynchedMany: actualLynched.map((p) => ({ publicId: p.publicId, displayName: p.displayName })),
        counts,
        ballotDetails,
        message: resultMessage
      }
    });

    const initialDeaths = actualLynched.map((p) => ({
      player: p,
      cycle: `Ngày ${game.dayNumber}`,
      reason: 'lynched',
      label: 'Bị treo cổ'
    }));

    this.processDeathQueue(room, initialDeaths, {
      timelineEntry,
      justLynchedPlayers: actualLynched,
      onComplete: (finalDeaths) => {
        const lynchedIds = new Set(actualLynched.map((p) => p.publicId));
        const extraDeaths = finalDeaths.filter((d) => !lynchedIds.has(d.publicId));
        if (extraDeaths.length > 0) {
          const extraMsg = `Kết thúc ngày ${game.dayNumber}: Kéo theo ${extraDeaths.map((d) => d.displayName).join(', ')} cũng đã bị loại!`;
          game.lastAnnouncement = extraMsg;
          this.emitTtsCue(room, extraMsg, 'vote_result');
        }
        this.broadcastRoomState(room.code);
        const transitionMs = Number(room.settings.phaseTransitionMs ?? 2500);
        const nextNight = () => {
          if (!room.currentGame || room.status !== 'playing') return;
          game.dayNumber += 1;
          this.beginNight(room);
        };
        if (transitionMs <= 0) nextNight();
        else this.scheduleTimer(room.code, nextNight, transitionMs);
      }
    });
  }

  skipCurrentPhase(room) {
    const game = room?.currentGame;
    if (!game || room.status !== 'playing') {
      return { ok: false, error: 'Không có ván chơi nào đang chạy.' };
    }
    if (game.phase === 'day_discussion') {
      this.beginDayVote(room);
      return { ok: true };
    }
    if (game.phase === 'day_vote' || game.phase === 'day_revote') {
      this.tallyDayVotes(room);
      return { ok: true };
    }
    if (game.phase === 'night') {
      this.advanceNightStep(room);
      return { ok: true };
    }
    if (game.phase === 'death_action' && game.pendingDeathState?.activeHunter) {
      const h = game.pendingDeathState.activeHunter;
      return this.handleDeathAction({ room, player: h, targetPublicId: 'skip' });
    }
    return { ok: false, error: 'Không thể qua pha lúc này.' };
  }

  handleSendChat({ room, player, text }) {
    const game = room?.currentGame;
    if (!game || room.status !== 'playing') {
      return { ok: false, error: 'Ván chơi chưa bắt đầu.' };
    }
    if (!room.settings.enableDayChat) {
      return { ok: false, error: 'Chủ phòng đang tắt chat chữ.' };
    }

    const cleaned = cleanDisplayName(text);
    if (!cleaned || cleaned.length > 300) {
      return { ok: false, error: 'Tin nhắn không hợp lệ (1–300 ký tự).' };
    }

    if (player.alive) {
      if (!['day_discussion', 'day_vote', 'day_revote'].includes(game.phase)) {
        return { ok: false, error: 'Ban đêm không thể chat công khai.' };
      }
      if (player.statuses?.silencedDay === game.dayNumber) {
        return { ok: false, error: '🤐 Bạn đã bị Pháp sư câm bịt miệng trong ngày hôm nay!' };
      }
      const msg = {
        id: `msg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        channel: 'public',
        senderPublicId: player.publicId,
        senderName: player.displayName,
        text: cleaned,
        timestamp: Date.now()
      };
      game.chatMessages.push(msg);
      this.io.to(`room:${room.code}`).emit('game:chat_message', { message: msg });
      return { ok: true };
    }

    if (!room.settings.enableSpectatorForDead) {
      return { ok: false, error: 'Bạn đã chết và không thể chat khi tắt chế độ khán giả.' };
    }

    const specMsg = {
      id: `msg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      channel: 'spectator',
      senderPublicId: player.publicId,
      senderName: player.displayName,
      text: cleaned,
      timestamp: Date.now()
    };
    game.chatMessages.push(specMsg);

    for (const p of room.players) {
      if (!p.alive) {
        this.io.to(`player:${p.sessionId}`).emit('game:chat_message', { message: specMsg });
      }
    }
    return { ok: true };
  }

  buildSpectatorPayload(room) {
    const game = room.currentGame;
    if (!game) return null;
    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));

    const allRoles = room.players.map((p) => {
      const r = rolesMap.get(p.roleId);
      return {
        publicId: p.publicId,
        displayName: p.displayName,
        alive: p.alive,
        roleName: r ? r.name : '?',
        emoji: r ? r.emoji : '🎭',
        team: p.currentTeam
      };
    });

    const nightLog = [];
    if (game.nightActions) {
      const byPub = new Map(room.players.map((p) => [p.publicId, p.displayName]));
      if (game.nightActions.cupidLog) nightLog.push(game.nightActions.cupidLog);
      if (game.nightActions.maidLog) nightLog.push(game.nightActions.maidLog);
      for (const mLog of game.nightActions.maidInheritLog || []) nightLog.push(mLog);
      if (game.nightActions.wildChildLog) nightLog.push(game.nightActions.wildChildLog);
      if (game.nightActions.wildChildTransformLog) nightLog.push(game.nightActions.wildChildTransformLog);

      const wolfVotes = Object.entries(game.nightActions.wolfVotes || {}).map(
        ([wId, tId]) => {
          const targetLabel = Array.isArray(tId)
            ? tId.map((id) => byPub.get(id) || '?').join(', ')
            : tId === 'skip'
              ? 'Không cắn'
              : byPub.get(tId) || '?';
          return `${byPub.get(wId) || '?'} chọn ${targetLabel}`;
        }
      );
      if (wolfVotes.length > 0) nightLog.push(`Ma sói: ${wolfVotes.join('; ')}`);
      if (game.nightActions.cursedWolfLog) nightLog.push(`Sói Nguyền: ${game.nightActions.cursedWolfLog}`);
      if (game.nightActions.jailedTargetId) {
        nightLog.push(`⛓️ Giám ngục nhốt: ${byPub.get(game.nightActions.jailedTargetId) || '?'}`);
      }
      if (game.nightActions.protectedTargetId) {
        nightLog.push(`Bảo vệ che chở: ${byPub.get(game.nightActions.protectedTargetId) || '?'}`);
      }
      for (const item of game.nightActions.inspectedLog || []) {
        nightLog.push(`Tiên tri/Soi: ${item.resultText}`);
      }
      for (const pLog of game.nightActions.piedPiperLog || []) nightLog.push(pLog);
      if (game.nightActions.troublemakerLog) nightLog.push(game.nightActions.troublemakerLog);
      for (const wLog of game.nightActions.witchLog || []) nightLog.push(wLog);
      for (const lLog of game.nightActions.littleGirlLog || []) nightLog.push(lLog);
      if (game.nightActions.halfWolfLog) nightLog.push(`Bán sói: ${game.nightActions.halfWolfLog}`);
      for (const hLog of game.nightActions.hunterLog || []) nightLog.push(hLog);
    }

    return {
      allRoles,
      nightLog,
      timeline: game.timeline
    };
  }

  broadcastSpectatorState(room) {
    if (!room.settings.enableSpectatorForDead || !room.currentGame) return;
    const payload = this.buildSpectatorPayload(room);
    for (const p of room.players) {
      if (!p.alive) {
        this.io.to(`player:${p.sessionId}`).emit('game:spectator_state', payload);
      }
    }
  }

  computePlayerWon(player, winner, forcedByAdmin, rolesMap) {
    if (forcedByAdmin || !winner || winner.winnerTeam === 'aborted') return false;
    if (winner.winnerTeam === 'lovers') {
      const lovers = player._roomLovers || [];
      return lovers.includes(player.publicId);
    }
    if (winner.winnerTeam === 'third_party') {
      if (winner.winnerPlayerPublicId) return player.publicId === winner.winnerPlayerPublicId;
      if (winner.winnerRoleId) return player.roleId === winner.winnerRoleId;
      return player.currentTeam === 'third_party';
    }
    if (player.currentTeam === winner.winnerTeam) return true;
    const role = rolesMap.get(player.roleId);
    if (player.currentTeam === 'third_party' && role?.thirdPartyWinCondition === 'survive_to_end' && player.alive) {
      return true;
    }
    return false;
  }

  endGame(room, winner, forcedByAdmin = false) {
    const game = room.currentGame;
    if (!game) return;

    this.clearRoomTimers(room.code);
    game.pendingDeathState = null;
    room.status = 'ended';
    game.phase = 'ended';
    game.endedAt = new Date().toISOString();
    game.phaseEndsAt = null;
    game.winner = winner || {
      winnerTeam: 'aborted',
      winnerLabel: 'Ván chơi đã kết thúc bởi chủ phòng.'
    };

    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));

    const revealedPlayers = room.players.map((p) => {
      const role = rolesMap.get(p.roleId);
      const summaryName = p.nickname ? `${p.nickname} (${p.realName})` : p.realName;
      p._roomLovers = game.lovers || [];
      const won = this.computePlayerWon(p, game.winner, forcedByAdmin, rolesMap);
      delete p._roomLovers;
      return {
        publicId: p.publicId,
        displayName: p.displayName,
        realName: p.realName,
        nickname: p.nickname,
        summaryName,
        role: role
          ? { id: role.id, name: role.name, emoji: role.emoji, team: p.currentTeam }
          : null,
        initialRoleId: p.initialRoleId || p.roleId,
        alive: p.alive,
        deathInfo: p.deathInfo,
        won
      };
    });

    this.io.to(`room:${room.code}`).emit('game:ended', {
      winnerTeam: game.winner.winnerTeam,
      winnerLabel: game.winner.winnerLabel,
      forcedByAdmin,
      revealedPlayers,
      timeline: game.timeline
    });

    if (!forcedByAdmin && game.winner.winnerTeam !== 'aborted') {
      this.emitTtsCue(room, game.winner.winnerLabel, 'game_ended');
      if (typeof this.appendGameHistory === 'function') {
        const gameRecord = {
          id: `game_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          roomCode: room.code,
          mode: room.mode,
          nameMode: room.nameMode,
          startedAt: game.startedAt,
          endedAt: game.endedAt,
          daysCount: game.dayNumber,
          winnerTeam: game.winner.winnerTeam,
          winnerLabel: game.winner.winnerLabel,
          players: revealedPlayers.map((p) => ({
            realName: p.realName,
            nickname: p.nickname || null,
            summaryName: p.summaryName,
            initialRoleId: p.initialRoleId,
            finalRoleId: p.role?.id || p.initialRoleId,
            roleName: p.role?.name || p.initialRoleId,
            roleEmoji: p.role?.emoji || '🎭',
            team: p.role?.team || 'villager',
            alive: Boolean(p.alive),
            won: Boolean(p.won)
          })),
          timeline: game.timeline || []
        };
        try {
          this.appendGameHistory(gameRecord);
          this.onStatsUpdated?.();
        } catch (err) {
          console.error('[gameEngine] Không thể lưu lịch sử ván vào history.json:', err.message);
        }
      }
    }

    this.broadcastRoomState(room.code);
  }

  forceEndGame(room) {
    if (!room || !room.currentGame || room.status !== 'playing') {
      return { ok: false, error: 'Không có ván chơi đang diễn ra.' };
    }
    this.endGame(
      room,
      { winnerTeam: 'aborted', winnerLabel: 'Chủ phòng đã kết thúc ván chơi khẩn cấp.' },
      true
    );
    return { ok: true };
  }

  syncReconnectedPlayer(room, player, socket) {
    const game = room.currentGame;
    if (room.status === 'resolving_names' && player.nameConflictMessage) {
      socket.emit('player:name_conflict', {
        field: player.nickname ? 'nickname' : 'realName',
        message: player.nameConflictMessage
      });
      return;
    }

    if (!game) return;

    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));
    const myRole = rolesMap.get(player.roleId);

    if (myRole) {
      const wolfList =
        isWolfPackParticipant(player, rolesMap)
          ? room.players
              .filter((p) => isWolfPackParticipant(p, rolesMap))
              .map((w) => ({ publicId: w.publicId, displayName: w.displayName }))
          : null;

      socket.emit('game:your_role', {
        role: {
          id: myRole.id,
          name: myRole.name,
          emoji: myRole.emoji,
          team: player.currentTeam,
          description: myRole.description
        },
        wolfTeammates: wolfList
      });
    }

    if (player.statuses?.loverId) {
      const partner = room.players.find((p) => p.publicId === player.statuses.loverId);
      if (partner) {
        socket.emit('game:lover_assigned', {
          lover: { publicId: partner.publicId, displayName: partner.displayName },
          isMixedTeam: player.currentTeam !== partner.currentTeam
        });
      }
    }

    if (room.status === 'ended') {
      const revealedPlayers = room.players.map((p) => {
        const r = rolesMap.get(p.roleId);
        p._roomLovers = game.lovers || [];
        const won = this.computePlayerWon(p, game.winner, game.winner?.winnerTeam === 'aborted', rolesMap);
        delete p._roomLovers;
        return {
          publicId: p.publicId,
          displayName: p.displayName,
          realName: p.realName,
          nickname: p.nickname,
          summaryName: p.nickname ? `${p.nickname} (${p.realName})` : p.realName,
          role: r ? { id: r.id, name: r.name, emoji: r.emoji, team: p.currentTeam } : null,
          alive: p.alive,
          deathInfo: p.deathInfo,
          won
        };
      });
      socket.emit('game:ended', {
        winnerTeam: game.winner?.winnerTeam || 'aborted',
        winnerLabel: game.winner?.winnerLabel || 'Ván đã kết thúc',
        forcedByAdmin: game.winner?.winnerTeam === 'aborted',
        revealedPlayers,
        timeline: game.timeline
      });
      return;
    }

    const { alivePlayers, deadPlayers } = this.getPublicLists(room);
    const silencedPublicIds = room.players
      .filter((p) => p.alive && p.statuses?.silencedDay === game.dayNumber)
      .map((p) => p.publicId);
    const lostVotePublicIds = room.players
      .filter((p) => p.alive && p.statuses?.lostVote)
      .map((p) => p.publicId);
    socket.emit('game:phase_changed', {
      phase: game.phase,
      dayNumber: game.dayNumber,
      phaseEndsAt: game.phaseEndsAt,
      announcement: game.lastAnnouncement,
      alivePlayers,
      deadPlayers,
      silencedPublicIds,
      lostVotePublicIds,
      enableDayChat: Boolean(room.settings.enableDayChat),
      enableSpectatorForDead: Boolean(room.settings.enableSpectatorForDead),
      allowSelfVote: Boolean(room.settings.allowSelfVote),
      voteRound: game.dayVotes?.round || 1,
      revoteCandidates: game.dayVotes?.candidates || null,
      myVote: game.dayVotes?.ballots?.[player.publicId] || null
    });

    const visibleChat = game.chatMessages.filter(
      (m) => m.channel === 'public' || (!player.alive && room.settings.enableSpectatorForDead && m.channel === 'spectator')
    );
    if (visibleChat.length > 0) {
      socket.emit('game:chat_history', { messages: visibleChat });
    }

    for (const item of game.nightActions?.inspectedLog || []) {
      if (item.actorPublicId === player.publicId) {
        socket.emit('game:night_feedback', { message: item.resultText });
      }
    }

    if (game.phase === 'death_action' && game.pendingDeathState?.activeHunter?.publicId === player.publicId) {
      const candidates = room.players.filter((p) => p.alive);
      socket.emit('game:death_prompt', {
        roleId: player.roleId,
        durationMs: Math.max(1000, (game.phaseEndsAt || Date.now()) - Date.now()),
        stepEndsAt: game.phaseEndsAt,
        candidates: candidates.map((c) => ({ publicId: c.publicId, displayName: c.displayName }))
      });
    }

    if (game.phase === 'night' && game.stepRuntime && !game.stepRuntime.completed) {
      const currentStep = game.nightQueue[game.currentNightStepIndex];
      const stepRole = currentStep ? rolesMap.get(currentStep.roleId) : null;
      const isActor = game.stepRuntime.actorPublicIds.has(player.publicId);
      const remainingMs = Math.max(1000, game.stepRuntime.stepEndsAt - Date.now());
      if (isActor && stepRole) {
        const actors = getStepActors(room, stepRole, rolesMap);
        const promptData = buildNightPromptForActor(room, stepRole, player, actors, game, rolesMap);
        socket.emit('game:night_step', {
          stepIndex: game.currentNightStepIndex,
          roleId: stepRole.id,
          activeLabel: currentStep.label,
          isYourTurn: true,
          isFakeWait: false,
          durationMs: remainingMs,
          stepEndsAt: game.stepRuntime.stepEndsAt,
          alreadySubmitted: Boolean(game.nightActions.stepSubmitted[player.publicId]),
          ...promptData
        });
      } else if (currentStep) {
        socket.emit('game:night_step', {
          stepIndex: game.currentNightStepIndex,
          activeLabel: currentStep.label,
          isYourTurn: false,
          isFakeWait: true,
          durationMs: remainingMs
        });
      }
    }

    if (['day_discussion', 'day_vote', 'day_revote'].includes(game.phase)) {
      const votedCount = alivePlayers.filter((p) => Boolean(game.dayVotes.ballots[p.publicId])).length;
      socket.emit('game:vote_update', {
        votedCount,
        totalAlive: alivePlayers.length,
        round: game.dayVotes.round,
        result: null
      });
    }

    if (!player.alive && room.settings.enableSpectatorForDead) {
      socket.emit('game:spectator_state', this.buildSpectatorPayload(room));
    }
  }
}

module.exports = {
  GameEngine
};
