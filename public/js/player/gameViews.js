/**
 * Quản lý giao diện Chế độ 2 (ONLINE HOÀN TOÀN) phía điện thoại người chơi:
 * - Giữ ngón tay để xem vai bí mật (không lộ khi xoay màn hình / bỏ tay)
 * - Pha Đêm (màn hình chờ giả đồng nhất vs màn hình hành động khi tới lượt)
 * - Pha Ngày (Vote cho [người chơi], Không vote, tiến độ phiếu, chat công khai/khán giả)
 * - Chế độ khán giả cho người đã chết & màn tổng kết cuối ván
 */
(function attachGameViews(global) {
  function createOnlineGameController({ socket }) {
    const esc = global.UiHelpers.escapeHtml;

    const phaseBadge = document.getElementById('online-phase-badge');
    const timerEl = document.getElementById('online-timer');
    const btnHoldMyRole = document.getElementById('btn-hold-my-role');
    const rolePeekOverlay = document.getElementById('role-peek-overlay');
    const rolePeekCard = document.getElementById('role-peek-card');

    const myNameEl = document.getElementById('online-my-name');
    const aliveBadgeEl = document.getElementById('online-alive-badge');
    const announcementEl = document.getElementById('online-announcement');
    const actionErrorEl = document.getElementById('online-action-error');

    const nightPanel = document.getElementById('online-night-panel');
    const nightTitle = document.getElementById('night-title');
    const nightPrompt = document.getElementById('night-prompt');
    const wolfSyncBox = document.getElementById('wolf-sync-box');
    const witchControlsEl = document.getElementById('witch-controls');
    const nightOptionsEl = document.getElementById('night-options');
    const nightActionsRow = document.getElementById('night-actions-row');
    const btnNightConfirm = document.getElementById('btn-night-confirm');
    const btnNightSkip = document.getElementById('btn-night-skip');
    const nightFeedbackList = document.getElementById('night-feedback-list');

    const deathPanel = document.getElementById('online-death-panel');
    const deathTitle = document.getElementById('death-action-title');
    const deathPromptEl = document.getElementById('death-action-prompt');
    const deathOptionsEl = document.getElementById('death-options');
    const deathActionsRow = document.getElementById('death-actions-row');
    const btnDeathShoot = document.getElementById('btn-death-shoot');
    const btnDeathSkip = document.getElementById('btn-death-skip');

    const dayPanel = document.getElementById('online-day-panel');
    const voteProgressBadge = document.getElementById('vote-progress-badge');
    const voteResultBox = document.getElementById('vote-result-box');
    const voteListEl = document.getElementById('vote-list');
    const btnVoteSkip = document.getElementById('btn-vote-skip');
    const deadPlayersWrap = document.getElementById('dead-players-wrap');
    const deadPlayersList = document.getElementById('dead-players-list');

    const chatPanel = document.getElementById('day-chat-panel');
    const chatChannelTitle = document.getElementById('chat-channel-title');
    const chatMessagesEl = document.getElementById('chat-messages');
    const chatForm = document.getElementById('chat-form');
    const chatInput = document.getElementById('chat-input');

    const spectatorPanel = document.getElementById('online-spectator-panel');
    const spectatorRolesList = document.getElementById('spectator-roles-list');
    const spectatorNightLog = document.getElementById('spectator-night-log');

    const endedWinnerBanner = document.getElementById('ended-winner-banner');
    const endedPlayersList = document.getElementById('ended-players-list');
    const endedTimeline = document.getElementById('ended-timeline');

    let myRole = null;
    let wolfTeammates = null;
    let myLoverInfo = null;
    let myPublicId = null;
    let myDisplayName = '';
    let isAlive = true;
    let currentPhase = 'night';
    let currentPhaseEndsAt = null;
    let countdownInterval = null;
    let mySelectedVote = null;
    let enableDayChat = true;
    let enableSpectator = true;
    let allowSelfVote = false;
    let isSilenced = false;
    let isLostVote = false;

    let activeNightStep = null;
    let selectedNightTargets = [];
    let nightFeedbackHistory = [];
    let currentAlivePlayers = [];
    let lastSpectatorState = null;

    function reset() {
      myRole = null;
      wolfTeammates = null;
      myLoverInfo = null;
      isAlive = true;
      isSilenced = false;
      isLostVote = false;
      currentPhase = 'night';
      currentPhaseEndsAt = null;
      mySelectedVote = null;
      activeNightStep = null;
      selectedNightTargets = [];
      nightFeedbackHistory = [];
      currentAlivePlayers = [];
      lastSpectatorState = null;
      clearInterval(countdownInterval);
      timerEl.textContent = '00:00';
      chatMessagesEl.innerHTML = '';
      voteResultBox.classList.add('hidden');
      nightFeedbackList.classList.add('hidden');
      nightFeedbackList.innerHTML = '';
      spectatorPanel.classList.add('hidden');
      hideRoleOverlay();
    }

    function setSelfInfo({ publicId, displayName, alive }) {
      if (publicId) myPublicId = publicId;
      if (displayName) myDisplayName = displayName;
      if (typeof alive === 'boolean') isAlive = alive;
      myNameEl.textContent = myDisplayName;
      aliveBadgeEl.textContent = isAlive ? 'Còn sống' : 'Đã chết';
      aliveBadgeEl.className = `badge ${isAlive ? 'badge-success' : 'badge-danger'}`;
    }

    function showError(msg) {
      if (!msg) {
        actionErrorEl.classList.add('hidden');
        actionErrorEl.textContent = '';
        return;
      }
      actionErrorEl.textContent = msg;
      actionErrorEl.classList.remove('hidden');
      // Nếu lỗi xảy ra trong lúc gửi hành động đêm hoặc bắn khi chết, mở lại nút chọn cho người chơi thao tác lại
      if (currentPhase === 'night' && activeNightStep && !activeNightStep.alreadySubmitted) {
        if (activeNightStep.actionType === 'witch_potions') {
          renderWitchStep(activeNightStep);
        } else {
          if ((activeNightStep.options || []).length > 0) {
            nightOptionsEl.classList.remove('hidden');
          }
          nightActionsRow.classList.remove('hidden');
        }
      } else if (currentPhase === 'death_action') {
        if (deathOptionsEl.children.length > 0) {
          deathOptionsEl.classList.remove('hidden');
          deathActionsRow.classList.remove('hidden');
        }
      }
    }

    // === GIỮ NGÓN TAY XEM VAI TRONG CHẾ ĐỘ ONLINE ===
    function showRoleOverlay() {
      if (!myRole) return;
      const teamClass =
        myRole.team === 'werewolf'
          ? 'badge-danger'
          : myRole.team === 'third_party'
          ? 'badge-warn'
          : 'badge-success';

      let teammatesHtml = '';
      if (wolfTeammates && wolfTeammates.length > 0) {
        teammatesHtml = `<p class="muted" style="margin-top:0.75rem;">Đồng bọn Ma sói: <strong>${wolfTeammates
          .map((w) => esc(w.displayName))
          .join(', ')}</strong></p>`;
      }
      let loverHtml = '';
      if (myLoverInfo?.lover) {
        loverHtml = `<p class="muted" style="margin-top:0.45rem;">💘 Người yêu Cupid: <strong>${esc(
          myLoverInfo.lover.displayName
        )}</strong>${myLoverInfo.isMixedTeam ? ' (Phe thứ ba: Cặp đôi)' : ''}</p>`;
      }

      rolePeekCard.innerHTML = `
        <div class="role-emoji">${esc(myRole.emoji || '🎭')}</div>
        <div class="role-name">${esc(myRole.name)}</div>
        <div class="badge ${teamClass}" style="margin-bottom:0.7rem;">${global.UiHelpers.formatTeamLabel(myRole.team)}</div>
        <div class="role-desc" style="margin:0 auto;">${esc(myRole.description || '')}</div>
        ${teammatesHtml}
        ${loverHtml}
        <p class="muted" style="margin-top:0.9rem;">Thả tay ra để ẩn ngay</p>
      `;
      rolePeekOverlay.classList.remove('hidden');
    }

    function hideRoleOverlay() {
      rolePeekOverlay.classList.add('hidden');
    }

    btnHoldMyRole.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      showRoleOverlay();
    });
    ['pointerup', 'pointercancel', 'touchend', 'touchcancel'].forEach((evt) => {
      window.addEventListener(evt, hideRoleOverlay);
    });
    window.addEventListener('blur', hideRoleOverlay);
    window.addEventListener('orientationchange', hideRoleOverlay);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') hideRoleOverlay();
    });
    btnHoldMyRole.addEventListener('contextmenu', (e) => e.preventDefault());

    // === ĐỒNG HỒ ĐẾM NGƯỢC ===
    function startCountdown(endsAt) {
      clearInterval(countdownInterval);
      currentPhaseEndsAt = endsAt;
      if (!endsAt) {
        timerEl.textContent = '--:--';
        return;
      }
      const update = () => {
        const diff = Math.max(0, Math.ceil((currentPhaseEndsAt - Date.now()) / 1000));
        const mins = String(Math.floor(diff / 60)).padStart(2, '0');
        const secs = String(diff % 60).padStart(2, '0');
        timerEl.textContent = `${mins}:${secs}`;
      };
      update();
      countdownInterval = setInterval(update, 400);
    }

    function setRole({ role, wolfTeammates: wolves }) {
      myRole = role;
      wolfTeammates = wolves || null;
    }

    function setLover(data) {
      myLoverInfo = data;
    }

    function updatePhase(data) {
      showError('');
      const prevPhase = currentPhase;
      currentPhase = data.phase;
      enableDayChat = Boolean(data.enableDayChat);
      enableSpectator = Boolean(data.enableSpectatorForDead);
      allowSelfVote = Boolean(data.allowSelfVote);
      isSilenced = Array.isArray(data.silencedPublicIds) && data.silencedPublicIds.includes(myPublicId);
      isLostVote = Array.isArray(data.lostVotePublicIds) && data.lostVotePublicIds.includes(myPublicId);
      currentAlivePlayers = data.alivePlayers || [];

      // Cập nhật trạng thái sống/chết của bản thân dựa theo danh sách từ server
      const amAlive = currentAlivePlayers.some((p) => p.publicId === myPublicId);
      setSelfInfo({ alive: amAlive });

      if (data.myVote !== undefined) {
        mySelectedVote = data.myVote;
      } else if (data.phase === 'day_discussion' || data.phase === 'day_revote' || data.phase === 'night') {
        if (data.phase !== 'day_vote') {
          mySelectedVote = null;
        }
      }

      const phaseLabels = {
        night: `🌙 Đêm ${data.dayNumber}`,
        death_action: `🏹 Thợ săn bắn (Ngày ${data.dayNumber})`,
        day_discussion: `☀️ Thảo luận Ngày ${data.dayNumber}`,
        day_vote: `🗳️ Bỏ phiếu Ngày ${data.dayNumber}`,
        day_revote: `⚖️ Bỏ phiếu lại (Ngày ${data.dayNumber})`
      };
      phaseBadge.textContent = phaseLabels[data.phase] || data.phase;
      announcementEl.textContent = data.announcement || '';

      const isNight = data.phase === 'night';
      const isDeathAction = data.phase === 'death_action';
      nightPanel.classList.toggle('hidden', !isNight);
      deathPanel.classList.toggle('hidden', !isDeathAction);
      dayPanel.classList.toggle('hidden', isNight || isDeathAction);

      if (isNight) {
        startCountdown(null);
        voteResultBox.classList.add('hidden');
        renderFakeNightWait();
      } else if (isDeathAction) {
        startCountdown(data.phaseEndsAt);
        deathTitle.textContent = '🏹 Thợ săn đang chọn người bắn...';
        deathPromptEl.textContent = 'Chờ Thợ săn quyết định trước khi ván tiếp tục.';
        deathOptionsEl.classList.add('hidden');
        deathActionsRow.classList.add('hidden');
      } else {
        startCountdown(data.phaseEndsAt);
        renderDayVoting(data.alivePlayers || [], data.deadPlayers || [], data.revoteCandidates);
        if (data.phase === 'day_discussion' || (data.phase === 'day_vote' && prevPhase === 'night')) {
          voteResultBox.classList.add('hidden');
        }
      }

      updateChatVisibility();
      if (!isAlive && enableSpectator && lastSpectatorState) {
        renderSpectatorPanel(lastSpectatorState);
      } else if (isAlive || !enableSpectator) {
        spectatorPanel.classList.add('hidden');
      }
    }

    function updateChatVisibility() {
      const showPublicChat =
        enableDayChat && !['night'].includes(currentPhase);
      const showSpectatorChat =
        enableDayChat && !isAlive && enableSpectator;

      const visible = showPublicChat || showSpectatorChat;
      chatPanel.classList.toggle('hidden', !visible);
      if (!visible) return;

      if (!isAlive && enableSpectator) {
        chatChannelTitle.textContent = '👻 Kênh chat khán giả (người sống không thấy)';
        chatForm.classList.remove('hidden');
      } else if (!isAlive) {
        chatChannelTitle.textContent = '💬 Thảo luận làng (bạn đã chết — chỉ xem)';
        chatForm.classList.add('hidden');
      } else if (isSilenced) {
        chatChannelTitle.textContent = '🤐 Bạn đang bị Pháp sư câm khóa miệng hôm nay (chỉ xem)';
        chatForm.classList.add('hidden');
      } else {
        chatChannelTitle.textContent = '💬 Thảo luận làng';
        chatForm.classList.remove('hidden');
      }
    }

    function renderFakeNightWait() {
      activeNightStep = null;
      nightTitle.textContent = '🌙 Màn đêm buông xuống...';
      nightPrompt.textContent = 'Mọi người đang nhắm mắt. Hãy giữ im lặng và chờ đến lượt.';
      wolfSyncBox.classList.add('hidden');
      witchControlsEl.classList.add('hidden');
      witchControlsEl.innerHTML = '';
      nightOptionsEl.classList.add('hidden');
      nightActionsRow.classList.add('hidden');
    }

    function renderWitchStep(step) {
      const ex = step.extra || {};
      const victim = ex.pendingWolfVictim;
      const saveLeft = Number(ex.saveLeft) || 0;
      const killLeft = Number(ex.killLeft) || 0;
      const allowBoth = Boolean(ex.allowBothPotionsSameNight);

      nightOptionsEl.classList.add('hidden');
      nightActionsRow.classList.add('hidden');
      witchControlsEl.classList.remove('hidden');

      let selectedKillId = null;
      const killButtonsHtml =
        killLeft > 0
          ? (step.options || [])
              .map(
                (opt) =>
                  `<button type="button" class="night-option-btn witch-kill-opt" data-pid="${opt.publicId}">${esc(
                    opt.displayName
                  )}</button>`
              )
              .join('')
          : '<p class="muted">Bạn đã hết bình thuốc độc.</p>';

      witchControlsEl.innerHTML = `
        <div class="alert alert-info" style="margin-bottom:0.75rem;">
          ${
            victim
              ? `🐺 Đêm nay Ma sói cắn: <strong>${esc(victim.displayName)}</strong>`
              : '🐺 Đêm nay Ma sói không cắn ai.'
          }
          <div class="muted" style="margin-top:0.25rem;">Thuốc cứu còn: ${saveLeft} • Thuốc độc còn: ${killLeft}</div>
        </div>
        ${
          saveLeft > 0 && victim
            ? `<button type="button" class="btn btn-success btn-block btn-witch-save" style="margin-bottom:0.6rem;">🧪 Dùng thuốc cứu ${esc(
                victim.displayName
              )}</button>`
            : ''
        }
        ${
          killLeft > 0
            ? `<div style="margin-bottom:0.5rem;"><strong>☠️ Chọn 1 người để đầu độc:</strong></div>
               <div class="night-options-grid">${killButtonsHtml}</div>
               <button type="button" class="btn btn-danger btn-block btn-witch-kill" style="margin-bottom:0.6rem;">☠️ Dùng thuốc độc</button>`
            : ''
        }
        ${
          allowBoth && saveLeft > 0 && victim && killLeft > 0
            ? `<button type="button" class="btn btn-warn btn-block btn-witch-both" style="margin-bottom:0.6rem;">⚡ Cứu ${esc(
                victim.displayName
              )} VÀ đầu độc người đã chọn</button>`
            : ''
        }
        <button type="button" class="btn btn-secondary btn-block btn-witch-skip">Không dùng thuốc (bỏ qua)</button>
      `;

      const finishWitchUI = (msg) => {
        witchControlsEl.classList.add('hidden');
        witchControlsEl.innerHTML = '';
        nightPrompt.textContent = msg;
      };

      witchControlsEl.querySelectorAll('.witch-kill-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedKillId = btn.dataset.pid;
          witchControlsEl.querySelectorAll('.witch-kill-opt').forEach((b) => {
            b.classList.toggle('selected', b.dataset.pid === selectedKillId);
          });
        });
      });

      const btnSave = witchControlsEl.querySelector('.btn-witch-save');
      if (btnSave) {
        btnSave.onclick = () => {
          showError('');
          socket.emit('player:night_action', { stepRoleId: step.roleId, action: 'save', targets: [], confirm: true });
          finishWitchUI('Đã gửi lựa chọn cứu người. Chờ chuyển lượt...');
        };
      }

      const btnKill = witchControlsEl.querySelector('.btn-witch-kill');
      if (btnKill) {
        btnKill.onclick = () => {
          if (!selectedKillId) {
            showError('Vui lòng chọn 1 người để đầu độc.');
            return;
          }
          showError('');
          socket.emit('player:night_action', {
            stepRoleId: step.roleId,
            action: 'kill',
            targets: [selectedKillId],
            confirm: true
          });
          finishWitchUI('Đã gửi lựa chọn đầu độc. Chờ chuyển lượt...');
        };
      }

      const btnBoth = witchControlsEl.querySelector('.btn-witch-both');
      if (btnBoth) {
        btnBoth.onclick = () => {
          if (!selectedKillId) {
            showError('Vui lòng chọn 1 người để đầu độc kèm theo.');
            return;
          }
          showError('');
          socket.emit('player:night_action', {
            stepRoleId: step.roleId,
            action: 'both',
            targets: [selectedKillId],
            confirm: true
          });
          finishWitchUI('Đã dùng cả 2 bình thuốc. Chờ chuyển lượt...');
        };
      }

      witchControlsEl.querySelector('.btn-witch-skip').onclick = () => {
        showError('');
        socket.emit('player:night_action', { stepRoleId: step.roleId, action: 'skip', targets: ['skip'], confirm: true });
        finishWitchUI('Bạn đã bỏ qua lượt Phù thủy.');
      };
    }

    function handleDeathPrompt(data) {
      global.UiHelpers.triggerAlertFeedback([220, 90, 220]);
      startCountdown(data.stepEndsAt);
      deathPanel.classList.remove('hidden');
      deathTitle.textContent = '🏹 Lượt bắn cuối cùng của Thợ săn!';
      deathPromptEl.textContent = 'Bạn vừa bị loại. Hãy chọn 1 người chơi còn sống để bắn kéo theo!';

      let picked = null;
      deathOptionsEl.classList.remove('hidden');
      deathActionsRow.classList.remove('hidden');
      deathOptionsEl.innerHTML = (data.candidates || [])
        .map((c) => `<button type="button" class="night-option-btn" data-pid="${c.publicId}">${esc(c.displayName)}</button>`)
        .join('');

      deathOptionsEl.querySelectorAll('.night-option-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          picked = btn.dataset.pid;
          deathOptionsEl.querySelectorAll('.night-option-btn').forEach((b) => {
            b.classList.toggle('selected', b.dataset.pid === picked);
          });
        });
      });

      btnDeathShoot.onclick = () => {
        if (!picked) {
          showError('Vui lòng chọn 1 người để bắn hoặc bấm Không bắn.');
          return;
        }
        showError('');
        socket.emit('player:death_action', { targetId: picked });
        deathOptionsEl.classList.add('hidden');
        deathActionsRow.classList.add('hidden');
        deathPromptEl.textContent = 'Đã nổ súng!';
      };

      btnDeathSkip.onclick = () => {
        showError('');
        socket.emit('player:death_action', { targetId: 'skip' });
        deathOptionsEl.classList.add('hidden');
        deathActionsRow.classList.add('hidden');
        deathPromptEl.textContent = 'Bạn chọn không bắn ai.';
      };
    }

    function handleNightStep(step) {
      if (step.isFakeWait || !step.isYourTurn) {
        renderFakeNightWait();
        return;
      }

      activeNightStep = step;
      selectedNightTargets = [];
      witchControlsEl.classList.add('hidden');
      witchControlsEl.innerHTML = '';
      global.UiHelpers.triggerAlertFeedback([160, 70, 160]);

      nightTitle.textContent = `✨ Lượt của bạn: ${step.activeLabel}`;
      nightPrompt.textContent = step.prompt || '';
      startCountdown(step.stepEndsAt);

      if (step.alreadySubmitted) {
        nightOptionsEl.classList.add('hidden');
        nightActionsRow.classList.add('hidden');
        nightPrompt.textContent = 'Bạn đã hoàn tất lượt đêm nay. Đang chờ hết lượt...';
        return;
      }

      if (step.actionType === 'witch_potions') {
        renderWitchStep(step);
        return;
      }

      if (step.actionType === 'little_girl_hint') {
        nightOptionsEl.classList.add('hidden');
        nightActionsRow.classList.remove('hidden');
        btnNightConfirm.classList.add('hidden');
        btnNightSkip.classList.remove('hidden');
        btnNightSkip.textContent = step.extra?.jailed
          ? 'Đã hiểu (Bị giam)'
          : step.roleId === 'two_sisters'
            ? 'Đã nhận mặt chị em'
            : 'Đã hiểu manh mối';
        btnNightSkip.onclick = () => {
          socket.emit('player:night_action', {
            stepRoleId: step.roleId,
            action: 'skip',
            targets: ['skip'],
            confirm: true
          });
          nightActionsRow.classList.add('hidden');
          nightPrompt.textContent = 'Đã ghi nhận thông tin. Chờ hết lượt...';
        };
        return;
      }

      if (step.actionType === 'confirm_ability') {
        nightOptionsEl.classList.add('hidden');
        nightActionsRow.classList.remove('hidden');
        btnNightConfirm.classList.remove('hidden');
        btnNightSkip.classList.remove('hidden');
        btnNightConfirm.textContent = step.extra?.confirmLabel || 'Kích hoạt';
        btnNightSkip.textContent = 'Bỏ qua';
        btnNightConfirm.onclick = () => {
          showError('');
          socket.emit('player:night_action', {
            stepRoleId: step.roleId,
            action: step.extra?.abilityAction || 'confirm',
            targets: [],
            confirm: true
          });
          nightActionsRow.classList.add('hidden');
          nightPrompt.textContent = 'Đã gửi lựa chọn. Chờ chuyển lượt...';
        };
        btnNightSkip.onclick = () => {
          showError('');
          socket.emit('player:night_action', {
            stepRoleId: step.roleId,
            action: 'skip',
            targets: ['skip'],
            confirm: true
          });
          nightActionsRow.classList.add('hidden');
          nightPrompt.textContent = 'Bạn đã bỏ qua lượt này.';
        };
        return;
      }

      btnNightSkip.textContent = 'Bỏ qua';
      btnNightSkip.classList.toggle('hidden', !step.allowSkip);
      btnNightSkip.onclick = () => {
        showError('');
        socket.emit('player:night_action', {
          stepRoleId: step.roleId,
          action: 'skip',
          targets: ['skip'],
          confirm: true
        });
        nightOptionsEl.classList.add('hidden');
        nightActionsRow.classList.add('hidden');
        nightPrompt.textContent = 'Bạn đã chọn bỏ qua lượt này.';
      };

      if (step.actionType === 'wolf_vote' && step.extra) {
        renderWolfSync(step.extra.wolfVotes, step.extra.wolfTeammates);
      } else {
        wolfSyncBox.classList.add('hidden');
      }

      const options = step.options || [];
      if (options.length === 0) {
        nightOptionsEl.classList.add('hidden');
        nightActionsRow.classList.remove('hidden');
        btnNightConfirm.classList.add('hidden');
        return;
      }

      nightOptionsEl.classList.remove('hidden');
      nightActionsRow.classList.remove('hidden');
      btnNightConfirm.classList.remove('hidden');

      nightOptionsEl.innerHTML = options
        .map(
          (opt) => `
          <button type="button" class="night-option-btn" data-pid="${opt.publicId}">
            ${esc(opt.displayName)}
          </button>
        `
        )
        .join('');

      const maxSelect = Number(step.targetCount) || 1;
      nightOptionsEl.querySelectorAll('.night-option-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pid = btn.dataset.pid;
          if (maxSelect === 1) {
            selectedNightTargets = [pid];
          } else {
            if (selectedNightTargets.includes(pid)) {
              selectedNightTargets = selectedNightTargets.filter((x) => x !== pid);
            } else if (selectedNightTargets.length < maxSelect) {
              selectedNightTargets.push(pid);
            }
          }

          nightOptionsEl.querySelectorAll('.night-option-btn').forEach((b) => {
            b.classList.toggle('selected', selectedNightTargets.includes(b.dataset.pid));
          });

          // Với Ma sói: chạm để đồng đội thấy ngay theo thời gian thực
          if (step.actionType === 'wolf_vote') {
            socket.emit('player:night_action', {
              stepRoleId: step.roleId || 'werewolf',
              action: 'select',
              targets: selectedNightTargets,
              confirm: false
            });
          }
        });
      });

      btnNightConfirm.textContent = step.actionType === 'wolf_vote' ? '🐺 Chốt mục tiêu' : 'Xác nhận';
      btnNightConfirm.onclick = () => {
        if (selectedNightTargets.length < maxSelect) {
          showError(`Vui lòng chọn đủ ${maxSelect} người.`);
          return;
        }
        showError('');
        socket.emit('player:night_action', {
          stepRoleId: step.roleId,
          action: 'confirm',
          targets: selectedNightTargets,
          confirm: true
        });
        nightOptionsEl.classList.add('hidden');
        nightActionsRow.classList.add('hidden');
        nightPrompt.textContent = 'Đã gửi lựa chọn. Chờ chuyển lượt...';
      };
    }

    function renderWolfSync(votes, teammates) {
      if (!teammates && !votes) return;
      const teamList = teammates || activeNightStep?.extra?.wolfTeammates || [];
      const nameById = new Map(teamList.map((w) => [w.publicId, w.displayName]));
      const optMap = new Map((activeNightStep?.options || []).map((o) => [o.publicId, o.displayName]));

      const lines = teamList.map((w) => {
        const chosen = votes?.[w.publicId];
        let targetText = 'chưa chọn';
        if (Array.isArray(chosen)) {
          targetText = chosen.length > 0 ? chosen.map((id) => optMap.get(id) || id).join(', ') : 'chưa chọn';
        } else if (chosen === 'skip') {
          targetText = 'Không cắn ai';
        } else if (chosen) {
          targetText = optMap.get(chosen) || chosen;
        }
        return `• ${esc(nameById.get(w.publicId) || w.displayName)}: <strong>${esc(targetText)}</strong>`;
      });

      wolfSyncBox.innerHTML = `<div><strong>Đồng bọn Ma sói đang chọn:</strong></div>${lines.join('<br/>')}`;
      wolfSyncBox.classList.remove('hidden');
    }

    function addNightFeedback(data) {
      if (!data?.message) return;
      nightFeedbackHistory.push(data.message);
      nightFeedbackList.innerHTML = nightFeedbackHistory.map((m) => `<div>• ${esc(m)}</div>`).join('');
      nightFeedbackList.classList.remove('hidden');
    }

    function renderDayVoting(alivePlayers, deadPlayers, revoteCandidates) {
      const canVoteHere = isAlive && !isLostVote && ['day_discussion', 'day_vote', 'day_revote'].includes(currentPhase);
      const allowedSet = Array.isArray(revoteCandidates) ? new Set(revoteCandidates) : null;

      voteListEl.innerHTML = alivePlayers
        .map((p) => {
          const isMe = p.publicId === myPublicId;
          const isAllowed = !allowedSet || allowedSet.has(p.publicId);
          const canVoteThisPlayer = canVoteHere && isAllowed && (!isMe || allowSelfVote);
          const isPicked = mySelectedVote === p.publicId;
          const btnClass = isPicked ? 'btn-warn' : 'btn-primary';
          const btnText = isPicked ? `✓ Đã vote ${esc(p.displayName)}` : `Vote cho ${esc(p.displayName)}`;

          return `
            <div class="vote-row">
              <span>
                <strong>${esc(p.displayName)}</strong>
                ${isMe ? '<span class="badge" style="margin-left:0.3rem;">Bạn</span>' : ''}
              </span>
              ${
                canVoteThisPlayer
                  ? `<button type="button" class="btn btn-sm ${btnClass} btn-vote-player" data-pid="${p.publicId}">${btnText}</button>`
                  : `<span class="muted">${!isAllowed ? 'Không thuộc diện hòa' : isMe && canVoteHere ? 'Không tự vote' : ''}</span>`
              }
            </div>
          `;
        })
        .join('');

      voteListEl.querySelectorAll('.btn-vote-player').forEach((btn) => {
        btn.addEventListener('click', () => {
          socket.emit('player:cast_vote', { targetId: btn.dataset.pid });
        });
      });

      btnVoteSkip.classList.toggle('hidden', !canVoteHere);
      const isSkipPicked = mySelectedVote === 'skip';
      btnVoteSkip.className = `btn btn-block ${isSkipPicked ? 'btn-warn' : 'btn-secondary'}`;
      btnVoteSkip.textContent = isSkipPicked
        ? '✓ Đang chọn: Không vote (chưa đủ dữ kiện)'
        : '✋ Không vote (chưa đủ dữ kiện)';

      btnVoteSkip.onclick = () => {
        socket.emit('player:cast_vote', { targetId: 'skip' });
      };

      deadPlayersWrap.classList.toggle('hidden', deadPlayers.length === 0);
      deadPlayersList.innerHTML = deadPlayers
        .map(
          (p) => `
          <li class="player-list-item is-dead">
            <span>💀 ${esc(p.displayName)}</span>
            <span class="muted">${esc(p.deathCycle || '')}</span>
          </li>
        `
        )
        .join('');
    }

    function handleMyVoteAck(targetId) {
      mySelectedVote = targetId;
      // Cập nhật lại màu nút chọn hiện tại mà không cần chờ phase change
      voteListEl.querySelectorAll('.btn-vote-player').forEach((btn) => {
        const picked = btn.dataset.pid === mySelectedVote;
        btn.className = `btn btn-sm ${picked ? 'btn-warn' : 'btn-primary'} btn-vote-player`;
        const rowName = btn.closest('.vote-row')?.querySelector('strong')?.textContent || '';
        btn.textContent = picked ? `✓ Đã vote ${rowName}` : `Vote cho ${rowName}`;
      });
      const isSkipPicked = mySelectedVote === 'skip';
      btnVoteSkip.className = `btn btn-block ${isSkipPicked ? 'btn-warn' : 'btn-secondary'}`;
      btnVoteSkip.textContent = isSkipPicked
        ? '✓ Đang chọn: Không vote (chưa đủ dữ kiện)'
        : '✋ Không vote (chưa đủ dữ kiện)';
    }

    function handleVoteUpdate(data) {
      voteProgressBadge.textContent = `Đã vote: ${data.votedCount} / ${data.totalAlive}`;
      if (data.result) {
        const res = data.result;
        const detailsHtml = (res.ballotDetails || [])
          .map((b) => `• ${esc(b.voterName)} ➔ <strong>${esc(b.targetName)}</strong>`)
          .join('<br/>');
        voteResultBox.innerHTML = `
          <div><strong>${esc(res.message)}</strong></div>
          <div style="margin-top:0.45rem; font-size:0.86rem;">${detailsHtml}</div>
        `;
        voteResultBox.classList.remove('hidden');
      }
    }

    function setChatHistory(messages) {
      chatMessagesEl.innerHTML = '';
      (messages || []).forEach((m) => appendChatMessage(m));
    }

    function appendChatMessage(msg) {
      const div = document.createElement('div');
      div.className = `chat-msg ${msg.channel === 'spectator' ? 'spectator' : ''}`;
      const prefix = msg.channel === 'spectator' ? '[Khán giả] ' : '';
      div.innerHTML = `<strong>${prefix}${esc(msg.senderName)}:</strong> ${esc(msg.text)}`;
      chatMessagesEl.appendChild(div);
      chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    }

    chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = chatInput.value.trim();
      if (!text) return;
      socket.emit('player:send_chat', { text });
      chatInput.value = '';
    });

    function renderSpectatorPanel(data) {
      spectatorPanel.classList.remove('hidden');
      spectatorRolesList.innerHTML = (data.allRoles || [])
        .map(
          (r) => `
          <div class="player-list-item ${r.alive ? '' : 'is-dead'}" style="margin-bottom:0.35rem;">
            <span>${esc(r.emoji || '🎭')} <strong>${esc(r.displayName)}</strong></span>
            <span class="badge">${esc(r.roleName)}</span>
          </div>
        `
        )
        .join('');

      spectatorNightLog.innerHTML =
        (data.nightLog || []).length > 0
          ? `<strong>Diễn biến đêm:</strong><br/>${data.nightLog.map((l) => `• ${esc(l)}`).join('<br/>')}`
          : 'Chưa có hành động đêm nào.';
    }

    function updateSpectatorState(data) {
      lastSpectatorState = data;
      if (isAlive || !enableSpectator) {
        spectatorPanel.classList.add('hidden');
        return;
      }
      renderSpectatorPanel(data);
    }

    function renderEndedSummary(data) {
      clearInterval(countdownInterval);
      hideRoleOverlay();

      endedWinnerBanner.textContent = data.winnerLabel || 'Ván chơi kết thúc';
      endedWinnerBanner.className = `alert ${
        data.winnerTeam === 'werewolf' ? 'alert-error' : 'alert-info'
      }`;

      endedPlayersList.innerHTML = (data.revealedPlayers || [])
        .map((p) => {
          const roleText = p.role ? `${esc(p.role.emoji || '')} ${esc(p.role.name)}` : '?';
          const badge = p.won
            ? '<span class="badge badge-success">Thắng</span>'
            : '<span class="badge">Thua</span>';
          return `
            <li class="player-list-item ${p.alive ? '' : 'is-dead'}">
              <div>
                <strong>${esc(p.summaryName)}</strong>
                <div class="muted">${roleText} • ${p.alive ? 'Sống sót' : esc(p.deathInfo?.cycle || 'Đã chết')}</div>
              </div>
              ${badge}
            </li>
          `;
        })
        .join('');

      endedTimeline.innerHTML = (data.timeline || [])
        .map((item) => {
          const evHtml = (item.events || []).map((e) => `<div>• ${esc(e)}</div>`).join('');
          return `
            <li class="timeline-item">
              <strong>${esc(item.cycle)}</strong>
              ${evHtml}
            </li>
          `;
        })
        .join('');
    }

    return {
      reset,
      setSelfInfo,
      setRole,
      setLover,
      updatePhase,
      handleNightStep,
      handleDeathPrompt,
      renderWolfSync,
      addNightFeedback,
      handleMyVoteAck,
      handleVoteUpdate,
      setChatHistory,
      appendChatMessage,
      updateSpectatorState,
      renderEndedSummary,
      showError
    };
  }

  global.GameViews = {
    createOnlineGameController
  };
})(window);
