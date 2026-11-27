/**
 * Các tiện ích phía trình duyệt:
 * - Rung điện thoại (fallback nhấp nháy màn hình nếu iOS/Safari không hỗ trợ)
 * - Giữ sáng màn hình (Screen Wake Lock API)
 * - Lưu/khôi phục sessionId theo từng mã phòng
 */
(function attachUiHelpers(global) {
  function formatTeamLabel(team) {
    if (team === 'werewolf') return 'Phe Ma sói';
    if (team === 'third_party') return 'Phe thứ ba';
    return 'Phe Dân làng';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Rung điện thoại; nếu trình duyệt không hỗ trợ (ví dụ iPhone Safari), nhấp nháy màn hình thay thế
  function triggerAlertFeedback(pattern = [180, 80, 180]) {
    let vibrated = false;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        vibrated = navigator.vibrate(pattern);
      }
    } catch {
      vibrated = false;
    }

    if (!vibrated && typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('flash-alert');
      void document.body.offsetWidth;
      document.body.classList.add('flash-alert');
    }
  }

  // Quản lý Screen Wake Lock để màn hình không tự tắt trong lúc chơi
  class WakeLockManager {
    constructor(onStatusChange) {
      this.sentinel = null;
      this.wanted = false;
      this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.wanted && !this.sentinel) {
          this.enable();
        }
      });
    }

    isSupported() {
      return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
    }

    async enable() {
      this.wanted = true;
      if (!this.isSupported()) {
        this.onStatusChange({ supported: false, active: false });
        return false;
      }
      try {
        if (this.sentinel) return true;
        this.sentinel = await navigator.wakeLock.request('screen');
        this.sentinel.addEventListener('release', () => {
          this.sentinel = null;
          this.onStatusChange({ supported: true, active: false });
        });
        this.onStatusChange({ supported: true, active: true });
        return true;
      } catch {
        this.onStatusChange({ supported: true, active: false });
        return false;
      }
    }

    async disable() {
      this.wanted = false;
      if (this.sentinel) {
        try {
          await this.sentinel.release();
        } catch {
          // Bỏ qua nếu đã giải phóng
        }
        this.sentinel = null;
      }
      this.onStatusChange({ supported: this.isSupported(), active: false });
    }
  }

  const LAST_ROOM_KEY = 'masoi_last_room';

  function savePlayerSession(roomCode, data) {
    if (!roomCode) return;
    const upper = String(roomCode).trim().toUpperCase();
    try {
      localStorage.setItem(`masoi_session_${upper}`, JSON.stringify(data));
      localStorage.setItem(LAST_ROOM_KEY, upper);
    } catch {
      // Bỏ qua nếu trình duyệt chặn localStorage
    }
  }

  function loadPlayerSession(roomCode) {
    if (!roomCode) return null;
    const upper = String(roomCode).trim().toUpperCase();
    try {
      const raw = localStorage.getItem(`masoi_session_${upper}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function clearPlayerSession(roomCode) {
    if (!roomCode) return;
    const upper = String(roomCode).trim().toUpperCase();
    try {
      localStorage.removeItem(`masoi_session_${upper}`);
      if (localStorage.getItem(LAST_ROOM_KEY) === upper) {
        localStorage.removeItem(LAST_ROOM_KEY);
      }
    } catch {
      // ignore
    }
  }

  function getLastRoomCode() {
    try {
      return localStorage.getItem(LAST_ROOM_KEY) || '';
    } catch {
      return '';
    }
  }

  global.UiHelpers = {
    formatTeamLabel,
    escapeHtml,
    triggerAlertFeedback,
    WakeLockManager,
    savePlayerSession,
    loadPlayerSession,
    clearPlayerSession,
    getLastRoomCode
  };
})(window);
