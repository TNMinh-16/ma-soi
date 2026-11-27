/**
 * Component Chế độ 1 (CHIA BÀI):
 * - Mặc định lá bài úp kín
 * - Giữ ngón tay (hoặc giữ chuột) để lật xem vai
 * - Thả tay ra lập tức úp lại
 * - Có nút "Ẩn nhanh" và tự động úp khi chuyển tab hoặc xoay màn hình
 */
(function attachDealCardView(global) {
  function createDealCardController({ cardEl, quickHideBtn, statusTextEl }) {
    let currentRole = null;
    let isRevealed = false;
    let isLockedHidden = false; // Khi bấm "Ẩn nhanh" thì khóa tạm thời cho đến khi nhấn giữ lại rõ ràng

    function render() {
      if (!currentRole) {
        cardEl.classList.remove('is-revealed', 'team-werewolf', 'team-villager', 'team-third_party');
        cardEl.innerHTML = `
          <div class="card-back-icon">🃏</div>
          <div class="card-hold-hint">Đang chờ chủ phòng chia bài...</div>
        `;
        return;
      }

      cardEl.classList.remove('team-werewolf', 'team-villager', 'team-third_party');
      cardEl.classList.add(`team-${currentRole.team || 'villager'}`);

      if (!isRevealed) {
        cardEl.classList.remove('is-revealed');
        cardEl.innerHTML = `
          <div class="card-back-icon">🐺</div>
          <div class="card-hold-hint">NHẤN GIỮ ĐỂ XEM VAI CỦA BẠN</div>
          <p class="muted" style="margin-top:0.5rem;">Thả tay ra lá bài sẽ tự úp lại ngay</p>
        `;
        if (statusTextEl) {
          statusTextEl.textContent = isLockedHidden
            ? 'Đã ẩn nhanh. Nhấn giữ lá bài khi an toàn để xem lại.'
            : 'Lá bài đang úp an toàn.';
        }
      } else {
        cardEl.classList.add('is-revealed');
        const teamClass =
          currentRole.team === 'werewolf'
            ? 'badge-danger'
            : currentRole.team === 'third_party'
            ? 'badge-warn'
            : 'badge-success';

        cardEl.innerHTML = `
          <div class="role-emoji">${escapeHtml(currentRole.emoji || '🎭')}</div>
          <div class="role-name">${escapeHtml(currentRole.name)}</div>
          <div class="badge ${teamClass} role-team">${global.UiHelpers.formatTeamLabel(currentRole.team)}</div>
          <div class="role-desc">${escapeHtml(currentRole.description || '')}</div>
        `;
        if (statusTextEl) {
          statusTextEl.textContent = 'Đang mở bài — thả tay để úp lại!';
        }
      }
    }

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function showCard() {
      if (!currentRole) return;
      isLockedHidden = false;
      isRevealed = true;
      render();
    }

    function hideCard(lockQuick = false) {
      if (lockQuick) isLockedHidden = true;
      if (!isRevealed && !lockQuick) return;
      isRevealed = false;
      render();
    }

    // Xử lý giữ ngón tay / giữ chuột bằng Pointer Events thống nhất
    cardEl.addEventListener('pointerdown', (e) => {
      if (!currentRole) return;
      e.preventDefault();
      try {
        cardEl.setPointerCapture(e.pointerId);
      } catch {
        // Một số trình duyệt cũ không hỗ trợ setPointerCapture
      }
      showCard();
    });

    ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'].forEach((evt) => {
      cardEl.addEventListener(evt, () => hideCard(false));
    });

    // Dự phòng trên toàn cửa sổ để đảm bảo nhấc tay ở bất kỳ đâu bài cũng úp lại ngay
    ['pointerup', 'pointercancel', 'touchend', 'touchcancel'].forEach((evt) => {
      window.addEventListener(evt, () => hideCard(false));
    });

    // Chặn menu chuột phải / giữ lâu trên điện thoại
    cardEl.addEventListener('contextmenu', (e) => e.preventDefault());

    if (quickHideBtn) {
      quickHideBtn.addEventListener('click', () => {
        hideCard(true);
      });
    }

    // Tự động úp bài ngay khi xoay màn hình, mất focus hoặc chuyển sang app khác
    // (không lắng nghe resize vì thanh địa chỉ trình duyệt điện thoại co giãn sẽ làm úp bài nhầm)
    window.addEventListener('blur', () => hideCard(false));
    window.addEventListener('orientationchange', () => hideCard(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') {
        hideCard(true);
      }
    });

    return {
      setRole(role) {
        currentRole = role;
        isRevealed = false;
        isLockedHidden = false;
        render();
      },
      clear() {
        currentRole = null;
        isRevealed = false;
        isLockedHidden = false;
        render();
      },
      forceHide() {
        hideCard(true);
      }
    };
  }

  global.DealCardView = {
    createDealCardController
  };
})(window);
