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
    const nightOptionsEl = document.getElementById('night-options');
    const nightActionsRow = document.getElementById('night-actions-row');
    const btnNightConfirm = document.getElementById('btn-night-confirm');
    const btnNightSkip = document.getElementById('btn-night-skip');
    const nightFeedbackList = document.getElementById('night-feedback-list');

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
    let myPublicId = null;
    let myDisplayName = '';
    let isAlive = true;
    let currentPhase = 'night';
    let currentPhaseEndsAt = null;
    let countdownInterval = null;
    let mySelectedVote = null;
    let enableDayChat = true;
    let enableSpectator = true;

    let activeNightStep = null;
    let selectedNightTargets = [];
    let nightFeedbackHistory = [];
    let currentAlivePlayers = [];
    let lastSpectatorState = null;

    function reset() {
      myRole = null;
      wolfTeammates = null;
      isAlive = true;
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
      // Nếu lỗi xảy ra trong lúc gửi hành động đêm, mở lại nút chọn cho người chơi thao tác lại
      if (currentPhase === 'night' && activeNightStep && !activeNightStep.alreadySubmitted) {
        if ((activeNightStep.options || []).length > 0) {
          nightOptionsEl.classList.remove('hidden');
        }
        nightActionsRow.classList.remove('hidden');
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

      rolePeekCard.innerHTML = `
        <div class="role-emoji">${myRole.emoji || '🎭'}</div>
        <div class="role-name">${esc(myRole.name)}</div>
        <div class="badge ${teamClass}" style="margin-bottom:0.7rem;">${global.UiHelpers.formatTeamLabel(myRole.team)}</div>
        <div class="role-desc" style="margin:0 auto;">${esc(myRole.description || '')}</div>
        ${teammatesHtml}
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

    function updatePhase(data) {
      showError('');
      const prevPhase = currentPhase;
      currentPhase = data.phase;
      enableDayChat = Boolean(data.enableDayChat);
      enableSpectator = Boolean(data.enableSpectatorForDead);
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
        day_discussion: `☀️ Thảo luận Ngày ${data.dayNumber}`,
        day_vote: `🗳️ Bỏ phiếu Ngày ${data.dayNumber}`,
        day_revote: `⚖️ Bỏ phiếu lại (Ngày ${data.dayNumber})`
      };
      phaseBadge.textContent = phaseLabels[data.phase] || data.phase;
      announcementEl.textContent = data.announcement || '';

      const isNight = data.phase === 'night';
      nightPanel.classList.toggle('hidden', !isNight);
      dayPanel.classList.toggle('hidden', isNight);

      if (isNight) {
        startCountdown(null);
        voteResultBox.classList.add('hidden');
        renderFakeNightWait();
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
      nightOptionsEl.classList.add('hidden');
      nightActionsRow.classList.add('hidden');
    }

    function handleNightStep(step) {
      if (step.isFakeWait || !step.isYourTurn) {
        renderFakeNightWait();
        return;
      }

      activeNightStep = step;
      selectedNightTargets = [];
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
    }

    function renderWolfSync(votes, teammates) {
      if (!teammates && !votes) return;
      const teamList = teammates || activeNightStep?.extra?.wolfTeammates || [];
      const nameById = new Map(teamList.map((w) => [w.publicId, w.displayName]));
      const optMap = new Map((activeNightStep?.options || []).map((o) => [o.publicId, o.displayName]));

      const lines = teamList.map((w) => {
        const chosen = votes?.[w.publicId];
        const targetText = !chosen
          ? 'chưa chọn'
          : chosen === 'skip'
          ? 'Không cắn ai'
          : optMap.get(chosen) || chosen;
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
      const canVoteHere = isAlive && ['day_discussion', 'day_vote', 'day_revote'].includes(currentPhase);
      const allowedSet = Array.isArray(revoteCandidates) ? new Set(revoteCandidates) : null;

      voteListEl.innerHTML = alivePlayers
        .map((p) => {
          const isMe = p.publicId === myPublicId;
          const isAllowed = !allowedSet || allowedSet.has(p.publicId);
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
                canVoteHere && isAllowed
                  ? `<button type="button" class="btn btn-sm ${btnClass} btn-vote-player" data-pid="${p.publicId}">${btnText}</button>`
                  : `<span class="muted">${isAllowed ? '' : 'Không thuộc diện hòa'}</span>`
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
            <span>${r.emoji || '🎭'} <strong>${esc(r.displayName)}</strong></span>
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
          const roleText = p.role ? `${p.role.emoji || ''} ${esc(p.role.name)}` : '?';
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
      updatePhase,
      handleNightStep,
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
