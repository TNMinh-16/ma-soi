const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

function createTempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'masoi-m1-'));
  const srcDataDir = path.join(__dirname, '..', 'data');
  for (const file of ['roles.json', 'config.json', 'history.json']) {
    fs.copyFileSync(path.join(srcDataDir, file), path.join(dir, file));
  }
  return dir;
}

function createIsolatedAppServer() {
  const dataDir = createTempDataDir();
  const srv = createAppServer({ port: 0, dataDir });
  srv.httpServer.once('close', () => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return srv;
}

const { createAppServer } = require('../server');
const { cleanDisplayName, normalizeNameForCompare } = require('../src/utils/text');
const { getLocalIPv4Addresses } = require('../src/utils/network');

function rawHttpGet(hostname, port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname,
        port,
        path: reqPath,
        method: 'GET',
        headers
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function waitForEvent(socket, eventName, predicate = null, timeoutMs = 3000) {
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

test('Kiểm tra mọi ID DOM trong JS đều tồn tại trong HTML tương ứng', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const playerAppJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'player', 'playerApp.js'), 'utf8');
  const playerIds = [...playerAppJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.ok(playerIds.length > 0);
  for (const id of playerIds) {
    assert.ok(indexHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong public/index.html`);
  }

  const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'admin.html'), 'utf8');
  const adminAppJs = fs.readFileSync(path.join(__dirname, '..', 'admin-ui', 'js', 'adminApp.js'), 'utf8');
  const adminIds = [...adminAppJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.ok(adminIds.length > 0);
  for (const id of adminIds) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Thiếu id="${id}" trong admin-ui/admin.html`);
  }

  // LỖI 3: Đảm bảo dealCardView.js không tự úp bài khi trình duyệt co giãn thanh địa chỉ (resize)
  const dealCardJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'player', 'dealCardView.js'), 'utf8');
  assert.equal(/addEventListener\(\s*['"]resize['"]/.test(dealCardJs), false);
  assert.equal(/addEventListener\(\s*['"]orientationchange['"]/.test(dealCardJs), true);
  assert.equal(/addEventListener\(\s*['"]blur['"]/.test(dealCardJs), true);
  assert.equal(/addEventListener\(\s*['"]visibilitychange['"]/.test(dealCardJs), true);
});

test('Chuẩn hóa tên và bỏ dấu tiếng Việt (kể cả đ/Đ và bỏ toàn bộ khoảng trắng)', () => {
  assert.equal(cleanDisplayName('  Nguyễn   Văn   A  '), 'Nguyễn Văn A');
  assert.equal(normalizeNameForCompare('Minh Anh'), normalizeNameForCompare('MinhAnh'));
  assert.equal(normalizeNameForCompare('Đặng Thị Ánh'), 'dangthianh');
});

test('Bảo mật Admin HTTP & Socket.IO handshake chặn tunnel/proxy, IP LAN và Host lạ', async () => {
  const srv = createIsolatedAppServer();
  await new Promise((resolve) => srv.httpServer.listen(0, '0.0.0.0', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://localhost:${port}`;

  try {
    // 1. Truy cập hợp lệ từ localhost (player & admin assets)
    for (const p of ['/', '/css/base.css', '/css/player.css', '/js/common/uiHelpers.js', '/js/common/socketClient.js', '/js/player/dealCardView.js', '/js/player/playerApp.js']) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
    }
    for (const p of ['/admin', '/admin/', '/admin/admin.css', '/admin/js/adminApp.js']) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
    }

    const okRes = await fetch(`${baseUrl}/api/admin/bootstrap`);
    assert.equal(okRes.status, 200);
    const bootstrap = await okRes.json();
    assert.ok(bootstrap.adminToken);

    // 2. Chặn tất cả đường dẫn admin khi có proxy/tunnel headers
    for (const badHeaders of [
      { 'X-Forwarded-For': '203.0.113.10' },
      { 'Cf-Connecting-Ip': '198.51.100.7' },
      { 'Forwarded': 'for=1.2.3.4' },
      { 'X-Real-Ip': '1.2.3.4' }
    ]) {
      for (const p of ['/admin', '/admin/admin.html', '/admin/js/adminApp.js', '/api/admin/bootstrap']) {
        const res = await fetch(`${baseUrl}${p}`, { headers: badHeaders });
        assert.equal(res.status, 403, `Phải chặn 403 cho ${p} với header ${Object.keys(badHeaders)[0]}`);
        if (p.startsWith('/api/')) {
          const errJson = await res.json();
          assert.ok(errJson.error, `API ${p} bị chặn phải trả JSON { error }`);
        }
      }
    }

    // 3. Chặn nếu Host không phải localhost/127.0.0.1
    const hostRes = await rawHttpGet('127.0.0.1', port, '/admin', {
      Host: 'ma-soi-test.trycloudflare.com'
    });
    assert.equal(hostRes.status, 403);

    // 4. Kiểm tra truy cập qua IP LAN thật (nếu máy có card LAN/Wi-Fi): / phải vào được (200), /admin phải bị chặn (403)
    const lanIps = getLocalIPv4Addresses();
    if (lanIps.length > 0) {
      const lanIp = lanIps[0].address;
      const lanPlayer = await rawHttpGet(lanIp, port, '/', { Host: `${lanIp}:${port}` });
      assert.equal(lanPlayer.status, 200);
      const lanAdmin = await rawHttpGet(lanIp, port, '/admin', { Host: `${lanIp}:${port}` });
      assert.equal(lanAdmin.status, 403);
    }

    // 5. Socket.IO /admin từ chối nếu sai adminToken
    const badTokenSocket = ioClient(`${baseUrl}/admin`, {
      auth: { adminToken: 'wrong-token' },
      reconnection: false
    });
    const badErr = await waitForEvent(badTokenSocket, 'connect_error');
    assert.match(badErr.message, /không hợp lệ/i);
    badTokenSocket.close();

    // 6. Socket.IO /admin từ chối ngay tại handshake nếu có Cf-Connecting-Ip dù đúng token
    const proxiedSocket = ioClient(`${baseUrl}/admin`, {
      auth: { adminToken: bootstrap.adminToken },
      extraHeaders: { 'Cf-Connecting-Ip': '198.51.100.7' },
      reconnection: false
    });
    const proxyErr = await waitForEvent(proxiedSocket, 'connect_error');
    assert.match(proxyErr.message, /proxy|đường hầm/i);
    proxiedSocket.close();
  } finally {
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
  }
});

test('Luồng Mốc 1 đầy đủ: Tạo phòng, QR, khóa/mở, giữ chỗ, rời/đuổi, CHIA BÀI, chơi lại & đóng phòng cũ', async () => {
  const srv = createIsolatedAppServer();
  await new Promise((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = srv.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const sockets = [];
  try {
    const boot = await (await fetch(`${baseUrl}/api/admin/bootstrap`)).json();

    const adminSocket = ioClient(`${baseUrl}/admin`, {
      auth: { adminToken: boot.adminToken },
      reconnection: false
    });
    sockets.push(adminSocket);
    await waitForEvent(adminSocket, 'connect');

    // Tạo phòng chế độ CHIA BÀI tối đa 4 người
    const roomStatePromise = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:create_room', { mode: 'deal', maxPlayers: 4 });
    const createdState = await roomStatePromise;

    const code = createdState.room.code;
    assert.ok(code.length >= 4 && code.length <= 6);
    assert.ok(createdState.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(createdState.joinUrl.includes(`?room=${code}`));

    // Kiểm tra chuẩn hóa URL tunnel cho QR khi không gõ https://
    const qrUpdatedWait = waitForEvent(adminSocket, 'admin:room_state');
    adminSocket.emit('admin:set_qr_base_url', { code, baseUrl: 'demo-wolf.trycloudflare.com/' });
    const qrUpdated = await qrUpdatedWait;
    assert.equal(qrUpdated.joinUrl, `https://demo-wolf.trycloudflare.com/?room=${code}`);

    // 4 người chơi vào phòng (kiểm tra cả roomSnapshot chỉ chứa publicId, tuyệt đối không lộ sessionId)
    const names = ['An', 'Bình', 'Chi', 'Dũng'];
    const players = [];
    for (const name of names) {
      const pSocket = ioClient(baseUrl, { reconnection: false });
      sockets.push(pSocket);
      await waitForEvent(pSocket, 'connect');
      const joinedPromise = waitForEvent(pSocket, 'player:joined');
      const updatedPromise = waitForEvent(pSocket, 'room:updated');
      pSocket.emit('player:join_room', { code, realName: name });
      const joined = await joinedPromise;
      const updated = await updatedPromise;

      for (const snap of [joined.roomSnapshot, updated.roomSnapshot]) {
        assert.equal(
          snap.players.every((pl) => pl.publicId && pl.sessionId === undefined && pl.roleId === undefined && pl.role === undefined),
          true
        );
      }
      assert.equal(joined.self.sessionId, undefined);
      assert.ok(joined.self.publicId);

      players.push({ name, socket: pSocket, sessionId: joined.sessionId, publicId: joined.publicId });
    }

    // LỖI 2a: Một socket đang ở trong phòng gửi player:join_room lần nữa -> phải từ chối
    const multiJoinErrWait = waitForEvent(players[0].socket, 'player:join_error');
    players[0].socket.emit('player:join_room', { code, realName: 'Giả Mạo' });
    const multiJoinErr = await multiJoinErrWait;
    assert.equal(multiJoinErr.message, 'Bạn đã ở trong phòng.');

    // Người thứ 5 vào phòng đủ người -> bị từ chối
    const fullSocket = ioClient(baseUrl, { reconnection: false });
    sockets.push(fullSocket);
    await waitForEvent(fullSocket, 'connect');
    const fullErrWait = waitForEvent(fullSocket, 'player:join_error');
    fullSocket.emit('player:join_room', { code, realName: 'Khách' });
    const fullErr = await fullErrWait;
    assert.match(fullErr.message, /đủ/i);

    // Đuổi người chơi "Dũng"
    const kickedWait = waitForEvent(players[3].socket, 'player:kicked');
    adminSocket.emit('admin:kick_player', { code, targetSessionId: players[3].sessionId });
    await kickedWait;

    // Khóa phòng -> người mới không vào được
    const lockWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.locked === true);
    adminSocket.emit('admin:toggle_lock', { code, locked: true });
    await lockWait;

    const lockedErrWait = waitForEvent(fullSocket, 'player:join_error');
    fullSocket.emit('player:join_room', { code, realName: 'Em' });
    const lockedErr = await lockedErrWait;
    assert.match(lockedErr.message, /khóa/i);

    // Mở khóa -> "Em" vào thành công, sau đó tự rời rồi vào lại bằng "Em"
    const unlockWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.locked === false);
    adminSocket.emit('admin:toggle_lock', { code, locked: false });
    await unlockWait;

    const emJoinedWait = waitForEvent(fullSocket, 'player:joined');
    fullSocket.emit('player:join_room', { code, realName: 'Em' });
    const emJoined = await emJoinedWait;

    const leftWait = waitForEvent(fullSocket, 'player:left');
    fullSocket.emit('player:leave_room', { code, sessionId: emJoined.sessionId });
    await leftWait;

    const emRejoinWait = waitForEvent(fullSocket, 'player:joined');
    fullSocket.emit('player:join_room', { code, realName: 'Em' });
    const emRejoined = await emRejoinWait;
    const activePlayers = [players[0], players[1], players[2], { name: 'Em', socket: fullSocket, sessionId: emRejoined.sessionId }];

    // Thử cập nhật deckConfig có role không hợp lệ + sai tổng số lá bài -> báo lỗi rõ ràng
    const deckUpdateWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.totalDeckCards === 2
    );
    adminSocket.emit('admin:update_settings', {
      code,
      deckConfig: { werewolf: 1, villager: 1, invalid_role: 99, __proto__: 1 }
    });
    const badDeckState = await deckUpdateWait;
    assert.equal(badDeckState.room.totalDeckCards, 2);

    const startErrWait = waitForEvent(adminSocket, 'admin:error');
    adminSocket.emit('admin:start_game', { code });
    const startErr = await startErrWait;
    assert.match(startErr.message, /Tổng số lá bài/);

    // Gợi ý bộ vai 4 người và bắt đầu chia bài
    const suggestWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.totalDeckCards === 4);
    adminSocket.emit('admin:suggest_deck', { code, playerCount: 4 });
    const suggested = await suggestWait;
    assert.equal(suggested.room.totalDeckCards, 4);

    const dealPromises = activePlayers.map((p) => waitForEvent(p.socket, 'deal:assigned'));
    const adminAfterDealWait = waitForEvent(
      adminSocket,
      'admin:room_state',
      (s) => s.room.status === 'dealt'
    );
    adminSocket.emit('admin:start_game', { code });

    const dealtCards = await Promise.all(dealPromises);
    const adminAfterDeal = await adminAfterDealWait;

    assert.equal(dealtCards.length, 4);
    assert.ok(dealtCards.every((d) => d.role && d.role.id && d.role.name));
    assert.equal(adminAfterDeal.narratorReveal, false);
    assert.equal(adminAfterDeal.room.players.every((p) => p.role === null), true);

    // LỖI 1b: Người chơi B dùng publicId của A hoặc sessionId đoán/giả mạo không nhận được vai của A
    const attackerSocket = ioClient(baseUrl, { reconnection: false });
    sockets.push(attackerSocket);
    await waitForEvent(attackerSocket, 'connect');
    let attackerGotRole = false;
    attackerSocket.on('deal:assigned', () => {
      attackerGotRole = true;
    });
    const spoofErr1Wait = waitForEvent(attackerSocket, 'player:join_error');
    attackerSocket.emit('player:join_room', {
      code,
      sessionId: activePlayers[0].publicId,
      realName: 'Kẻ Tấn Công'
    });
    await spoofErr1Wait;

    const spoofErr2Wait = waitForEvent(attackerSocket, 'player:join_error');
    attackerSocket.emit('player:join_room', {
      code,
      sessionId: 'sess_guessed_0000000000',
      realName: 'Kẻ Tấn Công'
    });
    await spoofErr2Wait;
    assert.equal(attackerGotRole, false);

    // Kiểm tra reconnect khi phòng đã khóa/chia bài vẫn trả đúng lá bài cũ
    const firstPlayerOldRole = dealtCards[0].role.id;
    activePlayers[0].socket.close();

    const reconnectSocket = ioClient(baseUrl, { reconnection: false });
    sockets.push(reconnectSocket);
    await waitForEvent(reconnectSocket, 'connect');
    const recJoinedWait = waitForEvent(reconnectSocket, 'player:joined');
    const recDealWait = waitForEvent(reconnectSocket, 'deal:assigned');
    reconnectSocket.emit('player:join_room', {
      code,
      sessionId: activePlayers[0].sessionId,
      realName: activePlayers[0].name
    });
    const recJoined = await recJoinedWait;
    const recDeal = await recDealWait;
    assert.equal(recJoined.reconnected, true);
    assert.equal(recDeal.role.id, firstPlayerOldRole);

    // Admin hiện bảng vai Quản trò -> reset về sảnh chờ chơi ván mới
    const revealWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.narratorReveal === true);
    adminSocket.emit('admin:toggle_narrator_reveal', { code, reveal: true });
    const revealedState = await revealWait;
    assert.equal(revealedState.narratorReveal, true);
    assert.equal(revealedState.room.players.every((p) => p.role && p.role.name), true);

    const resetWait = waitForEvent(reconnectSocket, 'game:reset_to_lobby');
    const adminResetWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.status === 'lobby');
    adminSocket.emit('admin:reset_to_lobby', { code });
    await resetWait;
    const adminReset = await adminResetWait;
    assert.equal(adminReset.room.status, 'lobby');
    assert.equal(adminReset.narratorReveal, false);

    // Tạo phòng mới -> người chơi ở phòng cũ nhận thông báo đóng phòng và có thể dùng lại chính socket đó vào phòng mới
    const closedWait = waitForEvent(reconnectSocket, 'room:closed');
    const newRoomWait = waitForEvent(adminSocket, 'admin:room_state', (s) => s.room.code !== code);
    adminSocket.emit('admin:create_room', { mode: 'deal', maxPlayers: 6 });
    await closedWait;
    const newRoomState = await newRoomWait;
    assert.notEqual(newRoomState.room.code, code);

    // LỖI 2b: Chính socket từng ở phòng cũ giờ đã đóng phải được phép vào phòng mới
    const rejoinNewRoomWait = waitForEvent(reconnectSocket, 'player:joined');
    reconnectSocket.emit('player:join_room', { code: newRoomState.room.code, realName: 'An Mới' });
    const rejoinedNew = await rejoinNewRoomWait;
    assert.equal(rejoinedNew.roomSnapshot.code, newRoomState.room.code);
  } finally {
    sockets.forEach((s) => s.close());
    srv.io.close();
    await new Promise((resolve) => srv.httpServer.close(resolve));
  }
});
