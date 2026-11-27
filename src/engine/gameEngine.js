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
const { cleanDisplayName } = require('../utils/text');

/**
 * Engine điều phối Chế độ 2: ONLINE HOÀN TOÀN.
 * Toàn bộ đồng hồ, trạng thái, lượt gọi và phiếu bầu đều được server kiểm soát tuyệt đối.
 */
class GameEngine {
  constructor({ io, roomManager, loadRoles, broadcastRoomState }) {
    this.io = io;
    this.roomManager = roomManager;
    this.loadRoles = loadRoles;
    this.broadcastRoomState = broadcastRoomState;
    this.roomTimers = new Map(); // roomCode -> Set<Timeout>
  }

  // Đặt hẹn giờ gắn theo phòng để luôn hủy sạch khi kết thúc/reset phòng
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

  // Tạo bộ danh sách người sống/chết công khai (chỉ dùng publicId)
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

  // Kiểm tra điều kiện thắng sau mỗi lượt chết
  checkWinCondition(room) {
    const alive = room.players.filter((p) => p.alive);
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

  // Bắt đầu ván Chế độ ONLINE
  startOnlineGame(room) {
    if (!room) return { ok: false, error: 'Không tìm thấy phòng.' };
    if (room.status !== 'lobby' && room.status !== 'resolving_names') {
      return { ok: false, error: 'Ván chơi đã bắt đầu rồi.' };
    }
    if (room.players.length < 4) {
      return { ok: false, error: 'Chế độ Online cần tối thiểu 4 người chơi trong phòng.' };
    }

    // Kiểm tra trùng tên/nickname lần cuối trước khi khóa phòng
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
      return { ok: false, conflicts, error: 'Có người chơi bị trùng tên hoặc nickname. Hãy đợi họ đổi trước khi bắt đầu.' };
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
      player.roleId = role.id;
      player.initialRoleId = role.id;
      player.currentTeam = role.team;
      player.alive = true;
      player.deathInfo = null;
      player.nameConflictMessage = null;
      player.statuses = {
        lastProtectedTargetId: null,
        loverId: null,
        turnedWolf: false,
        witchSaveLeft: role.actionParams?.saveUses ?? 1,
        witchKillLeft: role.actionParams?.killUses ?? 1,
        masterId: null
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
      dayVotes: { round: 1, candidates: null, ballots: {} },
      chatMessages: [],
      timeline: [],
      winner: null,
      lastAnnouncement: 'Màn đêm buông xuống... Mọi người hãy nhắm mắt lại.'
    };

    // Gửi vai riêng tư tới từng người chơi (Ma sói biết đồng đội Ma sói của mình)
    const wolfList = room.players
      .filter((p) => p.currentTeam === 'werewolf')
      .map((w) => ({ publicId: w.publicId, displayName: w.displayName }));

    for (const player of room.players) {
      const role = rolesMap.get(player.roleId);
      this.io.to(`player:${player.sessionId}`).emit('game:your_role', {
        role: {
          id: role.id,
          name: role.name,
          emoji: role.emoji,
          team: role.team,
          description: role.description
        },
        wolfTeammates: player.currentTeam === 'werewolf' ? wolfList : null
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
      protectedTargetId: null,
      protectActorId: null,
      inspectedLog: [],
      witchSaved: false,
      witchKillTargetId: null,
      customSelections: [],
      stepSubmitted: {}
    };
  }

  emitPhaseChanged(room, extra = {}) {
    const game = room.currentGame;
    if (!game) return;
    const { alivePlayers, deadPlayers } = this.getPublicLists(room);

    this.io.to(`room:${room.code}`).emit('game:phase_changed', {
      phase: game.phase,
      dayNumber: game.dayNumber,
      phaseEndsAt: game.phaseEndsAt,
      announcement: game.lastAnnouncement,
      alivePlayers,
      deadPlayers,
      enableDayChat: Boolean(room.settings.enableDayChat),
      enableSpectatorForDead: Boolean(room.settings.enableSpectatorForDead),
      voteRound: game.dayVotes?.round || 1,
      revoteCandidates: game.dayVotes?.candidates || null,
      ...extra
    });
  }

  // Bắt đầu pha Đêm
  beginNight(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    const roles = this.loadRoles();
    const rolesMap = new Map(roles.map((r) => [r.id, r]));

    game.phase = 'night';
    game.nightQueue = buildNightQueue(room, rolesMap, game.dayNumber);
    game.currentNightStepIndex = -1;
    game.nightActions = this.resetNightActions();
    game.lastAnnouncement = `Đêm thứ ${game.dayNumber} bắt đầu... Cả làng đi ngủ.`;
    game.phaseEndsAt = null;

    this.emitPhaseChanged(room);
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
    const actors = getStepActors(room, stepRole);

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

    // Gửi màn hình hành động riêng cho từng người chơi thuộc vai này; người khác nhận màn chờ giả
    for (const player of room.players) {
      const isActor = actors.some((a) => a.publicId === player.publicId);
      if (isActor) {
        const promptData = buildNightPromptForActor(room, stepRole, player, actors, game);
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
    const actors = getStepActors(room, stepRole);

    const res = submitNightAction({
      room,
      game,
      stepRole,
      actor: player,
      actors,
      action,
      targets,
      confirm,
      rolesMap
    });

    if (!res.ok) return res;

    if (res.wolfSync) {
      const wolfVotes = buildPublicWolfVotes(room, game);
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

  finishNight(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    game.stepRuntime = null;

    const { announcement } = resolveNightOutcomes(room, game);
    game.lastAnnouncement = announcement;

    this.broadcastSpectatorState(room);

    const winner = this.checkWinCondition(room);
    if (winner) {
      this.endGame(room, winner);
      return;
    }

    this.beginDayDiscussion(room);
  }

  beginDayDiscussion(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    game.dayVotes = { round: 1, candidates: null, ballots: {} };

    const discussionSec = Math.max(0, Number(room.settings.discussionSeconds ?? 120));
    if (discussionSec === 0) {
      this.beginDayVote(room);
      return;
    }

    const discussionMs = discussionSec * 1000;
    game.phase = 'day_discussion';
    game.phaseEndsAt = Date.now() + discussionMs;

    this.emitPhaseChanged(room);
    this.emitVoteProgress(room);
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
    this.emitVoteProgress(room);
    this.broadcastRoomState(room.code);

    // Nếu mọi người sống đã bỏ phiếu xong từ lúc thảo luận -> tổng kết ngay
    const aliveCount = room.players.filter((p) => p.alive).length;
    if (Object.keys(game.dayVotes.ballots).length >= aliveCount) {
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
    if (!['day_discussion', 'day_vote', 'day_revote'].includes(game.phase)) {
      return { ok: false, error: 'Hiện chưa tới lúc bỏ phiếu.' };
    }

    if (targetPublicId !== 'skip') {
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

    // Trong pha vote hoặc bỏ phiếu lại, nếu tất cả người sống đã chọn -> đếm phiếu ngay
    if (game.phase === 'day_vote' || game.phase === 'day_revote') {
      const aliveCount = room.players.filter((p) => p.alive).length;
      if (Object.keys(game.dayVotes.ballots).length >= aliveCount) {
        this.tallyDayVotes(room);
      }
    }

    return { ok: true };
  }

  emitVoteProgress(room) {
    const game = room.currentGame;
    if (!game) return;
    const alivePlayers = room.players.filter((p) => p.alive);
    const votedCount = alivePlayers.filter((p) => Boolean(game.dayVotes.ballots[p.publicId])).length;

    // Trong lúc đang vote chỉ gửi tiến độ x/y, tuyệt đối không gửi ai vote ai
    this.io.to(`room:${room.code}`).emit('game:vote_update', {
      votedCount,
      totalAlive: alivePlayers.length,
      round: game.dayVotes.round,
      result: null
    });
  }

  tallyDayVotes(room) {
    const game = room.currentGame;
    if (!game || room.status !== 'playing') return;

    this.clearRoomTimers(room.code);
    const alivePlayers = room.players.filter((p) => p.alive);
    const playersByPub = new Map(room.players.map((p) => [p.publicId, p]));

    const counts = { skip: 0 };
    if (game.phase === 'day_revote' && Array.isArray(game.dayVotes.candidates)) {
      for (const cid of game.dayVotes.candidates) counts[cid] = 0;
    } else {
      for (const p of alivePlayers) counts[p.publicId] = 0;
    }

    const ballotDetails = [];
    for (const voter of alivePlayers) {
      const choice = game.dayVotes.ballots[voter.publicId] || 'skip';
      counts[choice] = (counts[choice] || 0) + 1;
      const targetPlayer = choice === 'skip' ? null : playersByPub.get(choice);
      ballotDetails.push({
        voterPublicId: voter.publicId,
        voterName: voter.displayName,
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

    // Xử lý hòa phiếu (hòa giữa người với người hoặc hòa với 'skip')
    const tieRule = room.settings.tieRule || 'no_lynch';
    if (topChoices.length > 1 && tieRule === 'revote' && game.dayVotes.round === 1) {
      const tiedPlayers = topChoices.filter((c) => c !== 'skip');
      if (tiedPlayers.length > 0) {
        const revoteSec = Math.max(10, Number(room.settings.voteSeconds ?? 45) || 30);
        const revoteMs = revoteSec * 1000;

        this.io.to(`room:${room.code}`).emit('game:vote_update', {
          votedCount: alivePlayers.length,
          totalAlive: alivePlayers.length,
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
        this.emitVoteProgress(room);
        this.broadcastRoomState(room.code);

        this.scheduleTimer(room.code, () => this.tallyDayVotes(room), revoteMs);
        return;
      }
    }

    let lynched = null;
    let resultMessage = '';

    if (topChoices.length === 1 && topChoices[0] !== 'skip') {
      const victim = playersByPub.get(topChoices[0]);
      if (victim) {
        victim.alive = false;
        victim.deathInfo = {
          cycle: `Ngày ${game.dayNumber}`,
          reason: 'lynched'
        };
        lynched = { publicId: victim.publicId, displayName: victim.displayName };
        resultMessage = `${victim.displayName} bị treo cổ với ${maxVotes} phiếu!`;
      }
    } else if (topChoices.length === 1 && topChoices[0] === 'skip') {
      resultMessage = `Phiếu "Không vote" cao nhất (${maxVotes} phiếu) — không ai bị loại hôm nay.`;
    } else {
      resultMessage = 'Hòa phiếu — theo luật phòng, không ai bị loại hôm nay.';
    }

    game.timeline.push({
      cycle: `Ngày ${game.dayNumber}`,
      type: 'day_vote',
      events: [resultMessage],
      deaths: lynched ? [{ ...lynched, reason: 'Bị treo cổ' }] : [],
      ballotDetails
    });

    game.lastAnnouncement = resultMessage;

    this.io.to(`room:${room.code}`).emit('game:vote_update', {
      votedCount: alivePlayers.length,
      totalAlive: alivePlayers.length,
      round: game.dayVotes.round,
      result: {
        isTie: topChoices.length > 1,
        willRevote: false,
        lynched,
        counts,
        ballotDetails,
        message: resultMessage
      }
    });

    this.broadcastSpectatorState(room);
    this.broadcastRoomState(room.code);

    const winner = this.checkWinCondition(room);
    if (winner) {
      this.endGame(room, winner);
      return;
    }

    // Chuyển sang đêm tiếp theo (nghỉ ngắn 2.5s hoặc 0 nếu test nhanh)
    const transitionMs = Number(room.settings.phaseTransitionMs ?? 2500);
    const nextNight = () => {
      if (!room.currentGame || room.status !== 'playing') return;
      game.dayNumber += 1;
      this.beginNight(room);
    };

    if (transitionMs <= 0) {
      nextNight();
    } else {
      this.scheduleTimer(room.code, nextNight, transitionMs);
    }
  }

  // Cho phép Admin tua qua pha thảo luận/vote hiện tại (hữu ích khi cả phòng đã bàn xong)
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
    return { ok: false, error: 'Không thể qua pha lúc này.' };
  }

  // Xử lý chat ban ngày (kênh người sống vs kênh khán giả cho người đã chết)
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

    // Người đã chết: KHÔNG được chat vào kênh người sống!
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
      const wolfVotes = Object.entries(game.nightActions.wolfVotes || {}).map(
        ([wId, tId]) => `${byPub.get(wId) || '?'} chọn ${tId === 'skip' ? 'Không cắn' : byPub.get(tId) || '?'}`
      );
      if (wolfVotes.length > 0) nightLog.push(`Ma sói: ${wolfVotes.join('; ')}`);
      if (game.nightActions.protectedTargetId) {
        nightLog.push(`Bảo vệ che chở: ${byPub.get(game.nightActions.protectedTargetId) || '?'}`);
      }
      for (const item of game.nightActions.inspectedLog || []) {
        nightLog.push(`Tiên tri: ${item.resultText}`);
      }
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

  // Kết thúc ván (bình thường hoặc khẩn cấp bởi Admin)
  endGame(room, winner, forcedByAdmin = false) {
    const game = room.currentGame;
    if (!game) return;

    this.clearRoomTimers(room.code);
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
      const won = !forcedByAdmin && winner && p.currentTeam === winner.winnerTeam;
      return {
        publicId: p.publicId,
        displayName: p.displayName,
        realName: p.realName,
        nickname: p.nickname,
        summaryName,
        role: role
          ? { id: role.id, name: role.name, emoji: role.emoji, team: p.currentTeam }
          : null,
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

  // Gửi lại đầy đủ trạng thái hiện tại cho một người chơi vừa reconnect giữa ván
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
        player.currentTeam === 'werewolf'
          ? room.players
              .filter((p) => p.currentTeam === 'werewolf')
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

    if (room.status === 'ended') {
      const revealedPlayers = room.players.map((p) => {
        const r = rolesMap.get(p.roleId);
        return {
          publicId: p.publicId,
          displayName: p.displayName,
          realName: p.realName,
          nickname: p.nickname,
          summaryName: p.nickname ? `${p.nickname} (${p.realName})` : p.realName,
          role: r ? { id: r.id, name: r.name, emoji: r.emoji, team: p.currentTeam } : null,
          alive: p.alive,
          deathInfo: p.deathInfo,
          won: Boolean(game.winner && game.winner.winnerTeam !== 'aborted' && p.currentTeam === game.winner.winnerTeam)
        };
      });
      socket.emit('game:ended', {
        winnerTeam: game.winner?.winnerTeam || 'aborted',
        winnerLabel: game.winner?.winnerLabel || 'Ván đã kết thúc',
        revealedPlayers,
        timeline: game.timeline
      });
      return;
    }

    const { alivePlayers, deadPlayers } = this.getPublicLists(room);
    socket.emit('game:phase_changed', {
      phase: game.phase,
      dayNumber: game.dayNumber,
      phaseEndsAt: game.phaseEndsAt,
      announcement: game.lastAnnouncement,
      alivePlayers,
      deadPlayers,
      enableDayChat: Boolean(room.settings.enableDayChat),
      enableSpectatorForDead: Boolean(room.settings.enableSpectatorForDead),
      voteRound: game.dayVotes?.round || 1,
      revoteCandidates: game.dayVotes?.candidates || null,
      myVote: game.dayVotes?.ballots?.[player.publicId] || null
    });

    // Khôi phục lịch sử chat được phép xem
    const visibleChat = game.chatMessages.filter(
      (m) => m.channel === 'public' || (!player.alive && room.settings.enableSpectatorForDead && m.channel === 'spectator')
    );
    if (visibleChat.length > 0) {
      socket.emit('game:chat_history', { messages: visibleChat });
    }

    // Khôi phục kết quả soi ban đêm cho chính người chơi đó nếu vừa refresh
    for (const item of game.nightActions?.inspectedLog || []) {
      if (item.actorPublicId === player.publicId) {
        socket.emit('game:night_feedback', { message: item.resultText });
      }
    }

    if (game.phase === 'night' && game.stepRuntime && !game.stepRuntime.completed) {
      const currentStep = game.nightQueue[game.currentNightStepIndex];
      const stepRole = currentStep ? rolesMap.get(currentStep.roleId) : null;
      const isActor = game.stepRuntime.actorPublicIds.has(player.publicId);
      const remainingMs = Math.max(1000, game.stepRuntime.stepEndsAt - Date.now());
      if (isActor && stepRole) {
        const actors = getStepActors(room, stepRole);
        const promptData = buildNightPromptForActor(room, stepRole, player, actors, game);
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
