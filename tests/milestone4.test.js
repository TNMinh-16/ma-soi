const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

const { createAppServer } = require('../server');
const { buildStatsSummary } = require('../src/state/statsManager');

function createTempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'masoi-m4-'));
  const srcDataDir = path.join(__dirname, '..', 'data');
  for (const file of ['roles.json', 'config.json', 'history.json']) {
    fs.copyFileSync(path.join(srcDataDir, file), path.join(dir, file));
  }
  return dir;
}

function createInbox(socket, eventNames) {
  const log = [];
  const queues = new Map();
  const waiters = new Map();

  for (const name of eventNames) {
    queues.set(name, []);
    waiters.set(name, []);
    socket.on(name, (data) => {
      log.push({ ev: name, data });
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

  return { log, next };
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
  'game:your_role',
  'game:phase_changed',
  'game:night_step',
  'game:tts_speak',
  'game:ended',
  'game:action_error',
  'game:chat_message',
  'game:my_vote_ack',
  'game:reset_to_lobby'
];

async function setupServerWithTempDir() {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir });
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

test('Kiểm tra DOM Mốc 4 (âm thanh, nền trời, thống kê) và tài liệu README.md', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const playerAppJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'player', 'playerApp.js'), 'utf8');
  const gameViewsJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'player', 'gameViews.js'), 'utf8');

  for (const jsContent of [playerAppJs, gameViewsJs]) {
    const ids = [...jsContent.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
    for (const id of ids) {
      assert.ok(indexHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong public/index.html`);
    }
  }
  assert.ok(indexHtml.includes('/js/common/audio.js'), 'Thiếu script audio.js trong public/index.html');

  const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'admin.html'), 'utf8');
  const adminAppJs = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'js', 'adminApp.js'), 'utf8');
  const statsViewJs = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'js', 'statsView.js'), 'utf8');

  for (const jsContent of [adminAppJs, statsViewJs]) {
    const ids = [...jsContent.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
    for (const id of ids) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong admin-ui/admin.html`);
    }
  }
  assert.ok(adminHtml.includes('/js/common/audio.js'), 'Thiếu script audio.js trong admin.html');
  assert.ok(adminHtml.includes('/admin/js/statsView.js'), 'Thiếu script statsView.js trong admin.html');

  const baseCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'base.css'), 'utf8');
  assert.ok(baseCss.includes('.theme-day'), 'Thiếu CSS .theme-day');
  assert.ok(baseCss.includes('.theme-night'), 'Thiếu CSS .theme-night');
  assert.ok(baseCss.includes('.tts-subtitle-banner'), 'Thiếu CSS phụ đề .tts-subtitle-banner');
  assert.ok(baseCss.includes('white-space: pre-line'), 'Thiếu white-space: pre-line cho phụ đề nhiều dòng');

  const audioJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'common', 'audio.js'), 'utf8');
  assert.ok(audioJs.includes("ctx.state === 'running'"), 'Audio phải kiểm tra ctx.state === running để tránh kẹt âm thanh');
  assert.ok(audioJs.includes('recentSubtitleLines'), 'Phụ đề phải giữ được câu nối tiếp trong cùng đợt chuyển pha');

  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.match(readme, /npm install/);
  assert.match(readme, /npm start/);
  assert.match(readme, /ipconfig/i);
  assert.match(readme, /hotspot/i);
  assert.match(readme, /cloudflared/i);
});

