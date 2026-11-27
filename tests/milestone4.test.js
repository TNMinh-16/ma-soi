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
  'game:your_role',
  'game:phase_changed',
  'game:night_step',
  'game:tts_speak',
  'game:ended'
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
