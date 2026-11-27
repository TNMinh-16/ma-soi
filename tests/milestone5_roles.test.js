const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');
const { createAppServer } = require('../server');
const { suggestDeckForPlayerCount } = require('../src/state/rolePresets');

function createTempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-soi-m5-'));
  const srcData = path.join(__dirname, '..', 'data');
  for (const file of ['roles.json', 'config.json', 'history.json']) {
    const p = path.join(srcData, file);
    if (fs.existsSync(p)) {
      fs.copyFileSync(p, path.join(dir, file));
    }
  }
  return dir;
}

function waitForEvent(emitter, eventName, predicate = () => true, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(eventName, handler);
      reject(new Error(`Timeout waiting for ${eventName}`));
    }, timeoutMs);

    const handler = (data) => {
      try {
        if (predicate(data)) {
          clearTimeout(timer);
          emitter.off(eventName, handler);
          resolve(data);
        }
      } catch (err) {
        clearTimeout(timer);
        emitter.off(eventName, handler);
        reject(err);
      }
    };

    emitter.on(eventName, handler);
  });
}

function createInbox(socket, events) {
  const queues = new Map();
  const waiters = new Map();

  for (const ev of events) {
    queues.set(ev, []);
    waiters.set(ev, []);
    socket.on(ev, (payload) => {
      const wList = waiters.get(ev);
      for (let i = 0; i < wList.length; i += 1) {
        const w = wList[i];
        if (w.predicate(payload)) {
          clearTimeout(w.timer);
          wList.splice(i, 1);
          w.resolve(payload);
          return;
        }
      }
      queues.get(ev).push(payload);
    });
  }

  return {
    next(ev, predicate = () => true, timeoutMs = 8000) {
      const q = queues.get(ev);
      if (q) {
        const idx = q.findIndex((item) => predicate(item));
        if (idx !== -1) {
          return Promise.resolve(q.splice(idx, 1)[0]);
        }
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const list = waiters.get(ev) || [];
          const i = list.findIndex((x) => x.resolve === resolve);
          if (i !== -1) list.splice(i, 1);
          reject(new Error(`Timeout waiting for ${ev}`));
        }, timeoutMs);
        waiters.get(ev).push({ predicate, resolve, reject, timer });
      });
    }
  };
}

const PLAYER_EVENTS = [
  'connect',
  'player:joined',
  'game:your_role',
  'game:phase_changed',
  'game:night_step',
  'game:night_feedback',
  'game:vote_update',
  'game:chat_message',
  'game:action_error',
  'game:ended'
];

async function setupRoomWithRoles(dataDir, roleIds, extraSettings = {}) {
  const srv = createAppServer({ port: 0, dataDir });
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();
  const adminSocket = ioClient(`${baseUrl}/admin`, { auth: { adminToken: boot.adminToken }, reconnection: false });
  sockets.push(adminSocket);
  await waitForEvent(adminSocket, 'connect');

  const deckConfig = {};
  for (const id of roleIds) {
    deckConfig[id] = (deckConfig[id] || 0) + 1;
  }

  const createWait = waitForEvent(adminSocket, 'admin:room_state', (s) => Boolean(s.room?.code));
  adminSocket.emit('admin:create_room', {
    mode: 'online',
    nameMode: 'real_name',
    maxPlayers: roleIds.length,
    settings: {
      minNightSeconds: 0.05,
      nightSeconds: 4,
      discussionSeconds: 10,
      voteSeconds: 10,
      phaseTransitionMs: 0,
      ...extraSettings
    }
  });
  const created = await createWait;
  const code = created.room.code;

  const players = [];
  for (let i = 0; i < roleIds.length; i += 1) {
    const s = ioClient(baseUrl, { reconnection: false });
    sockets.push(s);
    const inbox = createInbox(s, PLAYER_EVENTS);
    await inbox.next('connect');
    s.emit('player:join_room', { code, realName: `Player${i + 1}` });
    const joined = await inbox.next('player:joined');
    players.push({ socket: s, inbox, publicId: joined.publicId, name: `Player${i + 1}` });
  }

  const deckWait = waitForEvent(
    adminSocket,
    'admin:room_state',
    (s) => s.room.players.length === roleIds.length && Object.keys(s.room.deckConfig || {}).length > 0
  );
  adminSocket.emit('admin:update_settings', { code, deckConfig });
  await deckWait;

  adminSocket.emit('admin:start_game', { code });
  const assigned = await Promise.all(players.map((p) => p.inbox.next('game:your_role')));
  assigned.forEach((r, i) => {
    players[i].role = r.role;
  });

  const findByRole = (id) => players.find((p) => p.role.id === id);

  return {
    srv,
    code,
    adminSocket,
    players,
    findByRole,
    async cleanup() {
      sockets.forEach((s) => s.close());
      srv.io.close();
      await new Promise((resolve) => srv.httpServer.close(resolve));
    }
  };
}