test('statsManager: tổng hợp chính xác theo tên thật (gom nickname khác nhau), phe và lá bài', () => {
  const sampleRoles = [
    { id: 'villager', name: 'Dân làng', emoji: '🧑‍🌾', team: 'villager' },
    { id: 'werewolf', name: 'Ma sói', emoji: '🐺', team: 'werewolf' }
  ];
  const sampleGames = [
    {
      id: 'g1',
      winnerTeam: 'villager',
      players: [
        { realName: 'Nguyễn Văn A', nickname: 'Cáo Đỏ', finalRoleId: 'villager', roleName: 'Dân làng', team: 'villager', alive: true, won: true },
        { realName: 'Trần Thị B', nickname: 'Thỏ Con', finalRoleId: 'werewolf', roleName: 'Ma sói', team: 'werewolf', alive: false, won: false }
      ]
    },
    {
      id: 'g2',
      winnerTeam: 'werewolf',
      players: [
        { realName: '  nguyễn văn a ', nickname: 'Sói Già', finalRoleId: 'werewolf', roleName: 'Ma sói', team: 'werewolf', alive: true, won: true },
        { realName: 'Trần Thị B', nickname: 'Gà Mơ', finalRoleId: 'villager', roleName: 'Dân làng', team: 'villager', alive: false, won: false }
      ]
    }
  ];

  const summary = buildStatsSummary(sampleGames, sampleRoles);
  assert.equal(summary.totalGames, 2);

  const playerA = summary.byPlayer.find((p) => p.realName === 'Nguyễn Văn A');
  assert.ok(playerA);
  assert.equal(playerA.gamesPlayed, 2);
  assert.equal(playerA.wins, 2);
  assert.equal(playerA.losses, 0);
  assert.equal(playerA.winRate, 100);

  const playerB = summary.byPlayer.find((p) => p.realName === 'Trần Thị B');
  assert.ok(playerB);
  assert.equal(playerB.wins, 0);
  assert.equal(playerB.losses, 2);

  const wolfTeam = summary.byTeam.find((t) => t.team === 'werewolf');
  assert.equal(wolfTeam.gamesWon, 1);
  assert.equal(wolfTeam.winRate, 50);

  const wolfRole = summary.byRole.find((r) => r.roleId === 'werewolf');
  assert.equal(wolfRole.gamesPlayed, 2);
  assert.equal(wolfRole.wins, 1);
});

