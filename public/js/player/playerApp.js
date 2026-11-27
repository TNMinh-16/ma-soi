/**
 * Điều phối màn hình phía điện thoại Người chơi (Mốc 1: Vào phòng, giữ chỗ, Chế độ CHIA BÀI).
 */
(function initPlayerApp() {
  const socket = window.SocketClient.createPlayerSocket();

  // Các khu vực màn hình
  const viewJoin = document.getElementById('view-join');
  const viewLobby = document.getElementById('view-lobby');
  const viewDeal = document.getElementById('view-deal');

  // Phần tử DOM màn Vào phòng
  const joinForm = document.getElementById('join-form');
  const inputRoomCode = document.getElementById('input-room-code');
  const inputRealName = document.getElementById('input-real-name');
  const joinErrorBox = document.getElementById('join-error');
  const resumeBox = document.getElementById('resume-box');
  const btnResumeLast = document.getElementById('btn-resume-last');
  const btnClearResume = document.getElementById('btn-clear-resume');

  // Thanh trạng thái trên cùng
  const connBadge = document.getElementById('conn-badge');
  const wakeBtn = document.getElementById('btn-wakelock');

  // Phần tử DOM Sảnh chờ
  const lobbyRoomCode = document.getElementById('lobby-room-code');
  const lobbyModeBadge = document.getElementById('lobby-mode-badge');
  const lobbyLockBadge = document.getElementById('lobby-lock-badge');
  const lobbyPlayerCount = document.getElementById('lobby-player-count');
  const lobbyPlayerList = document.getElementById('lobby-player-list');
  const btnLeaveRoom = document.getElementById('btn-leave-room');

  // Phần tử DOM Chế độ Chia bài
  const dealRoomCode = document.getElementById('deal-room-code');
  const dealPlayerName = document.getElementById('deal-player-name');
  const dealCardEl = document.getElementById('deal-secret-card');
  const btnQuickHide = document.getElementById('btn-quick-hide');
  const dealStatusText = document.getElementById('deal-status-text');

  // Trạng thái hiện tại của người chơi
  let currentSession = null; // { code, sessionId, realName, displayName }
  let currentRoom = null;

  const wakeManager = new window.UiHelpers.WakeLockManager(({ supported, active }) => {
    if (!wakeBtn) return;
    if (!supported) {
      wakeBtn.textContent = '💡 Tự tắt màn hình: mặc định máy';
      wakeBtn.disabled = true;
      return;
    }
    wakeBtn.disabled = false;
    wakeBtn.textContent = active ? '🔆 Giữ sáng màn hình: BẬT' : '🌙 Giữ sáng màn hình: TẮT';
    wakeBtn.className = active ? 'btn btn-sm btn-success' : 'btn btn-sm btn-secondary';
  });

  if (wakeBtn) {
    wakeBtn.addEventListener('click', () => {
      if (wakeManager.wanted) {
        wakeManager.disable();
      } else {
        wakeManager.enable();
      }
    });
  }

  const dealCardCtrl = window.DealCardView.createDealCardController({
    cardEl: dealCardEl,
    quickHideBtn: btnQuickHide,
    statusTextEl: dealStatusText
  });

  function showView(viewName) {
    viewJoin.classList.toggle('hidden', viewName !== 'join');
    viewLobby.classList.toggle('hidden', viewName !== 'lobby');
    viewDeal.classList.toggle('hidden', viewName !== 'deal');
    if (viewName !== 'deal') {
      dealCardCtrl.forceHide();
    }
  }

  function showJoinError(msg) {
    if (!msg) {
      joinErrorBox.classList.add('hidden');
      joinErrorBox.textContent = '';
      return;
    }
    joinErrorBox.textContent = msg;
    joinErrorBox.classList.remove('hidden');
  }

  function renderLobby(roomSnapshot) {
    if (!roomSnapshot) return;
    currentRoom = roomSnapshot;
    lobbyRoomCode.textContent = roomSnapshot.code;
    lobbyModeBadge.textContent = roomSnapshot.mode === 'deal' ? 'Chế độ: Chia bài' : 'Chế độ: Online';
    lobbyLockBadge.textContent = roomSnapshot.locked ? '🔒 Đã khóa' : '🔓 Đang mở';
    lobbyLockBadge.className = `badge ${roomSnapshot.locked ? 'badge-warn' : 'badge-success'}`;
    lobbyPlayerCount.textContent = `${roomSnapshot.playerCount} / ${roomSnapshot.maxPlayers} người`;

    lobbyPlayerList.innerHTML = roomSnapshot.players
      .map((p) => {
        const isMe = currentSession && p.sessionId === currentSession.sessionId;
        const dotClass = p.connected ? 'dot-online' : 'dot-offline';
        const statusText = p.connected ? 'Đang online' : 'Mất kết nối';
        return `
          <li class="player-list-item ${isMe ? 'is-me' : ''}">
            <span>
              <span class="dot ${dotClass}"></span>
              <strong>${window.UiHelpers.escapeHtml(p.displayName)}</strong>
              ${isMe ? '<span class="badge" style="margin-left:0.35rem;">Bạn</span>' : ''}
            </span>
            <span class="muted">${statusText}</span>
          </li>
        `;
      })
      .join('');

    btnLeaveRoom.classList.toggle('hidden', roomSnapshot.status !== 'lobby');
  }

  function attemptJoin({ code, sessionId, realName }) {
    showJoinError('');
    const upperCode = String(code || '').trim().toUpperCase();
    socket.emit('player:join_room', {
      code: upperCode,
      sessionId: sessionId || undefined,
      realName
    });
  }

  // Đọc tham số ?room= từ QR hoặc tải lại trang
  const urlParams = new URLSearchParams(window.location.search);
  const queryRoom = (urlParams.get('room') || '').trim().toUpperCase();

  if (queryRoom) {
    inputRoomCode.value = queryRoom;
    const saved = window.UiHelpers.loadPlayerSession(queryRoom);
    if (saved && saved.sessionId) {
      inputRealName.value = saved.realName || '';
      currentSession = { code: queryRoom, ...saved };
    }
  } else {
    const lastRoom = window.UiHelpers.getLastRoomCode();
    const lastSaved = lastRoom ? window.UiHelpers.loadPlayerSession(lastRoom) : null;
    if (lastRoom && lastSaved && lastSaved.sessionId) {
      resumeBox.classList.remove('hidden');
      btnResumeLast.textContent = `Vào lại phòng ${lastRoom} (${lastSaved.displayName || lastSaved.realName})`;
      btnResumeLast.onclick = () => {
        wakeManager.enable();
        attemptJoin({
          code: lastRoom,
          sessionId: lastSaved.sessionId,
          realName: lastSaved.realName
        });
      };
      btnClearResume.onclick = () => {
        window.UiHelpers.clearPlayerSession(lastRoom);
        resumeBox.classList.add('hidden');
      };
    }
  }

  // Gửi form vào phòng
  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    wakeManager.enable();
    const code = inputRoomCode.value.trim().toUpperCase();
    const realName = inputRealName.value.trim().replace(/\s+/g, ' ');
    const saved = window.UiHelpers.loadPlayerSession(code);

    // Chỉ tái sử dụng sessionId nếu khớp đúng tên cũ trong phòng này
    const savedName = (saved?.realName || '').trim().replace(/\s+/g, ' ');
    const sessionId = saved && saved.sessionId && (!realName || savedName === realName) ? saved.sessionId : undefined;
    attemptJoin({ code, sessionId, realName });
  });

  btnLeaveRoom.addEventListener('click', () => {
    if (!currentSession) return;
    socket.emit('player:leave_room', {
      code: currentSession.code,
      sessionId: currentSession.sessionId
    });
  });

  // === SỰ KIỆN SOCKET.IO ===
  socket.on('connect', () => {
    connBadge.textContent = '🟢 Đã kết nối';
    connBadge.className = 'badge badge-success';

    // Tự động khôi phục vị trí nếu vừa mất Wi-Fi hoặc vừa tải lại trang có ?room=
    if (currentSession && currentSession.code && currentSession.sessionId) {
      attemptJoin({
        code: currentSession.code,
        sessionId: currentSession.sessionId,
        realName: currentSession.realName
      });
    }
  });

  socket.on('disconnect', () => {
    connBadge.textContent = '🟠 Đang kết nối lại...';
    connBadge.className = 'badge badge-warn';
  });

  socket.on('player:joined', ({ sessionId, roomSnapshot, self }) => {
    currentSession = {
      code: roomSnapshot.code,
      sessionId,
      realName: self.realName,
      displayName: self.displayName
    };
    window.UiHelpers.savePlayerSession(roomSnapshot.code, currentSession);

    // Gắn ?room=CODE lên thanh địa chỉ để khi F5 trình duyệt nhớ đúng phòng
    const targetUrl = `/?room=${encodeURIComponent(roomSnapshot.code)}`;
    if (window.location.search !== `?room=${encodeURIComponent(roomSnapshot.code)}`) {
      window.history.replaceState(null, '', targetUrl);
    }

    resumeBox.classList.add('hidden');
    showJoinError('');
    renderLobby(roomSnapshot);

    if (roomSnapshot.mode === 'deal' && roomSnapshot.status === 'dealt') {
      dealRoomCode.textContent = roomSnapshot.code;
      dealPlayerName.textContent = self.displayName;
      showView('deal');
    } else {
      showView('lobby');
    }
  });

  socket.on('player:join_error', ({ message }) => {
    // Nếu phiên cũ không còn tồn tại (phòng đóng hoặc bị đuổi), xóa session cũ
    if (currentSession && currentSession.code) {
      if (message.includes('không tồn tại') || message.includes('mời ra')) {
        window.UiHelpers.clearPlayerSession(currentSession.code);
        currentSession = null;
      }
    }
    showView('join');
    showJoinError(message || 'Không thể vào phòng.');
  });

  socket.on('player:left', () => {
    if (currentSession) {
      window.UiHelpers.clearPlayerSession(currentSession.code);
    }
    currentSession = null;
    currentRoom = null;
    resumeBox.classList.add('hidden');
    window.history.replaceState(null, '', '/');
    showView('join');
  });

  socket.on('player:kicked', ({ reason }) => {
    if (currentSession) {
      window.UiHelpers.clearPlayerSession(currentSession.code);
    }
    currentSession = null;
    currentRoom = null;
    resumeBox.classList.add('hidden');
    window.history.replaceState(null, '', '/');
    dealCardCtrl.clear();
    showView('join');
    showJoinError(reason || 'Bạn đã bị mời ra khỏi phòng.');
  });

  socket.on('room:closed', ({ message }) => {
    if (currentSession) {
      window.UiHelpers.clearPlayerSession(currentSession.code);
    }
    currentSession = null;
    currentRoom = null;
    resumeBox.classList.add('hidden');
    window.history.replaceState(null, '', '/');
    dealCardCtrl.clear();
    showView('join');
    showJoinError(message || 'Phòng đã đóng.');
  });

  socket.on('room:updated', ({ roomSnapshot }) => {
    renderLobby(roomSnapshot);
  });

  socket.on('deal:assigned', ({ role }) => {
    if (!currentSession) return;
    dealRoomCode.textContent = currentSession.code;
    dealPlayerName.textContent = currentSession.displayName;
    dealCardCtrl.setRole(role);
    showView('deal');
    window.UiHelpers.triggerAlertFeedback([160, 70, 160]);
  });

  socket.on('game:reset_to_lobby', () => {
    dealCardCtrl.clear();
    if (currentRoom) {
      currentRoom.status = 'lobby';
      renderLobby(currentRoom);
    }
    showView('lobby');
  });
})();
