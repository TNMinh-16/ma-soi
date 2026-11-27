/**
 * Logic Trang Admin (chỉ chạy được trên máy chủ nội bộ với adminToken hợp lệ).
 */
(function initAdminApp() {
  const esc = window.UiHelpers.escapeHtml;

  const adminSocketBadge = document.getElementById('admin-socket-badge');
  const adminSkyBadge = document.getElementById('admin-sky-badge');
  const btnAdminSound = document.getElementById('btn-admin-sound');
  const btnAdminTestTts = document.getElementById('btn-admin-test-tts');
  const adminTtsSubtitle = document.getElementById('admin-tts-subtitle');
  const adminErrorBox = document.getElementById('admin-error');
  const createModeSelect = document.getElementById('create-mode');
  const createNameModeWrap = document.getElementById('create-name-mode-wrap');
  const createNameModeSelect = document.getElementById('create-name-mode');
  const createMaxPlayersInput = document.getElementById('create-max-players');
  const btnCreateRoom = document.getElementById('btn-create-room');

  const roomSection = document.getElementById('room-dashboard');
  const displayRoomCode = document.getElementById('display-room-code');
  const displayRoomStatus = document.getElementById('display-room-status');
  const qrImage = document.getElementById('qr-image');
  const joinUrlInput = document.getElementById('join-url-input');
  const btnCopyLink = document.getElementById('btn-copy-link');
  const selectNetworkIp = document.getElementById('select-network-ip');
  const inputCustomBaseUrl = document.getElementById('input-custom-base-url');
  const btnUpdateQr = document.getElementById('btn-update-qr');

  const btnToggleLock = document.getElementById('btn-toggle-lock');
  const editMaxPlayers = document.getElementById('edit-max-players');
  const btnApplyMaxPlayers = document.getElementById('btn-apply-max-players');
  const adminPlayerCount = document.getElementById('admin-player-count');
  const adminConflictsBox = document.getElementById('admin-conflicts-box');
  const adminPlayerList = document.getElementById('admin-player-list');

  const deckCounterBadge = document.getElementById('deck-counter-badge');
  const btnSuggestDeck = document.getElementById('btn-suggest-deck');
  const deckListEl = document.getElementById('deck-list');
  const btnStartGame = document.getElementById('btn-start-game');
  const btnResetLobby = document.getElementById('btn-reset-lobby');

  // Cài đặt Online
  const onlineSettingsCard = document.getElementById('online-settings-card');
  const settingNameMode = document.getElementById('setting-name-mode');
  const settingVoiceMode = document.getElementById('setting-voice-mode');
  const settingSoundEnabled = document.getElementById('setting-sound-enabled');
  const settingDayChat = document.getElementById('setting-day-chat');
  const settingSpectator = document.getElementById('setting-spectator');
  const settingAllowSelfVote = document.getElementById('setting-allow-self-vote');
  const settingTieRule = document.getElementById('setting-tie-rule');
  const settingMinNight = document.getElementById('setting-min-night');
  const settingNightSec = document.getElementById('setting-night-sec');
  const settingDiscussionSec = document.getElementById('setting-discussion-sec');
  const settingVoteSec = document.getElementById('setting-vote-sec');
  const btnSaveOnlineSettings = document.getElementById('btn-save-online-settings');

  // Giám sát ván Online
  const onlineMonitorPanel = document.getElementById('online-monitor-panel');
  const monitorPhaseBadge = document.getElementById('monitor-phase-badge');
  const monitorTimer = document.getElementById('monitor-timer');
  const monitorVoteProgress = document.getElementById('monitor-vote-progress');
  const btnAdminSkipPhase = document.getElementById('btn-admin-skip-phase');
  const btnAdminForceEnd = document.getElementById('btn-admin-force-end');
  const monitorAnnouncement = document.getElementById('monitor-announcement');
  const monitorStepLabel = document.getElementById('monitor-step-label');
  const adminTimelineList = document.getElementById('admin-timeline-list');

  // Bảng vai Quản trò
  const narratorPanel = document.getElementById('narrator-panel');
  const btnToggleNarrator = document.getElementById('btn-toggle-narrator');
  const narratorTableWrap = document.getElementById('narrator-table-wrap');
  const narratorTableBody = document.getElementById('narrator-table-body');

  let adminSocket = null;
  let roleEditorCtrl = null;
  let statsViewCtrl = null;
  let allRoles = [];
  let currentRoom = null;
  let lastRenderedRoomCode = null;
  let lastAdminMonitorPhase = null;
  let hasHydratedAdminState = false;
  let onlineSettingsDirty = false;
  let pendingSettingsSaveToast = false;
  let serverPort = 3000;
  let narratorReveal = false;
  let monitorTimerInterval = null;

  function applyAdminSkyTheme(phase) {
    document.body.classList.remove('theme-night', 'theme-day', 'theme-dusk');
    if (phase === 'day_discussion' || phase === 'day_vote' || phase === 'day_revote' || phase === 'ended') {
      document.body.classList.add('theme-day');
      if (adminSkyBadge) adminSkyBadge.textContent = '☀️ Ban ngày';
    } else if (phase === 'death_action') {
      document.body.classList.add('theme-dusk');
      if (adminSkyBadge) adminSkyBadge.textContent = '🌇 Thợ săn bắn';
    } else {
      document.body.classList.add('theme-night');
      if (adminSkyBadge) adminSkyBadge.textContent = '🌙 Ban đêm';
    }
  }

  function updateAdminSoundUi() {
    if (!btnAdminSound || !window.SoundEngine) return;
    const muted = window.SoundEngine.isMuted();
    btnAdminSound.textContent = muted ? '🔇 Âm thanh: TẮT' : '🔊 Âm thanh: BẬT';
    btnAdminSound.className = muted ? 'btn btn-sm btn-secondary' : 'btn btn-sm btn-success';
  }

  document.addEventListener(
    'pointerdown',
    () => {
      window.SoundEngine?.unlock();
    },
    { once: true }
  );

  if (btnAdminSound && window.SoundEngine) {
    updateAdminSoundUi();
    btnAdminSound.addEventListener('click', () => {
      window.SoundEngine.unlock();
      window.SoundEngine.toggleMuted();
      updateAdminSoundUi();
    });
  }

  if (btnAdminTestTts && window.SoundEngine) {
    btnAdminTestTts.addEventListener('click', () => {
      window.SoundEngine.unlock();
      window.SoundEngine.playBell();
      window.SoundEngine.speakVietnamese('Xin chào cả làng. Thử giọng đọc quản trò tiếng Việt.', {
        interrupt: true,
        onSubtitle: (msg, meta) => {
          window.SoundEngine.showSubtitleBanner(adminTtsSubtitle, msg, meta);
        }
      });
    });
  }

  applyAdminSkyTheme('night');

  function showError(msg) {
    if (!msg) {
      adminErrorBox.classList.add('hidden');
      adminErrorBox.textContent = '';
      return;
    }
    adminErrorBox.textContent = msg;
    adminErrorBox.classList.remove('hidden');
  }

  createModeSelect.addEventListener('change', () => {
    createNameModeWrap.classList.toggle('hidden', createModeSelect.value !== 'online');
  });

  function formatStatusLabel(status) {
    if (status === 'resolving_names') return 'Chờ đổi tên/nickname';
    if (status === 'dealt') return 'Đã chia bài';
    if (status === 'playing') return 'Đang chơi';
    if (status === 'ended') return 'Đã kết thúc';
    return 'Đang ở sảnh chờ';
  }

  function renderNetworkChoices(networkIps, currentBaseUrl) {
    const options = (networkIps || []).map((item) => {
      const url = `http://${item.address}:${serverPort}`;
      const tag = item.isVirtual ? ' [mạng ảo]' : '';
      return `<option value="${url}">${item.address} — ${esc(item.name)}${tag}</option>`;
    });
    options.push(`<option value="http://127.0.0.1:${serverPort}">127.0.0.1 (chỉ trên máy này)</option>`);
    selectNetworkIp.innerHTML = options.join('');

    if (currentBaseUrl) {
      const matched = Array.from(selectNetworkIp.options).some((opt) => opt.value === currentBaseUrl);
      if (matched) {
        selectNetworkIp.value = currentBaseUrl;
      } else if (document.activeElement !== inputCustomBaseUrl) {
        inputCustomBaseUrl.value = currentBaseUrl;
      }
    }
  }

  function renderPlayers(room) {
    adminPlayerCount.textContent = `${room.players.length} / ${room.maxPlayers} người`;

    const conflicts = room.conflicts || [];
    if (conflicts.length > 0) {
      adminConflictsBox.innerHTML =
        `<strong>⚠️ Cần đổi tên trước khi bắt đầu:</strong><br/>` +
        conflicts.map((c) => `• ${esc(c.realName)}: ${esc(c.message)}`).join('<br/>');
      adminConflictsBox.classList.remove('hidden');
    } else {
      adminConflictsBox.classList.add('hidden');
    }

    if (room.players.length === 0) {
      adminPlayerList.innerHTML = `<li class="muted">Chưa có người chơi nào vào phòng. Hãy chia sẻ mã QR hoặc mã phòng!</li>`;
      return;
    }

    adminPlayerList.innerHTML = room.players
      .map((p) => {
        const dot = p.connected ? 'dot-online' : 'dot-offline';
        const status = p.connected ? 'Online' : 'Mất kết nối';
        const lifeText = room.status === 'playing' || room.status === 'ended' ? (p.alive ? ' • Sống' : ' • 💀 Chết') : '';
        const canKick = room.status === 'lobby' || room.status === 'resolving_names';
        return `
          <li class="admin-player-item">
            <div>
              <span class="dot ${dot}"></span>
              <strong>${esc(p.realName)}</strong>
              ${p.nickname ? `<span class="muted"> (${esc(p.nickname)})</span>` : ''}
              <span class="muted" style="margin-left:0.4rem;">• ${status}${lifeText}</span>
              ${p.nameConflictMessage ? `<div class="muted" style="color:var(--badge-text-danger);">⚠️ ${esc(p.nameConflictMessage)}</div>` : ''}
            </div>
            ${
              canKick
                ? `<button type="button" class="btn btn-sm btn-danger btn-kick-player" data-sid="${p.sessionId}">Đuổi</button>`
                : `<span class="badge">${p.hasRole ? 'Đã nhận vai' : 'Đang chờ'}</span>`
            }
          </li>
        `;
      })
      .join('');

    adminPlayerList.querySelectorAll('.btn-kick-player').forEach((btn) => {
      btn.addEventListener('click', () => {
        adminSocket.emit('admin:kick_player', {
          code: room.code,
          targetSessionId: btn.dataset.sid
        });
      });
    });
  }

  function renderDeck(room) {
    const deck = room.deckConfig || {};
    const totalCards = Object.values(deck).reduce((sum, n) => sum + (Number(n) || 0), 0);
    const playerCount = room.players.length;
    const isMatch = playerCount > 0 && totalCards === playerCount;

    deckCounterBadge.textContent = `Tổng lá bài: ${totalCards} / ${playerCount} người`;
    deckCounterBadge.className = `badge ${isMatch ? 'badge-success' : 'badge-warn'}`;

    const prevScrollTop = deckListEl.scrollTop;
    const lockedEditing = room.status !== 'lobby' && room.status !== 'resolving_names';
    deckListEl.innerHTML = allRoles
      .map((role) => {
        const qty = Number(deck[role.id]) || 0;
        const teamClass =
          role.team === 'werewolf' ? 'badge-danger' : role.team === 'third_party' ? 'badge-warn' : 'badge-success';
        return `
          <div class="deck-item">
            <div class="deck-item-info">
              <span style="font-size:1.4rem;">${esc(role.emoji || '🎭')}</span>
              <div>
                <div style="font-weight:700;">${esc(role.name)}</div>
                <span class="badge ${teamClass}" style="font-size:0.72rem;">${window.UiHelpers.formatTeamLabel(role.team)}</span>
              </div>
            </div>
            <div class="deck-qty-ctrl">
              <button type="button" class="btn btn-sm btn-secondary btn-qty-dec" data-role="${role.id}" ${lockedEditing ? 'disabled' : ''}>-</button>
              <input type="number" min="0" max="20" value="${qty}" class="input-role-qty" data-role="${role.id}" ${lockedEditing ? 'disabled' : ''} />
              <button type="button" class="btn btn-sm btn-secondary btn-qty-inc" data-role="${role.id}" ${lockedEditing ? 'disabled' : ''}>+</button>
            </div>
          </div>
        `;
      })
      .join('');
    deckListEl.scrollTop = prevScrollTop;

    const sendDeckUpdate = (nextDeck) => {
      adminSocket.emit('admin:update_settings', {
        code: room.code,
        deckConfig: nextDeck
      });
    };

    deckListEl.querySelectorAll('.btn-qty-dec').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.dataset.role;
        const nextDeck = { ...(room.deckConfig || {}) };
        nextDeck[rid] = Math.max(0, (Number(nextDeck[rid]) || 0) - 1);
        sendDeckUpdate(nextDeck);
      });
    });

    deckListEl.querySelectorAll('.btn-qty-inc').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.dataset.role;
        const nextDeck = { ...(room.deckConfig || {}) };
        nextDeck[rid] = Math.min(20, (Number(nextDeck[rid]) || 0) + 1);
        sendDeckUpdate(nextDeck);
      });
    });

    deckListEl.querySelectorAll('.input-role-qty').forEach((inp) => {
      inp.addEventListener('change', () => {
        const rid = inp.dataset.role;
        const nextDeck = { ...(room.deckConfig || {}) };
        nextDeck[rid] = Math.max(0, Math.min(20, Math.floor(Number(inp.value) || 0)));
        sendDeckUpdate(nextDeck);
      });
    });
  }

  function renderOnlineSettings(room) {
    const showSettings = room.mode === 'online';
    onlineSettingsCard.classList.toggle('hidden', !showSettings);
    if (!showSettings) return;

    const s = room.settings || {};
    const locked = room.status !== 'lobby';
    const shouldSyncValues = lastRenderedRoomCode !== room.code || !onlineSettingsDirty || locked;

    if (shouldSyncValues) {
      settingNameMode.value = room.nameMode || 'real_name';
      settingVoiceMode.value = s.voiceMode || 'off';
      if (settingSoundEnabled) settingSoundEnabled.value = String(s.soundEnabled !== false);
      settingDayChat.value = String(s.enableDayChat !== false);
      settingSpectator.value = String(s.enableSpectatorForDead !== false);
      if (settingAllowSelfVote) settingAllowSelfVote.value = String(Boolean(s.allowSelfVote));
      settingTieRule.value = s.tieRule || 'no_lynch';
      settingMinNight.value = s.minNightSeconds ?? 5;
      settingNightSec.value = s.nightSeconds ?? 25;
      settingDiscussionSec.value = s.discussionSeconds ?? 120;
      settingVoteSec.value = s.voteSeconds ?? 45;
      if (locked) onlineSettingsDirty = false;
    }

    [
      settingNameMode,
      settingVoiceMode,
      settingSoundEnabled,
      settingDayChat,
      settingSpectator,
      settingAllowSelfVote,
      settingTieRule,
      settingMinNight,
      settingNightSec,
      settingDiscussionSec,
      settingVoteSec,
      btnSaveOnlineSettings
    ]
      .filter(Boolean)
      .forEach((el) => {
        el.disabled = locked;
      });
  }

  function renderOnlineMonitor(room) {
    const mon = room.gameMonitor;
    const show = room.mode === 'online' && Boolean(mon);
    onlineMonitorPanel.classList.toggle('hidden', !show);
    clearInterval(monitorTimerInterval);

    const nextPhase = show ? mon.phase : 'night';
    applyAdminSkyTheme(nextPhase);

    if (show) {
      if (!hasHydratedAdminState) {
        lastAdminMonitorPhase = nextPhase;
      } else if (nextPhase !== lastAdminMonitorPhase) {
        const prevPhase = lastAdminMonitorPhase;
        lastAdminMonitorPhase = nextPhase;
        if (room.settings?.soundEnabled !== false && window.SoundEngine) {
          if (nextPhase === 'night') {
            window.SoundEngine.playWolfHowl();
          } else if (nextPhase === 'day_discussion' && prevPhase !== 'day_discussion') {
            window.SoundEngine.playRoosterCrow();
          } else if (nextPhase === 'day_vote' && prevPhase === 'night') {
            window.SoundEngine.playRoosterCrow();
          } else if (nextPhase === 'day_vote' || nextPhase === 'day_revote' || nextPhase === 'death_action') {
            window.SoundEngine.playBell();
          } else if (nextPhase === 'ended' && !mon.winner?.winnerTeam?.includes('aborted') && mon.winner?.winnerTeam !== 'aborted') {
            window.SoundEngine.playVictory();
          }
        }
      }
    } else {
      lastAdminMonitorPhase = null;
    }
    hasHydratedAdminState = true;

    if (!show) return;

    const phaseNames = {
      night: `🌙 Đêm ${mon.dayNumber}`,
      death_action: `🏹 Thợ săn ngắm bắn (Ngày ${mon.dayNumber})`,
      day_discussion: `☀️ Thảo luận Ngày ${mon.dayNumber}`,
      day_vote: `🗳️ Bỏ phiếu Ngày ${mon.dayNumber}`,
      day_revote: `⚖️ Bỏ phiếu lại Ngày ${mon.dayNumber}`,
      ended: '🏁 Đã kết thúc'
    };
    monitorPhaseBadge.textContent = phaseNames[mon.phase] || mon.phase;
    monitorAnnouncement.textContent = mon.lastAnnouncement || '';
    monitorStepLabel.textContent = mon.activeStepLabel ? `Đang gọi lượt: ${mon.activeStepLabel}` : '';
    monitorVoteProgress.textContent =
      ['day_discussion', 'day_vote', 'day_revote'].includes(mon.phase)
        ? `Phiếu: ${mon.votedCount} / ${mon.totalAlive}`
        : '';

    const isPlaying = room.status === 'playing';
    btnAdminSkipPhase.classList.toggle('hidden', !isPlaying);
    btnAdminForceEnd.classList.toggle('hidden', !isPlaying);

    if (mon.phaseEndsAt && isPlaying) {
      const tick = () => {
        const sec = Math.max(0, Math.ceil((mon.phaseEndsAt - Date.now()) / 1000));
        monitorTimer.textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      };
      tick();
      monitorTimerInterval = setInterval(tick, 400);
    } else {
      monitorTimer.textContent = '--:--';
    }

    adminTimelineList.innerHTML = (mon.timeline || [])
      .map(
        (item) => `
        <div style="padding:0.45rem 0; border-bottom:1px solid var(--border-color);">
          <strong>${esc(item.cycle)}:</strong> ${(item.events || []).map((e) => esc(e)).join(' • ')}
        </div>
      `
      )
      .join('');
  }

  function renderNarratorPanel(room) {
    const canShowPanel =
      (room.mode === 'deal' && room.status === 'dealt') ||
      (room.mode === 'online' && (room.status === 'playing' || room.status === 'ended'));
    narratorPanel.classList.toggle('hidden', !canShowPanel);
    if (!canShowPanel) return;

    const forceShow = room.status === 'ended';
    const isVisible = forceShow || narratorReveal;

    btnToggleNarrator.classList.toggle('hidden', forceShow);
    btnToggleNarrator.textContent = isVisible
      ? '🙈 Ẩn bảng vai (tránh lộ màn hình)'
      : '👁️ Hiện bảng vai (dành cho Quản trò)';
    btnToggleNarrator.className = isVisible ? 'btn btn-warn' : 'btn btn-secondary';

    narratorTableWrap.classList.toggle('hidden', !isVisible);
    if (isVisible) {
      narratorTableBody.innerHTML = room.players
        .map((p) => {
          const roleText = p.role ? `${esc(p.role.emoji || '')} ${esc(p.role.name)}` : 'Chưa chia';
          const teamText = p.role ? window.UiHelpers.formatTeamLabel(p.role.team) : '-';
          const nameLabel = p.nickname ? `${esc(p.nickname)} (${esc(p.realName)})` : esc(p.realName);
          return `
            <tr>
              <td><strong>${nameLabel}</strong></td>
              <td>${roleText}</td>
              <td>${teamText}</td>
              <td>${p.alive ? 'Còn sống' : '💀 Đã chết'}</td>
            </tr>
          `;
        })
        .join('');
    } else {
      narratorTableBody.innerHTML = '';
    }
  }

  function renderRoomState(payload) {
    const { room, joinUrl, qrDataUrl, baseUrl, narratorReveal: revealFlag, networkIps } = payload;
    currentRoom = room;
    narratorReveal = Boolean(revealFlag);

    roomSection.classList.remove('hidden');
    displayRoomCode.textContent = room.code;
    displayRoomStatus.textContent = `${room.mode === 'deal' ? 'CHIA BÀI' : 'ONLINE'} • ${formatStatusLabel(room.status)}`;
    qrImage.src = qrDataUrl;
    joinUrlInput.value = joinUrl;

    renderNetworkChoices(networkIps, baseUrl);

    btnToggleLock.textContent = room.locked ? '🔓 Mở khóa phòng' : '🔒 Khóa phòng';
    btnToggleLock.className = room.locked ? 'btn btn-warn' : 'btn btn-secondary';
    if (document.activeElement !== editMaxPlayers) {
      editMaxPlayers.value = room.maxPlayers;
    }

    const canStart = room.status === 'lobby' || room.status === 'resolving_names';
    btnStartGame.classList.toggle('hidden', !canStart);
    btnStartGame.textContent = room.mode === 'online' ? '🚀 Khóa phòng & Bắt đầu ván Online' : '🃏 Chia bài ngay';
    btnResetLobby.classList.toggle('hidden', canStart);
    btnSuggestDeck.disabled = !canStart;

    renderPlayers(room);
    renderDeck(room);
    renderOnlineSettings(room);
    renderOnlineMonitor(room);
    renderNarratorPanel(room);
    lastRenderedRoomCode = room.code;
  }

  // Sự kiện nút bấm Admin
  [
    settingNameMode,
    settingVoiceMode,
    settingSoundEnabled,
    settingDayChat,
    settingSpectator,
    settingAllowSelfVote,
    settingTieRule,
    settingMinNight,
    settingNightSec,
    settingDiscussionSec,
    settingVoteSec
  ]
    .filter(Boolean)
    .forEach((el) => {
      el.addEventListener('change', () => {
        onlineSettingsDirty = true;
      });
      el.addEventListener('input', () => {
        onlineSettingsDirty = true;
      });
    });

  btnCreateRoom.addEventListener('click', () => {
    showError('');
    onlineSettingsDirty = false;
    if (!adminSocket) return;
    const host = window.location.hostname;
    const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    adminSocket.emit('admin:create_room', {
      mode: createModeSelect.value,
      nameMode: createNameModeSelect.value,
      maxPlayers: Number(createMaxPlayersInput.value) || 8,
      baseUrl: !isLocalHost ? window.location.origin : undefined
    });
  });

  btnSaveOnlineSettings.addEventListener('click', () => {
    if (!currentRoom || !adminSocket) return;
    showError('');
    onlineSettingsDirty = false;
    pendingSettingsSaveToast = true;
    adminSocket.emit('admin:update_settings', {
      code: currentRoom.code,
      nameMode: settingNameMode.value,
      settings: {
        voiceMode: settingVoiceMode.value,
        soundEnabled: settingSoundEnabled ? settingSoundEnabled.value === 'true' : true,
        enableDayChat: settingDayChat.value === 'true',
        enableSpectatorForDead: settingSpectator.value === 'true',
        allowSelfVote: settingAllowSelfVote ? settingAllowSelfVote.value === 'true' : false,
        tieRule: settingTieRule.value,
        minNightSeconds: Math.max(1, Number(settingMinNight.value) || 5),
        nightSeconds: Math.max(5, Number(settingNightSec.value) || 25),
        discussionSeconds: Math.max(0, Number(settingDiscussionSec.value) || 0),
        voteSeconds: Math.max(0, Number(settingVoteSec.value) || 0)
      }
    });
  });

  btnAdminSkipPhase.addEventListener('click', () => {
    if (!currentRoom || !adminSocket) return;
    adminSocket.emit('admin:skip_phase', { code: currentRoom.code });
  });

  btnAdminForceEnd.addEventListener('click', () => {
    if (!currentRoom || !adminSocket) return;
    adminSocket.emit('admin:force_end_game', { code: currentRoom.code });
  });

  btnUpdateQr.addEventListener('click', () => {
    if (!currentRoom || !adminSocket) return;
    const customUrl = inputCustomBaseUrl.value.trim();
    const chosenBase = customUrl || selectNetworkIp.value;
    adminSocket.emit('admin:set_qr_base_url', {
      code: currentRoom.code,
      baseUrl: chosenBase
    });
  });

  selectNetworkIp.addEventListener('change', () => {
    inputCustomBaseUrl.value = '';
    if (!currentRoom || !adminSocket) return;
    adminSocket.emit('admin:set_qr_base_url', {
      code: currentRoom.code,
      baseUrl: selectNetworkIp.value
    });
  });

  btnCopyLink.addEventListener('click', async () => {
    if (!joinUrlInput.value) return;
    try {
      await navigator.clipboard.writeText(joinUrlInput.value);
      btnCopyLink.textContent = 'Đã chép!';
      setTimeout(() => {
        btnCopyLink.textContent = 'Sao chép';
      }, 1500);
    } catch {
      joinUrlInput.select();
    }
  });

  btnToggleLock.addEventListener('click', () => {
    if (!currentRoom) return;
    adminSocket.emit('admin:toggle_lock', {
      code: currentRoom.code,
      locked: !currentRoom.locked
    });
  });

  btnApplyMaxPlayers.addEventListener('click', () => {
    if (!currentRoom) return;
    adminSocket.emit('admin:update_settings', {
      code: currentRoom.code,
      maxPlayers: Number(editMaxPlayers.value)
    });
  });

  btnSuggestDeck.addEventListener('click', () => {
    if (!currentRoom) return;
    const count = currentRoom.players.length >= 4 ? currentRoom.players.length : currentRoom.maxPlayers;
    adminSocket.emit('admin:suggest_deck', {
      code: currentRoom.code,
      playerCount: count
    });
  });

  btnStartGame.addEventListener('click', () => {
    showError('');
    if (!currentRoom) return;
    adminSocket.emit('admin:start_game', { code: currentRoom.code });
  });

  btnResetLobby.addEventListener('click', () => {
    showError('');
    if (!currentRoom) return;
    adminSocket.emit('admin:reset_to_lobby', { code: currentRoom.code });
  });

  btnToggleNarrator.addEventListener('click', () => {
    if (!currentRoom) return;
    adminSocket.emit('admin:toggle_narrator_reveal', {
      code: currentRoom.code,
      reveal: !narratorReveal
    });
  });

  async function bootstrap() {
    try {
      const res = await fetch('/api/admin/bootstrap', { cache: 'no-store' });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Lỗi xác thực Admin (${res.status})`);
      }
      const data = await res.json();
      serverPort = data.port || 3000;
      allRoles = data.roles || [];

      if (data.config) {
        createModeSelect.value = data.config.defaultMode || 'deal';
        createNameModeSelect.value = data.config.defaultNameMode || 'real_name';
        createMaxPlayersInput.value = data.config.defaultMaxPlayers || 8;
        createNameModeWrap.classList.toggle('hidden', createModeSelect.value !== 'online');
      }

      adminSocket = window.io('/admin', {
        auth: { adminToken: data.adminToken }
      });

      if (window.RoleEditor) {
        roleEditorCtrl = window.RoleEditor.createRoleEditor({ socket: adminSocket });
        roleEditorCtrl.renderList(allRoles);
      }

      if (window.StatsView) {
        statsViewCtrl = window.StatsView.createStatsView({ socket: adminSocket });
      }

      adminSocket.on('connect', () => {
        adminSocketBadge.textContent = '🟢 Admin nội bộ đã kết nối';
        adminSocketBadge.className = 'badge badge-success';
        adminSocket.emit('admin:get_stats');
      });

      adminSocket.on('admin:tts_speak', ({ text, category }) => {
        if (!window.SoundEngine || !text) return;
        const shouldInterrupt = ['night_start', 'day_morning', 'day_discussion'].includes(category);
        window.SoundEngine.speakVietnamese(text, {
          interrupt: shouldInterrupt,
          onSubtitle: (msg, meta) => {
            window.SoundEngine.showSubtitleBanner(adminTtsSubtitle, msg, meta);
          }
        });
      });

      adminSocket.on('admin:stats_data', (summary) => {
        if (statsViewCtrl) {
          statsViewCtrl.renderStats(summary);
        }
      });

      adminSocket.on('connect_error', (err) => {
        adminSocketBadge.textContent = '🔴 Lỗi kết nối Admin';
        adminSocketBadge.className = 'badge badge-danger';
        showError(err.message);
      });

      adminSocket.on('admin:roles_list', ({ roles }) => {
        allRoles = roles || [];
        if (roleEditorCtrl) roleEditorCtrl.renderList(allRoles);
        if (currentRoom) renderDeck(currentRoom);
      });

      adminSocket.on('admin:room_state', (payload) => {
        showError('');
        renderRoomState(payload);
        if (pendingSettingsSaveToast) {
          pendingSettingsSaveToast = false;
          btnSaveOnlineSettings.textContent = '✅ Đã lưu cài đặt!';
          setTimeout(() => {
            btnSaveOnlineSettings.textContent = '💾 Lưu cài đặt Online';
          }, 1500);
        }
      });

      adminSocket.on('admin:error', ({ message }) => {
        pendingSettingsSaveToast = false;
        if (roleEditorCtrl) roleEditorCtrl.clearPendingStatus();
        showError(message);
      });
    } catch (err) {
      adminSocketBadge.textContent = '🔴 Không có quyền Admin';
      adminSocketBadge.className = 'badge badge-danger';
      showError(err.message);
    }
  }

  bootstrap();
})();