test('Giọng đọc TTS (voiceMode = admin vs players) + lưu history.json + tự cập nhật thống kê (trừ ván dừng khẩn cấp)', async () => {
  const { srv, baseUrl, adminSocket, dataDir } = await setupServerWithTempDir();
  const sockets = [adminSocket];

  try {
    const adminTtsEvents = [];
    adminSocket.on('admin:tts_speak', (ev) => adminTtsEvents.push(ev));

    // Kiểm tra sự kiện admin:get_stats ban đầu (0 ván)
    const initialStatsWait = waitForEvent(adminSocket, 'admin:stats_data');
    adminSocket.emit('admin:get_stats');
    const initialStats = await initialStatsWait;
    assert.equal(initialStats.totalGames, 0);

    // Tạo phòng voiceMode = 'admin', nickname mode
    const createWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'nickname',
      maxPlayers: 4,
      settings: {
        voiceMode: 'admin',
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 0,
        voteSeconds: 10,
        phaseTransitionMs: 0
      }
    });
    const created = await createWait;
    const code = created.room.code;

    const players = [];
    for (const [rn, nick] of [
      ['Minh Anh', 'Cáo Bạc'],
      ['Hoàng Nam', 'Gấu Đen'],
      ['Thu Hà', 'Thỏ Trắng'],
      ['Tuấn Kiệt', 'Sói Đêm']
    ]) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn, nickname: nick });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn, nick });
    }

    const deckWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.players.length === 4 && s.room.deckConfig?.villager === 3 && s.room.deckConfig?.werewolf === 1
    );
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 1, villager: 3 }
    });
    await deckWait;

    const playerTtsReceived = [];
    players.forEach((p) => {
      p.socket.on('game:tts_speak', (ev) => playerTtsReceived.push(ev));
    });

    const statsAfterWinWait = waitForEvent(adminSocket, 'admin:stats_data', (d) => d.totalGames === 1, 8000);
    adminSocket.emit('admin:start_game', { code });

    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((r, idx) => {
      players[idx].role = r.role;
    });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const villagers = players.filter((p) => p.role.id === 'villager');

    // Đêm 1: Ma sói chọn 1 dân làng -> chờ TTS gửi về Admin
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [villagers[0].publicId],
      confirm: true
    });

    // Sáng ra còn 2 dân + 1 sói -> bỏ phiếu treo cổ Ma sói
    await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'day_vote');
    villagers[1].socket.emit('player:cast_vote', { targetId: wolf.publicId });
    villagers[2].socket.emit('player:cast_vote', { targetId: wolf.publicId });
    wolf.socket.emit('player:cast_vote', { targetId: 'skip' });

    const ended = await villagers[1].inbox.next('game:ended');
    assert.equal(ended.winnerTeam, 'villager');

    // Kiểm tra Admin nhận được TTS, còn người chơi không nhận khi voiceMode = 'admin'
    assert.ok(adminTtsEvents.some((e) => e.text.includes('Đêm thứ 1 bắt đầu')));
    assert.ok(adminTtsEvents.some((e) => e.text.includes('Mời Ma sói thức dậy')));
    assert.ok(adminTtsEvents.some((e) => e.text.includes('Dân làng')));
    assert.equal(playerTtsReceived.length, 0);

    // Kiểm tra history.json và admin:stats_data đã lưu ván vừa rồi với tên thật
    const statsData = await statsAfterWinWait;
    assert.equal(statsData.totalGames, 1);
    assert.equal(statsData.byPlayer.length, 4);
    assert.ok(statsData.byPlayer.some((p) => p.realName === 'Minh Anh'));
    const rawHist = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(rawHist.games.length, 1);
    assert.ok(rawHist.games[0].players.some((p) => p.summaryName === 'Cáo Bạc (Minh Anh)'));

    // Reset về sảnh, đổi sang voiceMode = 'players', chơi và force_end_game (không được lưu vào history)
    const resetWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.status === 'lobby');
    adminSocket.emit('admin:reset_to_lobby', { code });
    await resetWait;

    const updWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.settings.voiceMode === 'players'
    );
    adminSocket.emit('admin:update_settings', {
      code,
      settings: { voiceMode: 'players' }
    });
    await updWait;

    adminTtsEvents.length = 0;
    adminSocket.emit('admin:start_game', { code });

    // Người chơi phải nhận được game:tts_speak, còn Admin thì không
    const playerSpeech = await villagers[0].inbox.next('game:tts_speak');
    assert.ok(playerSpeech.text.includes('Đêm thứ 1 bắt đầu'));
    assert.equal(adminTtsEvents.length, 0);

    // Chủ phòng kết thúc khẩn cấp -> history.json vẫn giữ nguyên 1 ván
    const endWait = villagers[0].inbox.next('game:ended', (e) => e.forcedByAdmin === true);
    adminSocket.emit('admin:force_end_game', { code });
    const forced = await endWait;
    assert.equal(forced.forcedByAdmin, true);

    const rawHistAfterAbort = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
    assert.equal(rawHistAfterAbort.games.length, 1);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
