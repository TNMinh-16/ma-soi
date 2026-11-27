const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

const { createAppServer } = require('../server');
const { suggestDeckForPlayerCount } = require('../src/state/rolePresets');
const { loadRoles } = require('../src/utils/storage');

function createTempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'masoi-m3-'));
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
  'game:lover_assigned',
  'game:phase_changed',
  'game:night_step',
  'game:wolf_sync',
  'game:night_feedback',
  'game:death_prompt',
  'game:vote_update',
  'game:spectator_state',
  'game:action_error',
  'game:ended'
];

async function setupWithTempData() {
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
  return { srv, dataDir, baseUrl, adminSocket };
}

test('Kiểm tra DOM IDs của roleEditor.js và bộ vai gợi ý 4–20 người (không có Hầu gái/Cô bé)', () => {
  const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'admin.html'), 'utf8');
  const roleEditorJs = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'js', 'roleEditor.js'), 'utf8');
  const ids = [...roleEditorJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong admin-ui/admin.html`);
  }

  const roles = loadRoles();
  for (let n = 4; n <= 20; n += 1) {
    const deck = suggestDeckForPlayerCount(n, roles);
    const total = Object.values(deck).reduce((a, b) => a + b, 0);
    assert.equal(total, n);
    assert.equal(deck.maid, undefined);
    assert.equal(deck.little_girl, undefined);
  }

  const deck8 = suggestDeckForPlayerCount(8, roles);
  assert.deepEqual(deck8, { werewolf: 2, seer: 1, guard: 1, villager: 4 });
});

test('Form chỉnh lá bài trên Admin: Thêm, Sửa, Nhân bản, Xóa lưu roles.json + Tiên tri exact_role + Phe thứ ba lynched_day', async () => {
  const { srv, dataDir, baseUrl, adminSocket } = await setupWithTempData();
  const sockets = [adminSocket];

  try {
    // 1. Tạo lá bài mới Phe thứ ba (Kẻ chán đời: thắng nếu bị treo cổ ban ngày)
    const createdListWait = waitForEvent(adminSocket, 'admin:roles_list');
    adminSocket.emit('admin:roles_crud', {
      action: 'create',
      roleData: {
        name: 'Kẻ chán đời',
        emoji: '🃏',
        team: 'third_party',
        thirdPartyWinCondition: 'lynched_day',
        description: 'Thắng ngay nếu bị dân làng treo cổ ban ngày.',
        activeNights: 'none',
        nightOrder: 0,
        actionType: 'none'
      }
    });
    const list1 = await createdListWait;
    const jester = list1.roles.find((r) => r.name === 'Kẻ chán đời');
    assert.ok(jester);
    assert.equal(jester.thirdPartyWinCondition, 'lynched_day');

    // 2. Sửa Tiên tri sang revealMode = 'exact_role'
    const updatedWait = waitForEvent(adminSocket, 'admin:roles_list');
    const seerOrig = list1.roles.find((r) => r.id === 'seer');
    adminSocket.emit('admin:roles_crud', {
      action: 'update',
      roleId: 'seer',
      roleData: {
        ...seerOrig,
        actionParams: { ...seerOrig.actionParams, revealMode: 'exact_role' }
      }
    });
    const list2 = await updatedWait;
    assert.equal(list2.roles.find((r) => r.id === 'seer').actionParams.revealMode, 'exact_role');

    // 3. Nhân bản và xóa lá nhân bản
    const dupWait = waitForEvent(adminSocket, 'admin:roles_list');
    adminSocket.emit('admin:roles_crud', { action: 'duplicate', roleId: jester.id });
    const list3 = await dupWait;
    const cloned = list3.roles.find((r) => r.name.includes('Bản sao'));
    assert.ok(cloned);

    const delWait = waitForEvent(adminSocket, 'admin:roles_list');
    adminSocket.emit('admin:roles_crud', { action: 'delete', roleId: cloned.id });
    const list4 = await delWait;
    assert.equal(list4.roles.some((r) => r.id === cloned.id), false);

    // Xác minh file roles.json trong dataDir đã lưu đúng
    const savedOnDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'roles.json'), 'utf8')).roles;
    assert.ok(savedOnDisk.some((r) => r.id === jester.id));

    // 4. Chạy ván kiểm tra Tiên tri exact_role và Kẻ chán đời thắng khi bị treo cổ
    const createRoomWait = waitForEvent(adminSocket, 'admin:room_state');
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
    const roomState = await createRoomWait;
    const code = roomState.room.code;

    const players = [];
    for (const rn of ['P1', 'P2', 'P3', 'P4']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    const deckWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 4);
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 1, seer: 1, [jester.id]: 1, villager: 1 }
    });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const rolesRes = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    rolesRes.forEach((r, i) => {
      players[i].role = r.role;
    });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const seer = players.find((p) => p.role.id === 'seer');
    const jesPlayer = players.find((p) => p.role.id === jester.id);
    const vil = players.find((p) => p.role.id === 'villager');

    // Đêm 1: Sói bỏ qua, Tiên tri soi Kẻ chán đời -> thấy chính xác tên lá bài "Kẻ chán đời"
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });

    await seer.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    seer.socket.emit('player:night_action', { stepRoleId: 'seer', action: 'confirm', targets: [jesPlayer.publicId], confirm: true });
    const fb = await seer.inbox.next('game:night_feedback');
    assert.equal(fb.revealed.mode, 'exact_role');
    assert.equal(fb.revealed.roleName, 'Kẻ chán đời');

    // Ngày 1: cả làng treo cổ Kẻ chán đời -> Kẻ chán đời thắng ngay!
    await seer.inbox.next('game:phase_changed', (d) => d.phase === 'day_discussion');
    for (const p of players) {
      p.socket.emit('player:cast_vote', { targetId: p === jesPlayer ? 'skip' : jesPlayer.publicId });
    }
    adminSocket.emit('admin:skip_phase', { code });

    const ended = await seer.inbox.next('game:ended');
    assert.equal(ended.winnerTeam, 'third_party');
    const jesRes = ended.revealedPlayers.find((p) => p.publicId === jesPlayer.publicId);
    assert.equal(jesRes.won, true);
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === wolf.publicId).won, false);
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === vil.publicId).won, false);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Vai đặc biệt: Phù thủy (cấm 2 bình/đêm, tự cứu, thuốc độc), Bán sói hóa sói, Hầu gái thừa kế & Cô bé nhận manh mối', async () => {
  const { srv, dataDir, baseUrl, adminSocket } = await setupWithTempData();
  const sockets = [adminSocket];

  try {
    const createRoomWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 6,
      settings: {
        enableSpectatorForDead: true,
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 10,
        voteSeconds: 10,
        phaseTransitionMs: 0
      }
    });
    const roomState = await createRoomWait;
    const code = roomState.room.code;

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

    // Bộ bài: 1 Ma sói, 1 Bán sói, 1 Phù thủy, 1 Hầu gái, 1 Cô bé, 1 Dân làng
    const deckWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 6);
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 1, half_wolf: 1, witch: 1, maid: 1, little_girl: 1, villager: 1 }
    });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const rolesRes = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    rolesRes.forEach((r, i) => {
      players[i].role = r.role;
    });

    const wolf = players.find((p) => p.role.id === 'werewolf');
    const halfWolf = players.find((p) => p.role.id === 'half_wolf');
    const witch = players.find((p) => p.role.id === 'witch');
    const maid = players.find((p) => p.role.id === 'maid');
    const littleGirl = players.find((p) => p.role.id === 'little_girl');
    const villager = players.find((p) => p.role.id === 'villager');

    // Đêm 1 thứ tự: Hầu gái (15) -> Ma sói (30) -> Phù thủy (50) -> Cô bé (60)
    // 1. Hầu gái chọn Chủ nhân là Dân làng
    await maid.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    maid.socket.emit('player:night_action', {
      stepRoleId: 'maid',
      action: 'confirm',
      targets: [villager.publicId],
      confirm: true
    });

    // 2. Ma sói cắn Bán sói
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [halfWolf.publicId],
      confirm: true
    });

    // 3. Phù thủy thấy nạn nhân là Bán sói; thử dùng cả 2 bình cùng lúc -> bị từ chối! Sau đó dùng bình độc giết Dân làng (Chủ nhân của Hầu gái!)
    const witchTurn1 = await witch.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(witchTurn1.actionType, 'witch_potions');
    assert.equal(witchTurn1.extra.pendingWolfVictim.publicId, halfWolf.publicId);

    witch.socket.emit('player:night_action', {
      stepRoleId: 'witch',
      action: 'both',
      targets: [villager.publicId],
      confirm: true
    });
    const witchErr = await witch.inbox.next('game:action_error');
    assert.match(witchErr.message, /cùng một đêm/i);

    witch.socket.emit('player:night_action', {
      stepRoleId: 'witch',
      action: 'kill',
      targets: [villager.publicId],
      confirm: true
    });

    // 4. Cô bé nhận manh mối gồm 2 người (1 sói, 1 không phải sói)
    const girlTurn = await littleGirl.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(girlTurn.actionType, 'little_girl_hint');
    assert.match(girlTurn.prompt, /Một trong hai người này là Ma sói:/);
    littleGirl.socket.emit('player:night_action', {
      stepRoleId: 'little_girl',
      action: 'skip',
      targets: ['skip'],
      confirm: true
    });

    // Sáng Ngày 1:
    // - Bán sói KHÔNG chết mà nhận thông báo hóa thành Ma sói!
    // - Sói gốc nhận thông báo Bán sói gia nhập!
    // - Dân làng chết bởi thuốc độc Phù thủy -> Hầu gái lập tức thừa kế vai Dân làng!
    const halfWolfNewRole = await halfWolf.inbox.next('game:your_role');
    assert.equal(halfWolfNewRole.role.team, 'werewolf');
    assert.equal(halfWolfNewRole.wolfTeammates.length, 2);

    const maidInheritedRole = await maid.inbox.next('game:your_role');
    assert.equal(maidInheritedRole.role.id, 'villager');

    const day1 = await witch.inbox.next('game:phase_changed', (d) => d.phase === 'day_discussion');
    assert.match(day1.announcement, new RegExp(villager.rn));
    assert.equal(day1.alivePlayers.some((p) => p.publicId === halfWolf.publicId), true);

    // Ban ngày không treo cổ ai (Không vote) -> sang Đêm 2
    for (const p of [wolf, halfWolf, witch, maid, littleGirl]) {
      p.socket.emit('player:cast_vote', { targetId: 'skip' });
    }
    adminSocket.emit('admin:skip_phase', { code });

    // Đêm 2: Bán sói ĐÃ hóa sói nên được gọi trong bước wolf_vote cùng Ma sói! Cả 2 cắn Phù thủy -> Phù thủy TỰ CỨU MÌNH!
    const halfWolfNight2 = await halfWolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(halfWolfNight2.actionType, 'wolf_vote');

    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [witch.publicId], confirm: true });
    halfWolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [witch.publicId], confirm: true });

    const witchTurn2 = await witch.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(witchTurn2.extra.pendingWolfVictim.publicId, witch.publicId);
    assert.equal(witchTurn2.extra.saveLeft, 1);
    assert.equal(witchTurn2.extra.killLeft, 0);

    witch.socket.emit('player:night_action', { stepRoleId: 'witch', action: 'save', targets: [], confirm: true });

    const girlTurn2 = await littleGirl.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    littleGirl.socket.emit('player:night_action', { stepRoleId: 'little_girl', action: 'skip', targets: ['skip'], confirm: true });

    const day2 = await witch.inbox.next('game:phase_changed', (d) => d.phase === 'day_discussion' && d.dayNumber === 2);
    assert.match(day2.announcement, /không có ai chết/i);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Vai đặc biệt: Cupid ghép đôi khác phe + Thợ săn bắn khi chết (kéo theo người yêu) + Phe thứ ba Cặp đôi thắng', async () => {
  const { srv, dataDir, baseUrl, adminSocket } = await setupWithTempData();
  const sockets = [adminSocket];

  try {
    const createRoomWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 4,
      settings: {
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 10,
        voteSeconds: 10,
        deathActionSeconds: 2,
        phaseTransitionMs: 0
      }
    });
    const roomState = await createRoomWait;
    const code = roomState.room.code;

    const players = [];
    for (const rn of ['A', 'B', 'C', 'D']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    // 4 người: Cupid, Thợ săn, Ma sói, Dân làng
    const deckWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 4);
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { cupid: 1, hunter: 1, werewolf: 1, villager: 1 }
    });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const rolesRes = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    rolesRes.forEach((r, i) => {
      players[i].role = r.role;
    });

    const cupid = players.find((p) => p.role.id === 'cupid');
    const hunter = players.find((p) => p.role.id === 'hunter');
    const wolf = players.find((p) => p.role.id === 'werewolf');
    const villager = players.find((p) => p.role.id === 'villager');

    // Đêm 1: Cupid ghép chính mình (Dân) với Ma sói -> Cặp đôi khác phe!
    const cupidTurn = await cupid.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    assert.equal(cupidTurn.actionType, 'matchmake');
    cupid.socket.emit('player:night_action', {
      stepRoleId: 'cupid',
      action: 'confirm',
      targets: [cupid.publicId, wolf.publicId],
      confirm: true
    });

    const cupidLoverNotice = await cupid.inbox.next('game:lover_assigned');
    const wolfLoverNotice = await wolf.inbox.next('game:lover_assigned');
    assert.equal(cupidLoverNotice.isMixedTeam, true);
    assert.equal(wolfLoverNotice.lover.publicId, cupid.publicId);

    // Ma sói cắn Thợ săn -> Thợ săn chết và kích hoạt pha death_action để bắn 1 người -> Thợ săn bắn Dân làng!
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [hunter.publicId],
      confirm: true
    });

    const deathPrompt = await hunter.inbox.next('game:death_prompt');
    assert.equal(deathPrompt.candidates.length, 3);
    hunter.socket.emit('player:death_action', { targetId: villager.publicId });

    // Dân làng chết -> chỉ còn đúng 2 người sống sót là Cupid & Ma sói (Cặp đôi khác phe) -> Phe thứ ba Cặp đôi chiến thắng!
    const ended = await cupid.inbox.next('game:ended');
    assert.equal(ended.winnerTeam, 'lovers');
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === cupid.publicId).won, true);
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === wolf.publicId).won, true);
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === hunter.publicId).won, false);
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === villager.publicId).won, false);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Hồi quy Mốc 3: Chặn xóa vai đang chơi, Phe thứ ba last_standing & Thợ săn chết theo người yêu vẫn được bắn', async () => {
  const { srv, dataDir, baseUrl, adminSocket } = await setupWithTempData();
  const sockets = [adminSocket];

  try {
    // Tạo vai Phe thứ ba last_standing
    const listWait = waitForEvent(adminSocket, 'admin:roles_list');
    adminSocket.emit('admin:roles_crud', {
      action: 'create',
      roleData: {
        name: 'Người sống sót cuối',
        emoji: '🗡️',
        team: 'third_party',
        thirdPartyWinCondition: 'last_standing',
        description: 'Thắng khi là người sống sót cuối cùng.',
        activeNights: 'none',
        nightOrder: 0,
        actionType: 'none'
      }
    });
    const list = await listWait;
    const soloRole = list.roles.find((r) => r.name === 'Người sống sót cuối');
    assert.ok(soloRole);

    const createRoomWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', {
      mode: 'online',
      nameMode: 'real_name',
      maxPlayers: 4,
      settings: {
        minNightSeconds: 0.05,
        nightSeconds: 3,
        discussionSeconds: 10,
        voteSeconds: 10,
        deathActionSeconds: 2,
        phaseTransitionMs: 0
      }
    });
    const roomState = await createRoomWait;
    const code = roomState.room.code;

    const players = [];
    for (const rn of ['P1', 'P2', 'P3', 'P4']) {
      const s = ioClient(baseUrl, { reconnection: false });
      sockets.push(s);
      const inbox = createInbox(s, PLAYER_EVENTS);
      await inbox.next('connect');
      s.emit('player:join_room', { code, realName: rn });
      const j = await inbox.next('player:joined');
      players.push({ socket: s, inbox, publicId: j.publicId, rn });
    }

    // 4 người: Cupid, Thợ săn, Ma sói, Người sống sót cuối (last_standing)
    const deckWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 4);
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { cupid: 1, hunter: 1, werewolf: 1, [soloRole.id]: 1 }
    });
    await deckWait;

    adminSocket.emit('admin:start_game', { code });
    const rolesRes = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
    rolesRes.forEach((r, i) => {
      players[i].role = r.role;
    });

    // Thử xóa vai soloRole trong lúc ván đang chạy -> phải bị chặn
    const delErrWait = waitForEvent(adminSocket, 'admin:error');
    adminSocket.emit('admin:roles_crud', { action: 'delete', roleId: soloRole.id });
    const delErr = await delErrWait;
    assert.match(delErr.message, /đang được sử dụng/i);

    const cupid = players.find((p) => p.role.id === 'cupid');
    const hunter = players.find((p) => p.role.id === 'hunter');
    const wolf = players.find((p) => p.role.id === 'werewolf');
    const solo = players.find((p) => p.role.id === soloRole.id);

    // Đêm 1: Cupid ghép Cupid + Thợ săn (cùng phe Dân)
    await cupid.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    cupid.socket.emit('player:night_action', {
      stepRoleId: 'cupid',
      action: 'confirm',
      targets: [cupid.publicId, hunter.publicId],
      confirm: true
    });

    // Ma sói cắn Cupid -> Cupid chết -> Thợ săn chết theo người yêu -> Thợ săn bắn Ma sói!
    // Chỉ còn mình Người sống sót cuối (last_standing) -> Phe thứ ba thắng!
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn === true);
    wolf.socket.emit('player:night_action', {
      stepRoleId: 'werewolf',
      action: 'confirm',
      targets: [cupid.publicId],
      confirm: true
    });

    const hunterPrompt = await hunter.inbox.next('game:death_prompt');
    // Chỉ còn Ma sói và Solo sống sót (Cupid chết vì sói, Hunter đã chết theo Cupid)
    assert.equal(hunterPrompt.candidates.length, 2);
    hunter.socket.emit('player:death_action', { targetId: wolf.publicId });

    const ended = await solo.inbox.next('game:ended');
    assert.equal(ended.winnerTeam, 'third_party');
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === solo.publicId).won, true);
    assert.equal(ended.revealedPlayers.find((p) => p.publicId === cupid.publicId).won, false);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