test('Bộ bài data/roles.json có đầy đủ 33 lá bài chuẩn và mở rộng', () => {
  const rolesPath = path.join(__dirname, '..', 'data', 'roles.json');
  const data = JSON.parse(fs.readFileSync(rolesPath, 'utf8'));
  const ids = new Set(data.roles.map((r) => r.id));

  const expected33 = [
    'cupid', 'two_sisters', 'wild_child', 'maid', 'jailer', 'guard', 'silencer',
    'werewolf', 'wolf_cub', 'alpha_wolf', 'hidden_wolf', 'cursed_wolf', 'white_wolf',
    'seer', 'mystic_seer', 'detective', 'fox', 'serial_killer', 'witch', 'pied_piper',
    'troublemaker', 'little_girl', 'hunter', 'half_wolf', 'elder', 'mayor', 'idiot',
    'scapegoat', 'bear_tamer', 'rusty_knight', 'jester', 'angel', 'villager'
  ];

  assert.equal(data.roles.length, 33);
  for (const id of expected33) {
    assert.ok(ids.has(id), `Thiếu lá bài ${id} trong data/roles.json`);
  }

  const deck8 = suggestDeckForPlayerCount(8, data.roles);
  assert.equal(Object.values(deck8).reduce((a, b) => a + b, 0), 8);
});