test('Thợ săn bị treo cổ ban ngày bắn kéo theo người khác sẽ đọc thông báo TTS kết quả trước khi qua đêm', async () => {
  const { srv, baseUrl, adminSocket, dataDir } = await setupServerWithTempDir();
  const sockets = [adminSocket];

  try {
    const adminTts = [];
    adminSocket.on('admin:tts_speak', (ev) => adminTts.push(ev));

    const createWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 5,
      settings: {
        voiceMode: 'admin',
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 0,
        voteSeconds: 10,
        phaseTransitionMs: 0
      }
    });
    const created = await createWait;
    const code = created.room.code;

    const players = [];
    for (const rn of ['An', 'Bình', 'Châu', 'Dũng', 'Em']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    const deckWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.players.length === 5 && s.room.deckConfig?.hunter === 1
    );
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 1, hunter: 1, villager: 3 }
    });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((r, idx) => {
      players[idx].role = r.role;
    });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const hunter = players.find((p) => p.role.id === 'hunter');
    const villagers = players.filter((p) => p.role.id === 'villager');

    // Đêm 1: Ma sói chọn không giết ai -> Sáng Ngày 1 cả 5 sống -> treo cổ Thợ săn
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });

    await villagers[0].inbox.next('game:phase_changed', (p) => p.phase === 'day_vote');
    villagers[0].socket.emit('player:cast_vote', { targetId: hunter.publicId });
    villagers[1].socket.emit('player:cast_vote', { targetId: hunter.publicId });
    villagers[2].socket.emit('player:cast_vote', { targetId: hunter.publicId });
    wolf.socket.emit('player:cast_vote', { targetId: hunter.publicId });
    hunter.socket.emit('player:cast_vote', { targetId: 'skip' });

    // Chờ Thợ săn vào death_action rồi bắn villagers[0] (vẫn còn Ma sói + villagers[1] nên chưa hết ván)
    await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'death_action');
    hunter.socket.emit('player:death_action', { targetId: villagers[0].publicId });

    // Phải qua Đêm 2 và phát TTS thông báo người bị Thợ săn bắn kéo theo
    await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'night' && p.dayNumber === 2);
    assert.ok(adminTts.some((e) => e.text.includes('Kéo theo') && e.text.includes(villagers[0].rn)));
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('An toàn payload Socket.IO: null, số, chuỗi, mảng, {} và object lồng sâu trên mọi sự kiện không làm sập server', async () => {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  try {
    const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();
    const adminSocket = ioClient(`${baseUrl}/admin`, { auth: { adminToken: boot.adminToken }, reconnection: false });
    sockets.push(adminSocket);
    await waitForEvent(adminSocket, 'connect');

    const anonPlayer = ioClient(baseUrl, { reconnection: false });
    sockets.push(anonPlayer);
    await waitForEvent(anonPlayer, 'connect');

    let deepObj = { leaf: 'ok' };
    for (let i = 0; i < 15; i += 1) {
      deepObj = { nested: deepObj };
    }
    const weirdPayloads = [null, 1, 'x', [], {}, deepObj];

    const playerEvents = [
      'player:check_room',
      'player:join_room',
      'player:update_names',
      'player:night_action',
      'player:death_action',
      'player:send_chat',
      'player:cast_vote',
      'player:leave_room'
    ];
    const adminEvents = [
      'admin:create_room',
      'admin:set_qr_base_url',
      'admin:update_settings',
      'admin:suggest_deck',
      'admin:kick_player',
      'admin:toggle_lock',
      'admin:start_game',
      'admin:skip_phase',
      'admin:force_end_game',
      'admin:toggle_narrator_reveal',
      'admin:reset_to_lobby',
      'admin:roles_crud',
      'admin:get_stats'
    ];

    for (const ev of playerEvents) {
      for (const bad of weirdPayloads) {
        anonPlayer.emit(ev, bad);
      }
    }
    for (const ev of adminEvents) {
      for (const bad of weirdPayloads) {
        adminSocket.emit(ev, bad);
      }
    }

    // Kiểm tra chuỗi quá dài bị từ chối gọn
    anonPlayer.emit('player:join_room', { code: 'ABCDE', realName: 'A'.repeat(200) });
    const joinErr = await waitForEvent(anonPlayer, 'player:join_error');
    assert.ok(joinErr.message);

    // Sau toàn bộ payload dị dạng, server vẫn sống và xử lý bình thường
    await new Promise((r) => setTimeout(r, 150));
    const roomCreatedWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room?.mode === 'deal' && s.room?.maxPlayers === 5
    );
    adminSocket.emit('admin:create_room', { mode: 'deal', maxPlayers: 5 });
    const created = await roomCreatedWait;

    const metaWait = waitForEvent(anonPlayer, 'player:room_meta', (m) => m.meta?.code === created.room.code);
    anonPlayer.emit('player:check_room', { code: created.room.code });
    const meta = await metaWait;
    assert.equal(meta.meta.code, created.room.code);

    const joinedWait = waitForEvent(anonPlayer, 'player:joined');
    anonPlayer.emit('player:join_room', { code: created.room.code, realName: 'Bình An' });
    const joined = await joinedWait;
    assert.equal(joined.roomSnapshot.code, created.room.code);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Giới hạn tốc độ (rate limit) cho chat, vote và hành động đêm + tùy chọn allowSelfVote', async () => {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  try {
    const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();
    const adminSocket = ioClient(`${baseUrl}/admin`, { auth: { adminToken: boot.adminToken }, reconnection: false });
    sockets.push(adminSocket);
    await waitForEvent(adminSocket, 'connect');

    const createWait = waitForEvent(adminSocket, 'admin:room_state', (s) => Boolean(s.room?.code));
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
    assert.equal(created.room.settings.allowSelfVote, false);

    const players = [];
    for (const rn of ['An', 'Bình', 'Châu', 'Dũng']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      assert.equal(j.roomSnapshot.settings.allowSelfVote, false);
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    const deckWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.players.length === 4 && s.room.deckConfig?.werewolf === 1 && s.room.deckConfig?.villager === 3
    );
    adminSocket.emit('admin:update_settings', { code, deckConfig: { werewolf: 1, villager: 3 } });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((r, idx) => { players[idx].role = r.role; });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const villagers = players.filter((p) => p.role.id === 'villager');

    // Rate limit player:night_action (> 5 lệnh/giây)
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    for (let i = 0; i < 6; i += 1) {
      villagers[0].socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });
    }
    const nightRateErr = await villagers[0].inbox.next('game:action_error', (e) => e.message.includes('Bạn gửi quá nhanh'));
    assert.ok(nightRateErr.message.includes('Bạn gửi quá nhanh'));

    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });

    // Sáng Ngày 1: kiểm tra allowSelfVote = false chặn tự vote + rate limit 60 tin chat + rate limit vote
    const disc = await villagers[0].inbox.next('game:phase_changed', (p) => p.phase === 'day_discussion');
    assert.equal(disc.allowSelfVote, false);

    villagers[0].socket.emit('player:cast_vote', { targetId: villagers[0].publicId });
    const selfVoteErr = await villagers[0].inbox.next('game:action_error', (e) => e.message.includes('tự vote'));
    assert.ok(selfVoteErr.message.includes('tự vote'));

    // Spam 60 tin chat liên tiếp -> chỉ 1 tin được phát (max 1 tin/700ms) và nhận game:action_error "Bạn gửi quá nhanh"
    for (let i = 0; i < 60; i += 1) {
      villagers[1].socket.emit('player:send_chat', { text: `Spam ${i}` });
    }
    const chatErr = await villagers[1].inbox.next('game:action_error', (e) => e.message.includes('Bạn gửi quá nhanh'));
    assert.ok(chatErr.message.includes('Bạn gửi quá nhanh'));
    await new Promise((r) => setTimeout(r, 150));
    const broadcastedChats = villagers[0].inbox.log.filter((e) => e.ev === 'game:chat_message');
    assert.equal(broadcastedChats.length, 1);

    // Rate limit player:cast_vote (> 5 lệnh/giây)
    for (let i = 0; i < 6; i += 1) {
      villagers[2].socket.emit('player:cast_vote', { targetId: 'skip' });
    }
    const voteRateErr = await villagers[2].inbox.next('game:action_error', (e) => e.message.includes('Bạn gửi quá nhanh'));
    assert.ok(voteRateErr.message.includes('Bạn gửi quá nhanh'));

    // Reset về sảnh, bật allowSelfVote = true -> cho phép tự vote ở ván sau
    const resetW = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.status === 'lobby');
    adminSocket.emit('admin:reset_to_lobby', { code });
    await resetW;
    await Promise.all(players.map((p) => p.inbox.next('game:reset_to_lobby')));

    const allowWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.settings.allowSelfVote === true);
    adminSocket.emit('admin:update_settings', { code, settings: { allowSelfVote: true } });
    await allowWait;

    adminSocket.emit('admin:start_game', { code });
    const assigned2 = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned2.forEach((r, idx) => { players[idx].role = r.role; });
    const wolf2 = players.find((p) => p.role.id === 'werewolf');
    await wolf2.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    const disc2Wait = waitForEvent(players[0].socket, 'game:phase_changed', (p) => p.phase === 'day_discussion');
    wolf2.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });

    const disc2 = await disc2Wait;
    assert.equal(disc2.allowSelfVote, true);

    players[0].socket.emit('player:cast_vote', { targetId: players[0].publicId });
    const ackSelf = await players[0].inbox.next('game:my_vote_ack');
    assert.equal(ackSelf.targetId, players[0].publicId);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Hồi quy: Không treo cổ 2 người trong 1 ngày và mục tiêu Thợ săn không hợp lệ không làm kẹt pha', async () => {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  try {
    const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();
    const adminSocket = ioClient(`${baseUrl}/admin`, { auth: { adminToken: boot.adminToken }, reconnection: false });
    sockets.push(adminSocket);
    await waitForEvent(adminSocket, 'connect');

    const createWait = waitForEvent(adminSocket, 'admin:room_state', (s) => Boolean(s.room?.code));
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 6,
      settings: {
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 0,
        voteSeconds: 10,
        deathActionSeconds: 10,
        phaseTransitionMs: 400
      }
    });
    const created = await createWait;
    const code = created.room.code;

    const players = [];
    for (const rn of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    const deckWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.players.length === 6 && s.room.deckConfig?.hunter === 1
    );
    adminSocket.emit('admin:update_settings', { code, deckConfig: { werewolf: 1, hunter: 1, villager: 4 } });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((r, idx) => { players[idx].role = r.role; });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const hunter = players.find((p) => p.role.id === 'hunter');
    const villagers = players.filter((p) => p.role.id === 'villager');

    // Đêm 1: Sói bỏ qua
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });

    // Ngày 1: Treo cổ villagers[0] -> ngay trong khoảng chờ chuyển đêm (400ms), đổi phiếu phải bị từ chối, không treo thêm ai
    await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'day_vote');
    for (const p of players) {
      p.socket.emit('player:cast_vote', { targetId: p === villagers[0] ? 'skip' : villagers[0].publicId });
    }
    await new Promise((r) => setTimeout(r, 80));
    villagers[1].socket.emit('player:cast_vote', { targetId: villagers[2].publicId });
    const lateVoteErr = await villagers[1].inbox.next('game:action_error');
    assert.ok(lateVoteErr.message);

    // Qua Đêm 2 chỉ có đúng 1 người chết từ Ngày 1 (còn 5 người)
    const night2 = await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'night' && p.dayNumber === 2);
    assert.equal(night2.alivePlayers.length, 5);

    // Đêm 2: Sói cắn Thợ săn -> Sáng Ngày 2 Thợ săn gửi mục tiêu bắn không hợp lệ -> bị từ chối nhưng Admin vẫn Qua pha được
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [hunter.publicId], confirm: true });

    await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'death_action');
    hunter.socket.emit('player:death_action', { targetId: 'khong_ton_tai' });
    const badShotErr = await hunter.inbox.next('game:action_error');
    assert.ok(badShotErr.message.includes('không hợp lệ'));

    adminSocket.emit('admin:skip_phase', { code });
    const disc2 = await villagers[1].inbox.next('game:phase_changed', (p) => p.phase === 'day_vote' && p.dayNumber === 2);
    assert.equal(disc2.alivePlayers.length, 4);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Hồi quy: 2 Phù thủy đầu độc 2 người khác nhau đều chết và xếp Phù thủy trước Ma sói không mất cú cắn', async () => {
  const dataDir = createTempDataDir();
  const rolesPath = path.join(dataDir, 'roles.json');
  const rolesData = JSON.parse(fs.readFileSync(rolesPath, 'utf8'));
  const witchRole = rolesData.roles.find((r) => r.id === 'witch');
  witchRole.nightOrder = 5; // Trước Ma sói (nightOrder: 20)
  fs.writeFileSync(rolesPath, JSON.stringify(rolesData, null, 2), 'utf8');

  const srv = createAppServer({ port: 0, dataDir });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  try {
    const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();
    const adminSocket = ioClient(`${baseUrl}/admin`, { auth: { adminToken: boot.adminToken }, reconnection: false });
    sockets.push(adminSocket);
    await waitForEvent(adminSocket, 'connect');

    const createWait = waitForEvent(adminSocket, 'admin:room_state', (s) => Boolean(s.room?.code));
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 6,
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

    const players = [];
    for (const rn of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    const deckWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.players.length === 6 && s.room.deckConfig?.witch === 2
    );
    adminSocket.emit('admin:update_settings', { code, deckConfig: { werewolf: 1, witch: 2, villager: 3 } });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    assigned.forEach((r, idx) => { players[idx].role = r.role; });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const witches = players.filter((p) => p.role.id === 'witch');
    const villagers = players.filter((p) => p.role.id === 'villager');
    assert.equal(witches.length, 2);

    // 2 Phù thủy thức dậy TRƯỚC Ma sói và đầu độc 2 Dân làng khác nhau
    await Promise.all(witches.map((w) => w.inbox.next('game:night_step', (s) => s.isYourTurn === true && s.roleId === 'witch')));
    witches[0].socket.emit('player:night_action', { stepRoleId: 'witch', action: 'kill', targets: [villagers[0].publicId], confirm: true });
    witches[1].socket.emit('player:night_action', { stepRoleId: 'witch', action: 'kill', targets: [villagers[1].publicId], confirm: true });

    // Ma sói thức dậy SAU Phù thủy và cắn Dân làng thứ 3
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true && s.roleId === 'werewolf');
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [villagers[2].publicId], confirm: true });

    // Sáng Ngày 1: cả 3 Dân làng đều chết (2 bình độc + 1 cú cắn Sói), còn lại đúng 3 người (1 Sói + 2 Phù thủy)
    const morning = await wolf.inbox.next('game:phase_changed', (p) => p.phase === 'day_discussion');
    assert.equal(morning.alivePlayers.length, 3);
    assert.equal(morning.deadPlayers.length, 3);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Chế độ Cloud Admin (ADMIN_PASSWORD): Basic Auth và Socket.IO /admin hoạt động qua proxy header', async () => {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir, adminPassword: 'MaSoi@2026!' });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  try {
    // 1. Không có Authorization -> 401
    const noAuth = await fetch(`${baseUrl}/api/admin/bootstrap`);
    assert.equal(noAuth.status, 401);

    // 2. Sai mật khẩu -> 401
    const wrongCreds = Buffer.from('admin:MaSoia2026!').toString('base64');
    const badAuth = await fetch(`${baseUrl}/api/admin/bootstrap`, {
      headers: { Authorization: `Basic ${wrongCreds}`, 'x-forwarded-for': '203.0.113.10' }
    });
    assert.equal(badAuth.status, 401);

    // 3. Đúng mật khẩu kể cả khi có header proxy -> 200 & nhận adminToken
    const okCreds = Buffer.from('admin:MaSoi@2026!').toString('base64');
    const okRes = await fetch(`${baseUrl}/api/admin/bootstrap`, {
      headers: { Authorization: `Basic ${okCreds}`, 'x-forwarded-for': '203.0.113.10' }
    });
    assert.equal(okRes.status, 200);
    const boot = await okRes.json();
    assert.ok(boot.adminToken);

    // 4. Socket.IO /admin kết nối thành công qua proxy header khi có adminToken đúng
    const adminSocket = ioClient(`${baseUrl}/admin`, {
      auth: { adminToken: boot.adminToken },
      extraHeaders: { 'x-forwarded-for': '203.0.113.10' },
      reconnection: false
    });
    sockets.push(adminSocket);
    await waitForEvent(adminSocket, 'connect');

    // 5. Socket.IO /admin vẫn từ chối nếu sai adminToken
    const badSocket = ioClient(`${baseUrl}/admin`, {
      auth: { adminToken: 'invalid-token' },
      extraHeaders: { 'x-forwarded-for': '203.0.113.10' },
      reconnection: false
    });
    sockets.push(badSocket);
    const err = await waitForEvent(badSocket, 'connect_error');
    assert.match(err.message, /Admin token/i);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
