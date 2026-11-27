const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

const { createAppServer } = require('../server');

// Bộ đệm sự kiện chống race condition khi server phát nhiều sự kiện cùng một tick
function createInbox(socket, eventNames) {
  const queues = new Map();
  const waiters = new Map();

  for (const name of eventNames) {
    queues.set(name, []);
    waiters.set(name, []);
    socket.on(name, (data) => {
      const wList = waiters.get(name);
      for (let i = 0; i < wList.length; i += 1) {
        const w = wList[i];
        if (!w.predicate || w.predicate(data)) {
          wList.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(data);
          return;
        }
      }
      queues.get(name).push(data);
    });
  }

  function next(name, predicate = null, timeoutMs = 4000) {
    const q = queues.get(name) || [];
    for (let i = 0; i < q.length; i += 1) {
      if (!predicate || predicate(q[i])) {
        const [item] = q.splice(i, 1);
        return Promise.resolve(item);
      }
    }

    const callerErr = new Error(`Timeout chờ sự kiện ${name}`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wList = waiters.get(name) || [];
        const idx = wList.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) wList.splice(idx, 1);
        reject(callerErr);
      }, timeoutMs);

      if (!waiters.has(name)) waiters.set(name, []);
      waiters.get(name).push({ predicate, resolve, reject, timer });
    });
  }

  return { next };
}

