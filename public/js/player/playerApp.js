/**
 * Điều phối màn hình phía điện thoại Người chơi (Mốc 1: Chia bài + Mốc 2: Chế độ Online).
 */
(function initPlayerApp() {
  const socket = window.SocketClient.createPlayerSocket();

  // Các khu vực màn hình
  const viewJoin = document.getElementById('view-join');
  const viewLobby = document.getElementById('view-lobby');
  const viewNameConflict = document.getElementById('view-name-conflict');
  const viewDeal = document.getElementById('view-deal');
  const viewOnline = document.getElementById('view-online');
  const viewEnded = document.getElementById('view-ended');

  // Phần tử DOM màn Vào phòng
  const joinForm = document.getElementById('join-form');
  const inputRoomCode = document.getElementById('input-room-code');
  const inputRealName = document.getElementById('input-real-name');
  const joinNicknameGroup = document.getElementById('join-nickname-group');
  const inputNickname = document.getElementById('input-nickname');
  const joinErrorBox = document.getElementById('join-error');
  const resumeBox = document.getElementById('resume-box');
  const btnResumeLast = document.getElementById('btn-resume-last');
  const btnClearResume = document.getElementById('btn-clear-resume');

  // Form sửa tên khi bị báo xung đột trước ván
  const conflictForm = document.getElementById('conflict-form');
  const conflictErrorBox = document.getElementById('conflict-error');
  const conflictRealName = document.getElementById('conflict-real-name');
  const conflictNicknameGroup = document.getElementById('conflict-nickname-group');
  const conflictNickname = document.getElementById('conflict-nickname');

  // Thanh trạng thái trên cùng
  const connBadge = document.getElementById('conn-badge');
  const soundToggleBtn = document.getElementById('btn-sound-toggle');
  const wakeBtn = document.getElementById('btn-wakelock');
  const playerTtsSubtitle = document.getElementById('player-tts-subtitle');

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

  let currentSession = null; // { code, sessionId, publicId, realName, nickname, displayName }
  let currentRoom = null;
  let lastPlayedPhase = null;
  let suppressReconnectPhaseSound = false;
  let suppressReconnectEndedSound = false;

  function applySkyTheme(mode) {
    document.body.classList.remove('theme-night', 'theme-day', 'theme-dusk');
    if (mode === 'day') {
      document.body.classList.add('theme-day');
    } else if (mode === 'dusk') {
      document.body.classList.add('theme-dusk');
    } else {
      document.body.classList.add('theme-night');
    }
  }

  function updateSoundButtonUi() {
    if (!soundToggleBtn || !window.SoundEngine) return;
    const muted = window.SoundEngine.isMuted();
    soundToggleBtn.textContent = muted ? '🔇 Âm thanh: TẮT' : '🔊 Âm thanh: BẬT';
    soundToggleBtn.className = muted ? 'btn btn-sm btn-secondary' : 'btn btn-sm btn-success';
  }

  // Mở khóa Web Audio ở lần chạm đầu tiên trên điện thoại
  document.addEventListener(
    'pointerdown',
    () => {
      window.SoundEngine?.unlock();
    },
    { once: true }
  );

  if (soundToggleBtn && window.SoundEngine) {
    updateSoundButtonUi();
    soundToggleBtn.addEventListener('click', () => {
      window.SoundEngine.unlock();
      window.SoundEngine.toggleMuted();
      updateSoundButtonUi();
    });
  }

  applySkyTheme('night');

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

  const onlineCtrl = window.GameViews.createOnlineGameController({ socket });

  function showView(viewName) {
    viewJoin.classList.toggle('hidden', viewName !== 'join');
    viewLobby.classList.toggle('hidden', viewName !== 'lobby');
    viewNameConflict.classList.toggle('hidden', viewName !== 'conflict');
    viewDeal.classList.toggle('hidden', viewName !== 'deal');
    viewOnline.classList.toggle('hidden', viewName !== 'online');
    viewEnded.classList.toggle('hidden', viewName !== 'ended');
    if (viewName === 'ended') {
      applySkyTheme('day');
    } else if (viewName !== 'online') {
      applySkyTheme('night');
    }
    if (viewName !== 'deal') {
      dealCardCtrl.forceHide();
    }
  }

  function showJoinError(msg, field) {
    if (!msg) {
      joinErrorBox.classList.add('hidden');
      joinErrorBox.textContent = '';
      return;
    }
    if (field === 'nickname') {
      joinNicknameGroup.classList.remove('hidden');
      inputNickname.required = true;
    }
    joinErrorBox.textContent = msg;
    joinErrorBox.classList.remove('hidden');
  }

  function applyRoomMetaToJoinForm(meta) {
    if (!meta) return;
    const needNick = meta.mode === 'online' && meta.nameMode === 'nickname';
    joinNicknameGroup.classList.toggle('hidden', !needNick);
    inputNickname.required = needNick;
  }

  function renderLobby(roomSnapshot) {
    if (!roomSnapshot) return;
    currentRoom = roomSnapshot;
    lobbyRoomCode.textContent = roomSnapshot.code;
    if (roomSnapshot.mode === 'online') {
      lobbyModeBadge.textContent =
        roomSnapshot.nameMode === 'nickname' ? 'Online • Nickname' : 'Online • Tên thật';
    } else {
      lobbyModeBadge.textContent = 'Chế độ: Chia bài';
    }
    lobbyLockBadge.textContent = roomSnapshot.locked ? '🔒 Đã khóa' : '🔓 Đang mở';
    lobbyLockBadge.className = `badge ${roomSnapshot.locked ? 'badge-warn' : 'badge-success'}`;
    lobbyPlayerCount.textContent = `${roomSnapshot.playerCount} / ${roomSnapshot.maxPlayers} người`;

    lobbyPlayerList.innerHTML = roomSnapshot.players
      .map((p) => {
        const isMe = currentSession && p.publicId === currentSession.publicId;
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

  function attemptJoin({ code, sessionId, realName, nickname }) {
    showJoinError('');
    const upperCode = String(code || '').trim().toUpperCase();
    socket.emit('player:join_room', {
      code: upperCode,
      sessionId: sessionId || undefined,
      realName,
      nickname
    });
  }

  // Tự kiểm tra kiểu phòng khi gõ mã phòng (để tự hiện ô Nickname nếu phòng dùng Nickname)
  inputRoomCode.addEventListener('input', () => {
    const code = inputRoomCode.value.trim().toUpperCase();
    if (code.length >= 4) {
      socket.emit('player:check_room', { code });
    }
  });

  // Đọc tham số ?room= từ QR hoặc tải lại trang
  const urlParams = new URLSearchParams(window.location.search);
  const queryRoom = (urlParams.get('room') || '').trim().toUpperCase();

  if (queryRoom) {
    inputRoomCode.value = queryRoom;
    socket.emit('player:check_room', { code: queryRoom });
    const saved = window.UiHelpers.loadPlayerSession(queryRoom);
    if (saved && saved.sessionId) {
      inputRealName.value = saved.realName || '';
      if (saved.nickname) inputNickname.value = saved.nickname;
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
          realName: lastSaved.realName,
          nickname: lastSaved.nickname
        });
      };
      btnClearResume.onclick = () => {
        window.UiHelpers.clearPlayerSession(lastRoom);
        resumeBox.classList.add('hidden');
      };
    }
  }

  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    wakeManager.enable();
    const code = inputRoomCode.value.trim().toUpperCase();
    const realName = inputRealName.value.trim().replace(/\s+/g, ' ');
    const nickname = inputNickname.value.trim().replace(/\s+/g, ' ');
    const saved = window.UiHelpers.loadPlayerSession(code);

    const savedName = (saved?.realName || '').trim().replace(/\s+/g, ' ');
    const sessionId =
      saved && saved.sessionId && (!realName || savedName === realName) ? saved.sessionId : undefined;
    attemptJoin({ code, sessionId, realName, nickname });
  });

  conflictForm.addEventListener('submit', (e) => {
    e.preventDefault();
    socket.emit('player:update_names', {
      realName: conflictRealName.value,
      nickname: conflictNickname.value
    });
  });

  btnLeaveRoom.addEventListener('click', () => {
    if (!currentSession) return;
    socket.emit('player:leave_room');
  });

  // === SỰ KIỆN SOCKET.IO ===
  socket.on('connect', () => {
    connBadge.textContent = '🟢 Đã kết nối';
    connBadge.className = 'badge badge-success';

    if (inputRoomCode.value.trim().length >= 4) {
      socket.emit('player:check_room', { code: inputRoomCode.value.trim().toUpperCase() });
    }

    if (currentSession && currentSession.code && currentSession.sessionId) {
      attemptJoin({
        code: currentSession.code,
        sessionId: currentSession.sessionId,
        realName: currentSession.realName,
        nickname: currentSession.nickname
      });
    }
  });

  socket.on('disconnect', () => {
    connBadge.textContent = '🟠 Đang kết nối lại...';
    connBadge.className = 'badge badge-warn';
  });

  socket.on('player:room_meta', ({ meta }) => {
    applyRoomMetaToJoinForm(meta);
  });

  socket.on('player:joined', ({ sessionId, publicId, reconnected, roomSnapshot, self }) => {
    currentSession = {
      code: roomSnapshot.code,
      sessionId,
      publicId: self.publicId || publicId,
      realName: self.realName,
      nickname: self.nickname || '',
      displayName: self.displayName
    };
    suppressReconnectPhaseSound = Boolean(reconnected && roomSnapshot.status === 'playing');
    suppressReconnectEndedSound = Boolean(reconnected && roomSnapshot.status === 'ended');
    window.UiHelpers.savePlayerSession(roomSnapshot.code, currentSession);

    const targetUrl = `/?room=${encodeURIComponent(roomSnapshot.code)}`;
    if (window.location.search !== `?room=${encodeURIComponent(roomSnapshot.code)}`) {
      window.history.replaceState(null, '', targetUrl);
    }

    resumeBox.classList.add('hidden');
    showJoinError('');
    renderLobby(roomSnapshot);
    onlineCtrl.setSelfInfo({
      publicId: currentSession.publicId,
      displayName: currentSession.displayName,
      alive: self.alive
    });

    if (roomSnapshot.mode === 'deal' && roomSnapshot.status === 'dealt') {
      dealRoomCode.textContent = roomSnapshot.code;
      dealPlayerName.textContent = self.displayName;
      showView('deal');
    } else if (roomSnapshot.mode === 'online' && roomSnapshot.status === 'playing') {
      showView('online');
    } else if (roomSnapshot.mode === 'online' && roomSnapshot.status === 'ended') {
      showView('ended');
    } else {
      showView('lobby');
    }
  });

  socket.on('player:join_error', ({ message, field }) => {
    if (currentSession && currentSession.code) {
      if (message.includes('không tồn tại') || message.includes('mời ra')) {
        window.UiHelpers.clearPlayerSession(currentSession.code);
        currentSession = null;
      }
    }
    showView('join');
    showJoinError(message || 'Không thể vào phòng.', field);
  });

  socket.on('player:name_conflict', ({ field, message }) => {
    conflictErrorBox.textContent = message;
    conflictRealName.value = currentSession?.realName || '';
    conflictNickname.value = currentSession?.nickname || '';
    const isNick = currentRoom?.mode === 'online' && currentRoom?.nameMode === 'nickname';
    conflictNicknameGroup.classList.toggle('hidden', !isNick);
    conflictNickname.required = Boolean(isNick);
    showView('conflict');
    if (field === 'nickname') conflictNickname.focus();
  });

  socket.on('player:names_updated', ({ self }) => {
    if (currentSession) {
      currentSession.realName = self.realName;
      currentSession.nickname = self.nickname || '';
      currentSession.displayName = self.displayName;
      window.UiHelpers.savePlayerSession(currentSession.code, currentSession);
      onlineCtrl.setSelfInfo({
        publicId: currentSession.publicId,
        displayName: self.displayName
      });
    }
    showView('lobby');
  });

  socket.on('player:left', () => {
    if (currentSession) {
      window.UiHelpers.clearPlayerSession(currentSession.code);
    }
    currentSession = null;
    currentRoom = null;
    lastPlayedPhase = null;
    suppressReconnectPhaseSound = false;
    suppressReconnectEndedSound = false;
    window.SoundEngine?.showSubtitleBanner(playerTtsSubtitle, '');
    onlineCtrl.reset();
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
    lastPlayedPhase = null;
    suppressReconnectPhaseSound = false;
    suppressReconnectEndedSound = false;
    window.SoundEngine?.showSubtitleBanner(playerTtsSubtitle, '');
    onlineCtrl.reset();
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
    lastPlayedPhase = null;
    suppressReconnectPhaseSound = false;
    suppressReconnectEndedSound = false;
    window.SoundEngine?.showSubtitleBanner(playerTtsSubtitle, '');
    onlineCtrl.reset();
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

  // === SỰ KIỆN CHẾ ĐỘ ONLINE ===
  socket.on('game:your_role', (data) => {
    const isInitialAssign = viewOnline.classList.contains('hidden');
    if (isInitialAssign) {
      onlineCtrl.reset();
      lastPlayedPhase = null;
    }
    if (currentSession) {
      onlineCtrl.setSelfInfo({
        publicId: currentSession.publicId,
        displayName: currentSession.displayName,
        alive: true
      });
    }
    onlineCtrl.setRole(data);
    showView('online');
    window.UiHelpers.triggerAlertFeedback([160, 70, 160]);
  });

  socket.on('game:lover_assigned', (data) => {
    onlineCtrl.setLover(data);
  });

  socket.on('game:death_prompt', (data) => {
    showView('online');
    applySkyTheme('dusk');
    if (currentRoom?.settings?.soundEnabled !== false) {
      window.SoundEngine?.playBell();
    }
    onlineCtrl.handleDeathPrompt(data);
  });

  socket.on('game:phase_changed', (data) => {
    showView('online');
    const prevPhase = lastPlayedPhase;
    lastPlayedPhase = data.phase;
    const silentHydrate = suppressReconnectPhaseSound;
    suppressReconnectPhaseSound = false;

    if (data.phase === 'night') {
      applySkyTheme('night');
      if (!silentHydrate && prevPhase !== 'night' && currentRoom?.settings?.soundEnabled !== false) {
        window.SoundEngine?.playWolfHowl();
      }
    } else if (data.phase === 'death_action') {
      applySkyTheme('dusk');
      if (!silentHydrate && prevPhase !== 'death_action' && currentRoom?.settings?.soundEnabled !== false) {
        window.SoundEngine?.playBell();
      }
    } else {
      applySkyTheme('day');
      if (!silentHydrate && currentRoom?.settings?.soundEnabled !== false) {
        if (data.phase === 'day_discussion' && prevPhase !== 'day_discussion') {
          window.SoundEngine?.playRoosterCrow();
        } else if ((data.phase === 'day_vote' || data.phase === 'day_revote') && prevPhase !== data.phase) {
          if (prevPhase === 'night' || prevPhase === 'death_action') {
            window.SoundEngine?.playRoosterCrow();
          } else {
            window.SoundEngine?.playBell();
          }
        }
      }
    }

    onlineCtrl.updatePhase(data);
  });

  socket.on('game:tts_speak', ({ text, category }) => {
    if (!window.SoundEngine || !text) return;
    const shouldInterrupt = ['night_start', 'day_morning', 'day_discussion'].includes(category);
    window.SoundEngine.speakVietnamese(text, {
      interrupt: shouldInterrupt,
      onSubtitle: (msg, meta) => {
        window.SoundEngine.showSubtitleBanner(playerTtsSubtitle, msg, meta);
      }
    });
  });

  socket.on('game:night_step', (data) => {
    onlineCtrl.handleNightStep(data);
  });

  socket.on('game:wolf_sync', (data) => {
    onlineCtrl.renderWolfSync(data.votes);
  });

  socket.on('game:night_feedback', (data) => {
    onlineCtrl.addNightFeedback(data);
  });

  socket.on('game:my_vote_ack', ({ targetId }) => {
    onlineCtrl.handleMyVoteAck(targetId);
  });

  socket.on('game:vote_update', (data) => {
    onlineCtrl.handleVoteUpdate(data);
  });

  socket.on('game:chat_message', ({ message }) => {
    onlineCtrl.appendChatMessage(message);
  });

  socket.on('game:chat_history', ({ messages }) => {
    onlineCtrl.setChatHistory(messages);
  });

  socket.on('game:spectator_state', (data) => {
    onlineCtrl.updateSpectatorState(data);
  });

  socket.on('game:action_error', ({ message }) => {
    onlineCtrl.showError(message);
  });

  socket.on('game:ended', (data) => {
    lastPlayedPhase = 'ended';
    const silentEnded = suppressReconnectEndedSound;
    suppressReconnectEndedSound = false;
    onlineCtrl.renderEndedSummary(data);
    showView('ended');
    if (!silentEnded && !data.forcedByAdmin && currentRoom?.settings?.soundEnabled !== false && window.SoundEngine) {
      const me = (data.revealedPlayers || []).find((p) => p.publicId === currentSession?.publicId);
      if (me?.won) {
        window.SoundEngine.playVictory();
      } else {
        window.SoundEngine.playDefeat();
      }
    }
  });

  socket.on('game:reset_to_lobby', () => {
    lastPlayedPhase = null;
    suppressReconnectPhaseSound = false;
    suppressReconnectEndedSound = false;
    window.SoundEngine?.showSubtitleBanner(playerTtsSubtitle, '');
    dealCardCtrl.clear();
    onlineCtrl.reset();
    if (currentRoom) {
      currentRoom.status = 'lobby';
      renderLobby(currentRoom);
    }
    showView('lobby');
  });
})();