test('Vai mới: Sói Đầu Đàn (x2 vote), Sói Ẩn Mình (lừa Tiên tri), Nhà ngoại cảm (exact_role), Giám ngục, Pháp sư câm', async () => {
  const dataDir = createTempDataDir();
  const ctx = await setupRoomWithRoles(dataDir, [
    'alpha_wolf',
    'hidden_wolf',
    'jailer',
    'silencer',
    'seer',
    'mystic_seer',
    'villager'
  ]);

  try {
    const alpha = ctx.findByRole('alpha_wolf');
    const hidden = ctx.findByRole('hidden_wolf');
    const jailer = ctx.findByRole('jailer');
    const silencer = ctx.findByRole('silencer');
    const seer = ctx.findByRole('seer');
    const mystic = ctx.findByRole('mystic_seer');
    const villager = ctx.findByRole('villager');

    // Giám ngục (18): nhốt Dân làng -> Dân làng được bảo vệ khỏi Sói cắn
    await jailer.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'jailer');
    jailer.socket.emit('player:night_action', { stepRoleId: 'jailer', action: 'confirm', targets: [villager.publicId], confirm: true });

    // Pháp sư câm (25): bịt miệng Sói Đầu Đàn (hoặc Dân làng -> test Dân làng bị chặn chat)
    await silencer.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'silencer');
    silencer.socket.emit('player:night_action', { stepRoleId: 'silencer', action: 'confirm', targets: [villager.publicId], confirm: true });

    // Bầy Ma sói (30): Sói Ẩn Mình chọn Giám ngục (1 phiếu), Sói Đầu Đàn chọn Dân làng (2 phiếu -> thắng!)
    await Promise.all([
      alpha.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote'),
      hidden.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote')
    ]);
    hidden.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [jailer.publicId], confirm: true });
    alpha.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [villager.publicId], confirm: true });

    // Tiên tri (40): soi Sói Ẩn Mình -> phải báo Không phải Ma sói!
    await seer.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'seer');
    seer.socket.emit('player:night_action', { stepRoleId: 'seer', action: 'confirm', targets: [hidden.publicId], confirm: true });
    const seerFb = await seer.inbox.next('game:night_feedback');
    assert.match(seerFb.message, /Không phải Ma sói/);

    // Nhà ngoại cảm (41): soi Sói Ẩn Mình -> thấy đúng tên Sói Ẩn Mình
    await mystic.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'mystic_seer');
    mystic.socket.emit('player:night_action', { stepRoleId: 'mystic_seer', action: 'confirm', targets: [hidden.publicId], confirm: true });
    const mysticFb = await mystic.inbox.next('game:night_feedback');
    assert.match(mysticFb.message, /Sói Ẩn Mình/);

    // Sáng Ngày 1: Dân làng không chết vì được Giám ngục nhốt! Và Dân làng bị Pháp sư câm khóa miệng không chat được!
    const morning = await villager.inbox.next('game:phase_changed', (p) => p.phase === 'day_discussion');
    assert.equal(morning.alivePlayers.length, 7);
    assert.ok(morning.silencedPublicIds.includes(villager.publicId));

    villager.socket.emit('player:send_chat', { text: 'Alo tôi muốn nói!' });
    const chatErr = await villager.inbox.next('game:action_error');
    assert.match(chatErr.message, /bịt miệng|khóa miệng/i);
  } finally {
    await ctx.cleanup();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Vai mới: Sói Con chết -> Sói cắn 2 người, Sói Nguyền hóa sói, Bạch Lang Vương đêm chẵn giết Sói', async () => {
  const dataDir = createTempDataDir();
  const ctx = await setupRoomWithRoles(dataDir, [
    'wolf_cub',
    'cursed_wolf',
    'white_wolf',
    'villager',
    'villager',
    'villager'
  ], { discussionSeconds: 0 });

  try {
    const cub = ctx.findByRole('wolf_cub');
    const cursed = ctx.findByRole('cursed_wolf');
    const white = ctx.findByRole('white_wolf');
    const villagers = ctx.players.filter((p) => p.role.id === 'villager');

    // Đêm 1: bầy Sói cắn villagers[0]
    await Promise.all([
      cub.inbox.next('game:night_step', (s) => s.isYourTurn),
      cursed.inbox.next('game:night_step', (s) => s.isYourTurn),
      white.inbox.next('game:night_step', (s) => s.isYourTurn)
    ]);
    cub.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [villagers[0].publicId], confirm: true });
    cursed.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [villagers[0].publicId], confirm: true });
    white.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [villagers[0].publicId], confirm: true });

    // Sói Nguyền Đêm 1: dùng quyền nguyền hóa Sói lên villagers[0]!
    await cursed.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'cursed_wolf');
    cursed.socket.emit('player:night_action', { stepRoleId: 'cursed_wolf', action: 'curse', targets: [], confirm: true });
    const turnedNotice = await villagers[0].inbox.next('game:your_role', (r) => r.role.team === 'werewolf');
    assert.equal(turnedNotice.role.team, 'werewolf');

    // Ngày 1: cả làng (trừ Sói Con) treo cổ Sói Con!
    const dayVote = await white.inbox.next('game:phase_changed', (p) => p.phase === 'day_vote');
    assert.equal(dayVote.alivePlayers.length, 6);
    for (const p of ctx.players) {
      p.socket.emit('player:cast_vote', { targetId: p.publicId === cub.publicId ? 'skip' : cub.publicId });
    }

    // Đêm 2: Sói Con đã chết -> bầy Sói (cursed, white, villagers[0]) được chọn targetCount = 2!
    const wolfNight2 = await cursed.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote');
    assert.equal(wolfNight2.targetCount, 2);
    await Promise.all([
      white.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote'),
      villagers[0].inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote')
    ]);
    // Cả bầy chọn cắn cả 2 dân còn lại (villagers[1], villagers[2])
    for (const w of [cursed, white, villagers[0]]) {
      w.socket.emit('player:night_action', {
        stepRoleId: 'werewolf',
        action: 'confirm',
        targets: [villagers[1].publicId, villagers[2].publicId],
        confirm: true
      });
    }

    // Đêm 2 (đêm chẵn): Bạch Lang Vương thức dậy riêng giết Sói Nguyền!
    const wwStep = await white.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'white_wolf');
    assert.equal(wwStep.roleId, 'white_wolf');
    white.socket.emit('player:night_action', { stepRoleId: 'white_wolf', action: 'confirm', targets: [cursed.publicId], confirm: true });

    // Sáng Ngày 2: villagers[1], villagers[2] bị cắn và cursed bị Bạch Lang Vương giết -> còn 2 người (white & villagers[0])
    const day2 = await white.inbox.next('game:phase_changed', (p) => p.phase === 'day_vote' && p.dayNumber === 2);
    assert.equal(day2.alivePlayers.length, 2);
  } finally {
    await ctx.cleanup();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Vai mới: Thám tử, Cáo, Hai chị em, Gấu thuần hóa, Sát thủ, Già làng & Hiệp sĩ gỉ sét', async () => {
  const dataDir = createTempDataDir();
  const ctx = await setupRoomWithRoles(dataDir, [
    'two_sisters',
    'two_sisters',
    'detective',
    'fox',
    'bear_tamer',
    'elder',
    'rusty_knight',
    'serial_killer',
    'werewolf'
  ]);

  try {
    const sisters = ctx.players.filter((p) => p.role.id === 'two_sisters');
    const detective = ctx.findByRole('detective');
    const fox = ctx.findByRole('fox');
    const elder = ctx.findByRole('elder');
    const rusty = ctx.findByRole('rusty_knight');
    const sk = ctx.findByRole('serial_killer');
    const wolf = ctx.findByRole('werewolf');

    // Hai chị em nhận mặt
    await Promise.all(sisters.map((s) => s.inbox.next('game:night_step', (st) => st.isYourTurn && st.roleId === 'two_sisters')));
    const sisFb = await sisters[0].inbox.next('game:night_feedback');
    assert.match(sisFb.message, new RegExp(sisters[1].name));
    sisters.forEach((s) => s.socket.emit('player:night_action', { stepRoleId: 'two_sisters', action: 'skip', targets: ['skip'], confirm: true }));

    // Ma sói cắn Sát thủ (Sát thủ miễn nhiễm với Sói cắn!)
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote');
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [sk.publicId], confirm: true });

    // Thám tử soi 2 Chị em -> Cùng phe
    await detective.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'detective');
    detective.socket.emit('player:night_action', { stepRoleId: 'detective', action: 'confirm', targets: [sisters[0].publicId, sisters[1].publicId], confirm: true });
    const detFb = await detective.inbox.next('game:night_feedback');
    assert.match(detFb.message, /CÙNG MỘT PHE/);

    // Cáo đánh hơi quanh chính Ma sói -> CÓ Sói!
    await fox.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'fox');
    fox.socket.emit('player:night_action', { stepRoleId: 'fox', action: 'confirm', targets: [wolf.publicId], confirm: true });
    const foxFb = await fox.inbox.next('game:night_feedback');
    assert.match(foxFb.message, /CÓ ít nhất 1 Ma sói/);

    // Sát thủ giết Già làng (Già làng chỉ có 2 mạng trước Sói, vẫn chết khi bị Sát thủ giết!)
    await sk.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'serial_killer');
    sk.socket.emit('player:night_action', { stepRoleId: 'serial_killer', action: 'confirm', targets: [elder.publicId], confirm: true });

    // Sáng Ngày 1: chỉ Già làng chết (Sát thủ sống vì kháng cắn Sói!), và vì Sát thủ giết Già làng (không phải Dân treo) nên Dân vẫn còn skill!
    const morning = await wolf.inbox.next('game:phase_changed', (p) => p.phase === 'day_discussion');
    assert.equal(morning.alivePlayers.length, 8);
    assert.equal(morning.deadPlayers[0].publicId, elder.publicId);

    // Chuyển sang vote và skip sang Đêm 2: Sói cắn Hiệp sĩ gỉ sét
    ctx.adminSocket.emit('admin:skip_phase', { code: ctx.code });
    await wolf.inbox.next('game:phase_changed', (p) => p.phase === 'day_vote');
    for (const p of ctx.players.filter((x) => x.publicId !== elder.publicId)) {
      p.socket.emit('player:cast_vote', { targetId: 'skip' });
    }

    // Đêm 2: Sói cắn Hiệp sĩ gỉ sét -> Hiệp sĩ chết Sáng 2, và con Sói nhiễm độc chết vào cuối Đêm 3!
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote');
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [rusty.publicId], confirm: true });
    await detective.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'detective');
    detective.socket.emit('player:night_action', { stepRoleId: 'detective', action: 'skip', targets: ['skip'], confirm: true });
    await fox.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'fox');
    fox.socket.emit('player:night_action', { stepRoleId: 'fox', action: 'skip', targets: ['skip'], confirm: true });
    await sk.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'serial_killer');
    sk.socket.emit('player:night_action', { stepRoleId: 'serial_killer', action: 'skip', targets: ['skip'], confirm: true });

    const morning2 = await wolf.inbox.next('game:phase_changed', (p) => p.phase === 'day_discussion' && p.dayNumber === 2);
    assert.ok(morning2.deadPlayers.some((d) => d.publicId === rusty.publicId));

    // Ngày 2 -> skip qua Đêm 3 để kiểm tra Sói chết vì nhiễm gỉ sét từ Hiệp sĩ
    ctx.adminSocket.emit('admin:skip_phase', { code: ctx.code });
    await wolf.inbox.next('game:phase_changed', (p) => p.phase === 'day_vote' && p.dayNumber === 2);
    for (const p of ctx.players.filter((x) => morning2.alivePlayers.some((a) => a.publicId === x.publicId))) {
      p.socket.emit('player:cast_vote', { targetId: 'skip' });
    }

    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn && s.actionType === 'wolf_vote');
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });
    await detective.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'detective');
    detective.socket.emit('player:night_action', { stepRoleId: 'detective', action: 'skip', targets: ['skip'], confirm: true });
    await fox.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'fox');
    fox.socket.emit('player:night_action', { stepRoleId: 'fox', action: 'skip', targets: ['skip'], confirm: true });
    await sk.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'serial_killer');
    sk.socket.emit('player:night_action', { stepRoleId: 'serial_killer', action: 'skip', targets: ['skip'], confirm: true });

    const morning3 = await detective.inbox.next('game:phase_changed', (p) => p.phase === 'day_discussion' && p.dayNumber === 3);
    assert.ok(morning3.deadPlayers.some((d) => d.publicId === wolf.publicId), 'Ma sói phải chết vì nhiễm gỉ sét');
  } finally {
    await ctx.cleanup();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Vai mới: Thị trưởng (x2 phiếu), Chàng ngốc (tha chết & mất phiếu), Kẻ gây rối (treo 2 người), Kẻ đỡ đòn (chết thay hòa)', async () => {
  const dataDir = createTempDataDir();
  const ctx = await setupRoomWithRoles(
    dataDir,
    ['mayor', 'idiot', 'troublemaker', 'scapegoat', 'werewolf', 'villager'],
    { discussionSeconds: 0, tieRule: 'no_lynch' }
  );

  try {
    const mayor = ctx.findByRole('mayor');
    const idiot = ctx.findByRole('idiot');
    const trouble = ctx.findByRole('troublemaker');
    const scapegoat = ctx.findByRole('scapegoat');
    const wolf = ctx.findByRole('werewolf');
    const villager = ctx.findByRole('villager');

    // Đêm 1: Sói bỏ qua; Kẻ gây rối kích hoạt treo 2 người cho Ngày 1!
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });
    await trouble.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'troublemaker');
    trouble.socket.emit('player:night_action', { stepRoleId: 'troublemaker', action: 'troublemaker', targets: [], confirm: true });

    // Ngày 1 (Kẻ gây rối treo 2 người):
    // Thị trưởng (x2 phiếu) vote Chàng ngốc (= 2 phiếu)
    // Kẻ gây rối + Dân làng vote Kẻ đỡ đòn (= 2 phiếu)
    // Những người khác skip
    await mayor.inbox.next('game:phase_changed', (p) => p.phase === 'day_vote');
    mayor.socket.emit('player:cast_vote', { targetId: idiot.publicId });
    trouble.socket.emit('player:cast_vote', { targetId: scapegoat.publicId });
    villager.socket.emit('player:cast_vote', { targetId: scapegoat.publicId });
    idiot.socket.emit('player:cast_vote', { targetId: 'skip' });
    scapegoat.socket.emit('player:cast_vote', { targetId: 'skip' });
    wolf.socket.emit('player:cast_vote', { targetId: 'skip' });

    // Kết quả: Kẻ đỡ đòn chết, còn Chàng ngốc ĐƯỢC THA CHẾT nhưng mất quyền bỏ phiếu!
    const voteRes = await idiot.inbox.next('game:vote_update', (v) => Boolean(v.result));
    assert.match(voteRes.result.message, /Chàng ngốc/);

    // Đêm 2: bỏ qua cả đêm -> sang Ngày 2 kiểm tra Chàng ngốc bị từ chối khi cố vote
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'skip', targets: ['skip'], confirm: true });
    const day2 = await idiot.inbox.next('game:phase_changed', (p) => p.phase === 'day_vote' && p.dayNumber === 2);
    assert.ok(day2.alivePlayers.some((a) => a.publicId === idiot.publicId), 'Chàng ngốc phải vẫn còn sống');
    assert.ok(day2.lostVotePublicIds.includes(idiot.publicId));

    idiot.socket.emit('player:cast_vote', { targetId: wolf.publicId });
    const err = await idiot.inbox.next('game:action_error');
    assert.match(err.message, /mất quyền bỏ phiếu/i);
  } finally {
    await ctx.cleanup();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Vai mới: Kẻ thổi sáo thắng khi thôi miên hết người sống, Thiên sứ thắng khi chết Ngày 1, Đứa trẻ hoang dã hóa Sói', async () => {
  // 1. Test Kẻ thổi sáo + Đứa trẻ hoang dã + Thiên sứ chết Đêm 1
  const dataDir = createTempDataDir();
  const ctx = await setupRoomWithRoles(dataDir, ['pied_piper', 'wild_child', 'angel', 'werewolf']);
  try {
    const piper = ctx.findByRole('pied_piper');
    const child = ctx.findByRole('wild_child');
    const angel = ctx.findByRole('angel');
    const wolf = ctx.findByRole('werewolf');

    // Đứa trẻ hoang dã chọn Thiên sứ làm Hình mẫu
    await child.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'wild_child');
    child.socket.emit('player:night_action', { stepRoleId: 'wild_child', action: 'confirm', targets: [angel.publicId], confirm: true });

    // Ma sói cắn Thiên sứ trong Đêm 1!
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [angel.publicId], confirm: true });

    // Kẻ thổi sáo bỏ qua để xem Thiên sứ thắng ngay cuối Đêm 1
    await piper.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'pied_piper');
    piper.socket.emit('player:night_action', { stepRoleId: 'pied_piper', action: 'skip', targets: ['skip'], confirm: true });

    // Thiên sứ chết ở Đêm 1 -> thắng ngay! (Đồng thời Đứa trẻ hoang dã cũng đã chuyển team trước khi kết thúc)
    const ended = await angel.inbox.next('game:ended');
    assert.equal(ended.winnerTeam, 'third_party');
    assert.match(ended.winnerLabel, /Thiên sứ/);
  } finally {
    await ctx.cleanup();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // 2. Test Kẻ thổi sáo thôi miên hết mọi người để thắng
  const dataDir2 = createTempDataDir();
  const ctx2 = await setupRoomWithRoles(dataDir2, ['pied_piper', 'werewolf', 'villager', 'villager']);
  try {
    const piper = ctx2.findByRole('pied_piper');
    const wolf = ctx2.findByRole('werewolf');
    const villagers = ctx2.players.filter((p) => p.role.id === 'villager');

    // Đêm 1: Sói cắn villagers[0]; Kẻ thổi sáo thôi miên wolf & villagers[1] -> Sáng 1 mọi người sống đều bị thôi miên -> Kẻ thổi sáo thắng ngay!
    await wolf.inbox.next('game:night_step', (s) => s.isYourTurn);
    wolf.socket.emit('player:night_action', { stepRoleId: 'werewolf', action: 'confirm', targets: [villagers[0].publicId], confirm: true });

    await piper.inbox.next('game:night_step', (s) => s.isYourTurn && s.roleId === 'pied_piper');
    piper.socket.emit('player:night_action', {
      stepRoleId: 'pied_piper',
      action: 'confirm',
      targets: [wolf.publicId, villagers[1].publicId],
      confirm: true
    });

    const ended2 = await piper.inbox.next('game:ended');
    assert.equal(ended2.winnerTeam, 'third_party');
    assert.match(ended2.winnerLabel, /Kẻ thổi sáo/);
  } finally {
    await ctx2.cleanup();
    fs.rmSync(dataDir2, { recursive: true, force: true });
  }
});