function waitForEvent(socket, eventName, predicate = null, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timeout chờ sự kiện ${eventName}`));
    }, timeoutMs);

    function onEvent(data) {
      if (!predicate || predicate(data)) {
        clearTimeout(timer);
        socket.off(eventName, onEvent);
        resolve(data);
      }
    }

    socket.on(eventName, onEvent);
  });
}

const PLAYER_EVENTS = [
  'connect',
  'player:joined',
  'player:name_conflict',
  'player:names_updated',
  'game:your_role',
  'game:phase_changed',
  'game:night_step',
  'game:wolf_sync',
  'game:night_feedback',
  'game:chat_message',
  'game:vote_update',
  'game:spectator_state',
  'game:action_error',
  'game:ended'
];

function createTempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'masoi-m2-'));
  const srcDataDir = path.join(__dirname, '..', 'data');
  for (const file of ['roles.json', 'config.json', 'history.json']) {
    fs.copyFileSync(path.join(srcDataDir, file), path.join(dir, file));
  }
  return dir;
}

async function setupServerAndAdmin() {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir });
  srv.httpServer.once('close', () => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();

  const adminSocket = ioClient(`${baseUrl}/admin`, {
    auth: { adminToken: boot.adminToken },
    reconnection: false
  });
  await waitForEvent(adminSocket, 'connect');
  return { srv, baseUrl, adminSocket, dataDir };
}

test('Kiểm tra mọi ID DOM trong gameViews.js và adminApp.js đều tồn tại trong HTML', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const gameViewsJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'player', 'gameViews.js'), 'utf8');
  const ids = [...gameViewsJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) {
    assert.ok(indexHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong public/index.html`);
  }

  const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'admin.html'), 'utf8');
  const adminAppJs = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'js', 'adminApp.js'), 'utf8');
  const adminIds = [...adminAppJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  for (const id of adminIds) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong admin-ui/admin.html`);
  }
});

test('Chế độ ONLINE (Nickname): kiểm tra trùng tên/nickname khi đổi chế độ ở sảnh và giải quyết trước khi bắt đầu', async () => {
  const { srv, baseUrl, adminSocket } = await setupServerAndAdmin();
  const sockets = [adminSocket];

  try {
    const createWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 4,
      settings: {
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 10,
        voteSeconds: 10,
        phaseTransitionMs: 0
      }
    });
    const created = await createWait;
    const code = created.room.code;

    const metaRes = await fetch(`${baseUrl}/api/room/${code}`);
    assert.equal(metaRes.status, 200);
    const metaJson = await metaRes.json();
    assert.equal(metaJson.meta.mode, 'online');

    const realNames = ['Nguyễn Văn A', 'Trần Thị B', 'Lê Văn C', 'Phạm Thị D'];
    const players = [];
    for (const rn of realNames) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, sessionId: j.sessionId, publicId: j.publicId, realName: rn });
    }

    const switchWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.nameMode === 'nickname');
    adminSocket.emit('admin:update_settings', {
      code,
      nameMode: 'nickname',
      deckConfig: { werewolf: 1, seer: 1, guard: 1, villager: 1 }
    });
    await switchWait;

    const conflictPromises = players.map((p) => p.inbox.next('player:name_conflict'));
    const adminConflictsWait = waitForEvent(adminSocket, 'admin:name_conflicts');
    adminSocket.emit('admin:start_game', { code });

    const conflictsReceived = await Promise.all(conflictPromises);
    const adminConflicts = await adminConflictsWait;
    assert.equal(conflictsReceived.length, 4);
    assert.equal(adminConflicts.conflicts.length, 4);

    // Người 0 thử đặt nickname trùng tên thật (bỏ dấu & bỏ khoảng trắng) -> bị từ chối
    players[0].socket.emit('player:update_names', {
      realName: 'Nguyễn Văn A',
      nickname: 'nguyenvana'
    });
    const badNick = await players[0].inbox.next('player:name_conflict');
    assert.match(badNick.message, /trùng/i);

    // Người 0 đặt nickname "Cáo Bạc" hợp lệ, Người 1 thử đặt "caobac" -> bị từ chối
    players[0].socket.emit('player:update_names', { realName: 'Nguyễn Văn A', nickname: 'Cáo Bạc' });
    await players[0].inbox.next('player:names_updated');

    players[1].socket.emit('player:update_names', { realName: 'Trần Thị B', nickname: 'cao bac' });
    await players[1].inbox.next('player:name_conflict');

    const nicks = ['Sói Đen', 'Thỏ Trắng', 'Cú Đêm'];
    for (let i = 1; i < 4; i += 1) {
      players[i].socket.emit('player:update_names', { realName: realNames[i], nickname: nicks[i - 1] });
      await players[i].inbox.next('player:names_updated');
    }

    adminSocket.emit('admin:start_game', { code });
    await Promise.all(players.map((p) => p.inbox.next('game:your_role')));

    adminSocket.emit('admin:force_end_game', { code });
    const ended = await players[0].inbox.next('game:ended');

    const p0Summary = ended.revealedPlayers.find((p) => p.publicId === players[0].publicId);
    assert.equal(p0Summary.summaryName, 'Cáo Bạc (Nguyễn Văn A)');
    assert.equal(JSON.stringify(ended).includes(players[0].sessionId), false);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
  }
});

test('Chế độ ONLINE đầy đủ: Đêm (Bảo vệ, Sói đồng bộ, Tiên tri, thời gian ngẫu nhiên), Ngày (Chat, Vote, Hòa phiếu revote), Khán giả & Reconnect', async () => {
  const { srv, baseUrl, adminSocket } = await setupServerAndAdmin();
  const sockets = [adminSocket];

  try {
    const createWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 6,
      settings: {
        enableDayChat: true,
        enableSpectatorForDead: true,
        tieRule: 'revote',
        minNightSeconds: 0.12,
        nightSeconds: 3,
        discussionSeconds: 10,
        voteSeconds: 10,
        phaseTransitionMs: 0
      }
    });
    const created = await createWait;
    const code = created.room.code;

    const names = ['An', 'Bình', 'Chi', 'Dũng', 'Em', 'Giang'];
    const players = [];
    for (const name of names) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: name });
      const j = await inbox.next('player:joined');
      players.push({ name, socket: s, inbox, sessionId: j.sessionId, publicId: j.publicId, role: null });
    }

    const deckWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 6);
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 2, guard: 1, seer: 1, villager: 2 }
    });
    await deckWait;

    const tNightStepStart = Date.now();
    adminSocket.emit('admin:start_game', { code });
    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((a, i) => {
      players[i].role = a.role;
    });

    const guard = players.find((p) => p.role.id === 'guard');
    const wolves = players.filter((p) => p.role.id === 'werewolf');
    const seer = players.find((p) => p.role.id === 'seer');
    const villagers = players.filter((p) => p.role.id === 'villager');
    const villager = villagers[0];
    const villager2 = villagers[1];
    assert.equal(wolves.length, 2);
    assert.equal(villagers.length, 2);

    // 1) Lượt Bảo vệ: chỉ Bảo vệ thấy isYourTurn = true, người khác thấy isFakeWait = true
    const guardTurn = await guard.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(guardTurn.actionType, 'protect');
    const wolfFakeTurn = await wolves[0].inbox.next('game:night_step', (s) => s.isFakeWait === true);
    assert.equal(wolfFakeTurn.isYourTurn, false);

    guard.socket.emit('player:night_action', {
      stepRoleId: 'guard',
      action: 'confirm',
      targets: [seer.publicId],
      confirm: true
    });

    // 2) Lượt Ma sói: đồng bộ thời gian thực, phải chờ tối thiểu minNightSeconds (120ms) từ lượt Bảo vệ
    const wolf0Turn = await wolves[0].inbox.next('game:night_step', (s) => s.isYourTurn === true);
    const wolf1Turn = await wolves[1].inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(wolf0Turn.actionType, 'wolf_vote');
    assert.equal(wolf1Turn.extra.wolfTeammates.length, 2);
    assert.ok(Date.now() - tNightStepStart >= 100);

    wolves[0].socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'select',
      targets: [villager.publicId],
      confirm: false
    });
    const synced = await wolves[1].inbox.next('game:wolf_sync');
    assert.equal(synced.votes[wolves[0].publicId], villager.publicId);

    wolves[0].socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [villager.publicId],
      confirm: true
    });
    wolves[1].socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [villager.publicId],
      confirm: true
    });

    // 3) Lượt Tiên tri: soi Sói 0
    const seerTurn = await seer.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(seerTurn.actionType, 'inspect_role');

    seer.socket.emit('player:night_action', {
      stepRoleId: 'seer',
      action: 'confirm',
      targets: [wolves[0].publicId],
      confirm: true
    });
    const seerFeedback = await seer.inbox.next('game:night_feedback');
    assert.equal(seerFeedback.revealed.isWolf, true);

    // 4) Sáng Ngày 1: Dân làng chết -> chỉ người chết nhận game:spectator_state
    let livingGotSpectator = false;
    guard.socket.on('game:spectator_state', () => {
      livingGotSpectator = true;
    });

    const dayPhase = await guard.inbox.next('game:phase_changed', (d) => d.phase === 'day_discussion');
    assert.match(dayPhase.announcement, new RegExp(villager.name));
    assert.equal(dayPhase.alivePlayers.length, 5);
    assert.equal(dayPhase.deadPlayers.length, 1);

    const specState = await villager.inbox.next('game:spectator_state');
    assert.equal(specState.allRoles.length, 6);
    assert.equal(livingGotSpectator, false);

    // Kiểm tra chat: người sống gửi public, người chết gửi KHÔNG vào kênh người sống
    seer.socket.emit('player:send_chat', { text: 'Tôi soi thấy có người khả nghi!' });
    const liveMsg = await guard.inbox.next('game:chat_message');
    assert.equal(liveMsg.message.channel, 'public');

    let livingReceivedDeadChat = false;
    guard.socket.on('game:chat_message', (m) => {
      if (m.message.channel === 'spectator' || m.message.senderPublicId === villager.publicId) {
        livingReceivedDeadChat = true;
      }
    });
    villager.socket.emit('player:send_chat', { text: 'Chết rồi ngồi xem vui quá!' });
    await villager.inbox.next('game:chat_message', (m) => m.message.channel === 'spectator');
    assert.equal(livingReceivedDeadChat, false);

    // Kiểm tra người chơi sống rớt mạng & reconnect giữa ngày
    guard.socket.close();
    const newGuardSocket = ioClient(baseUrl, { reconnection: false });
    sockets.push(newGuardSocket);
    const newGuardInbox = createInbox(newGuardSocket, PLAYER_EVENTS);
    await newGuardInbox.next('connect');
    newGuardSocket.emit('player:join_room', { code, sessionId: guard.sessionId, realName: guard.name });
    const recRole = await newGuardInbox.next('game:your_role');
    const recPhase = await newGuardInbox.next('game:phase_changed');
    assert.equal(recRole.role.id, 'guard');
    assert.equal(recPhase.phase, 'day_discussion');
    guard.socket = newGuardSocket;
    guard.inbox = newGuardInbox;

    // Kiểm tra vote hòa giữa 2 người -> kích hoạt revote
    guard.socket.emit('player:cast_vote', { targetId: wolves[0].publicId });
    const prog = await seer.inbox.next('game:vote_update', (u) => u.votedCount === 1);
    assert.equal(prog.votedCount, 1);
    assert.equal(prog.totalAlive, 5);
    assert.equal(prog.result, null);

    seer.socket.emit('player:cast_vote', { targetId: wolves[0].publicId });
    villager2.socket.emit('player:cast_vote', { targetId: 'skip' });
    wolves[0].socket.emit('player:cast_vote', { targetId: seer.publicId });
    wolves[1].socket.emit('player:cast_vote', { targetId: seer.publicId });

    adminSocket.emit('admin:skip_phase', { code });
    const revotePhase = await seer.inbox.next('game:phase_changed', (d) => d.phase === 'day_revote');
    assert.equal(revotePhase.revoteCandidates.length, 2);

    guard.socket.emit('player:cast_vote', { targetId: wolves[0].publicId });
    seer.socket.emit('player:cast_vote', { targetId: wolves[0].publicId });
    villager2.socket.emit('player:cast_vote', { targetId: wolves[0].publicId });
    wolves[1].socket.emit('player:cast_vote', { targetId: wolves[0].publicId });
    wolves[0].socket.emit('player:cast_vote', { targetId: seer.publicId });

    const finalVoteResult = await seer.inbox.next(
      'game:vote_update',
      (u) => u.result && !u.result.willRevote
    );
    assert.equal(finalVoteResult.result.lynched.publicId, wolves[0].publicId);

    const serialized = JSON.stringify(finalVoteResult);
    for (const p of players) {
      assert.equal(serialized.includes(p.sessionId), false);
    }

    // Đêm 2: Bảo vệ KHÔNG được bảo vệ lại Tiên tri 2 đêm liên tiếp
    const night2Guard = await guard.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(
      night2Guard.options.some((o) => o.publicId === seer.publicId),
      false
    );
    guard.socket.emit('player:night_action', {
      stepRoleId: 'guard',
      action: 'confirm',
      targets: [seer.publicId],
      confirm: true
    });
    const guardReject = await guard.inbox.next('game:action_error');
    assert.match(guardReject.message, /2 đêm liên tiếp/i);

    // Đêm 2: Bảo vệ tự bảo vệ mình, Sói 1 cắn Bảo vệ -> được cứu
    guard.socket.emit('player:night_action', {
      stepRoleId: 'guard',
      action: 'confirm',
      targets: [guard.publicId],
      confirm: true
    });
    await wolves[1].inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolves[1].socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [guard.publicId],
      confirm: true
    });
    await seer.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    seer.socket.emit('player:night_action', {
      stepRoleId: 'seer',
      action: 'confirm',
      targets: [wolves[1].publicId],
      confirm: true
    });

    const day2 = await seer.inbox.next(
      'game:phase_changed',
      (d) => d.phase === 'day_discussion' && d.dayNumber === 2
    );
    assert.match(day2.announcement, /không có ai chết/i);

    // Treo cổ Sói 1 -> hết sói -> Phe Dân làng thắng
    guard.socket.emit('player:cast_vote', { targetId: wolves[1].publicId });
    seer.socket.emit('player:cast_vote', { targetId: wolves[1].publicId });
    villager2.socket.emit('player:cast_vote', { targetId: wolves[1].publicId });
    wolves[1].socket.emit('player:cast_vote', { targetId: 'skip' });
    adminSocket.emit('admin:skip_phase', { code });

    const gameEnded = await seer.inbox.next('game:ended');
    assert.equal(gameEnded.winnerTeam, 'villager');
    assert.equal(gameEnded.revealedPlayers.length, 6);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
  }
});

test('Chế độ ONLINE: hòa với Không vote (no_lynch), voteSeconds=0, tắt khán giả & lượt đêm vai đã chết vẫn giữ thời gian giả', async () => {
  const { srv, baseUrl, adminSocket } = await setupServerAndAdmin();
  const sockets = [adminSocket];

  try {
    const createWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 4,
      settings: {
        enableDayChat: false,
        enableSpectatorForDead: false,
        tieRule: 'no_lynch',
        minNightSeconds: 0.15,
        nightSeconds: 0.8,
        discussionSeconds: 10,
        voteSeconds: 0,
        phaseTransitionMs: 0
      }
    });
    const created = await createWait;
    const code = created.room.code;

    const names = ['P1', 'P2', 'P3', 'P4'];
    const players = [];
    for (const name of names) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: name });
      const j = await inbox.next('player:joined');
      players.push({ name, socket: s, inbox, sessionId: j.sessionId, publicId: j.publicId, role: null });
    }

    const deckWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 4);
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 1, guard: 1, seer: 1, villager: 1 }
    });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((a, i) => {
      players[i].role = a.role;
    });

    const guard = players.find((p) => p.role.id === 'guard');
    const wolf = players.find((p) => p.role.id === 'werewolf');
    const seer = players.find((p) => p.role.id === 'seer');
    const villager = players.find((p) => p.role.id === 'villager');

    // Đêm 1: Bảo vệ bỏ qua, Sói cắn Bảo vệ (Bảo vệ chết!), Tiên tri bỏ qua
    await guard.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    guard.socket.emit('player:night_action', { stepRoleId: 'guard', action: 'skip', targets: ['skip'], confirm: true });

    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [guard.publicId], confirm: true });

    await seer.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    seer.socket.emit('player:night_action', { stepRoleId: 'seer', action: 'skip', targets: ['skip'], confirm: true });

    // Sáng Ngày 1: Bảo vệ chết; vì tắt chế độ khán giả nên Bảo vệ KHÔNG nhận game:spectator_state
    let deadGotSpectator = false;
    guard.socket.on('game:spectator_state', () => {
      deadGotSpectator = true;
    });

    await seer.inbox.next('game:phase_changed', (d) => d.phase === 'day_discussion');

    // Khi tắt chat, gửi chat phải báo lỗi
    guard.socket.emit('player:send_chat', { text: 'test' });
    const chatErr = await guard.inbox.next('game:action_error');
    assert.match(chatErr.message, /tắt chat/i);

    // seer vote wolf (1), villager vote seer (1), wolf không bấm gì (tính là skip = 1) -> hòa 1-1-1!
    seer.socket.emit('player:cast_vote', { targetId: wolf.publicId });
    villager.socket.emit('player:cast_vote', { targetId: seer.publicId });
    await seer.inbox.next('game:vote_update', (u) => u.votedCount === 2);
    adminSocket.emit('admin:skip_phase', { code });

    // Vì voteSeconds = 0 nên skip_phase từ day_discussion -> tally ngay lập tức -> hòa với Không vote -> không ai bị loại!
    const voteRes = await seer.inbox.next('game:vote_update', (u) => Boolean(u.result));
    assert.equal(voteRes.result.isTie, true);
    assert.equal(voteRes.result.lynched, null);
    assert.equal(deadGotSpectator, false);

    // Đêm 2: Bảo vệ đã chết, nhưng vẫn phải có lượt chờ giả tối thiểu minNightSeconds (150ms) trước khi tới Ma sói
    const tNight2Start = Date.now();
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.ok(Date.now() - tNight2Start >= 130);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
  }
});

test('Kiểm tra validate cài đặt Online và đuổi người khi đang resolving_names', async () => {
  const { srv, baseUrl, adminSocket } = await setupServerAndAdmin();
  const sockets = [adminSocket];

  try {
    const createWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 5
    });
    const created = await createWait;
    const code = created.room.code;

    // 1. Không cho minNightSeconds > nightSeconds
    const err1Wait = waitForEvent(adminSocket, 'admin:error');
    adminSocket.emit('admin:update_settings', {
      code,
      settings: { minNightSeconds: 30, nightSeconds: 10 }
    });
    const err1 = await err1Wait;
    assert.match(err1.message, /tối thiểu/i);

    // 2. Không cho discussionSeconds và voteSeconds cùng bằng 0
    const err2Wait = waitForEvent(adminSocket, 'admin:error');
    adminSocket.emit('admin:update_settings', {
      code,
      settings: { discussionSeconds: 0, voteSeconds: 0 }
    });
    const err2 = await err2Wait;
    assert.match(err2.message, /cùng bằng 0/i);

    // 2b. Không cho giá trị âm / NaN
    const err3Wait = waitForEvent(adminSocket, 'admin:error');
    adminSocket.emit('admin:update_settings', {
      code,
      settings: { minNightSeconds: -2, nightSeconds: 10 }
    });
    const err3 = await err3Wait;
    assert.match(err3.message, /không âm/i);

    // 3. Đuổi người cuối cùng đang bị xung đột trong resolving_names -> tự đưa phòng về lobby
    const players = [];
    for (const rn of ['Minh', 'Lan', 'Huy', 'Tú', 'Khánh']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ s, inbox, sessionId: j.sessionId, rn });
    }

    const switchWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.nameMode === 'nickname');
    adminSocket.emit('admin:update_settings', {
      code,
      nameMode: 'nickname',
      deckConfig: { werewolf: 1, seer: 1, guard: 1, villager: 2 }
    });
    await switchWait;

    const resolvingWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.status === 'resolving_names');
    adminSocket.emit('admin:start_game', { code });
    await resolvingWait;

    for (let i = 0; i < 4; i += 1) {
      players[i].s.emit('player:update_names', { realName: players[i].rn, nickname: `BiệtDanh${i}` });
      await players[i].inbox.next('player:names_updated');
    }

    // Người thứ 5 bị kẹt -> Admin đuổi -> phòng tự mở về lobby với 4 người hợp lệ
    const backToLobbyWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.status === 'lobby' && s.room.players.length === 4);
    adminSocket.emit('admin:kick_player', { code, targetSessionId: players[4].sessionId });
    const lobbyState = await backToLobbyWait;
    assert.equal(lobbyState.room.locked, false);
    assert.equal(lobbyState.room.conflicts.length, 0);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
  }
});
