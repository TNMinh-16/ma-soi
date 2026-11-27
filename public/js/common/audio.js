/**
 * Bộ tổng hợp âm thanh ngoại tuyến (Web Audio API) & Giọng đọc quản trò tiếng Việt (SpeechSynthesis).
 * Hoạt động 100% offline không cần file mp3 bên ngoài.
 * Khi thiết bị không có giọng tiếng Việt (vi-VN) hoặc tắt tiếng, tự động hiện phụ đề chữ lên màn hình.
 */
(function attachSoundEngine(global) {
  const MUTE_KEY = 'ma_soi_sound_muted_v1';
  let audioCtx = null;
  let muted = false;
  let userUnlocked = false;
  let cachedVoices = [];
  let subtitleTimer = null;
  let lastSubtitleAt = 0;
  let recentSubtitleLines = [];

  try {
    muted = global.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    muted = false;
  }

  function refreshVoices() {
    if (!('speechSynthesis' in global)) return [];
    try {
      cachedVoices = global.speechSynthesis.getVoices() || [];
    } catch {
      cachedVoices = [];
    }
    return cachedVoices;
  }

  if ('speechSynthesis' in global) {
    refreshVoices();
    if (typeof global.speechSynthesis.addEventListener === 'function') {
      global.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    }
  }

  function ensureAudioContext() {
    const Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    return audioCtx;
  }

  // Mở khóa AudioContext sau thao tác chạm/bấm đầu tiên của người dùng
  function unlock() {
    userUnlocked = true;
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  function isMuted() {
    return muted;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    try {
      global.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // Bỏ qua nếu trình duyệt chặn storage
    }
    if (muted && 'speechSynthesis' in global) {
      try {
        global.speechSynthesis.cancel();
      } catch {
        // Bỏ qua
      }
    }
    return muted;
  }

  function toggleMuted() {
    return setMuted(!muted);
  }

  /**
   * Chỉ chạy tổng hợp Web Audio khi không tắt tiếng và AudioContext đã ở trạng thái running
   * (tránh tích tụ âm thanh bị dồn lại khi trình duyệt đang khóa autoplay).
   */
  function runWithAudio(fn) {
    if (muted) return;
    if (!userUnlocked) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;
    if (ctx.state === 'running') {
      fn(ctx);
      return;
    }
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (!muted && ctx.state === 'running') fn(ctx);
        })
        .catch(() => {});
    }
  }

  /**
   * Tiếng sói hú ban đêm (hai dao động trượt tần số tạo cảm giác vọng trong đêm).
   */
  function playWolfHowl() {
    runWithAudio((ctx) => {
      const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sine';

    osc1.frequency.setValueAtTime(195, now);
    osc1.frequency.exponentialRampToValueAtTime(420, now + 0.35);
    osc1.frequency.linearRampToValueAtTime(395, now + 0.85);
    osc1.frequency.exponentialRampToValueAtTime(155, now + 1.55);

    osc2.frequency.setValueAtTime(292, now);
    osc2.frequency.exponentialRampToValueAtTime(630, now + 0.35);
    osc2.frequency.linearRampToValueAtTime(590, now + 0.85);
    osc2.frequency.exponentialRampToValueAtTime(230, now + 1.55);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(950, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.25);
    gain.gain.setValueAtTime(0.14, now + 0.9);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.6);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 1.65);
      osc2.stop(now + 1.65);
    });
  }

  /**
   * Tiếng gà gáy / bình minh buổi sáng (4 nốt đặc trưng sáng sớm).
   */
  function playRoosterCrow() {
    runWithAudio((ctx) => {
      const now = ctx.currentTime;
      const notes = [
        { start: 0.0, dur: 0.14, from: 520, to: 660 },
        { start: 0.17, dur: 0.14, from: 660, to: 790 },
        { start: 0.35, dur: 0.16, from: 740, to: 880 },
        { start: 0.55, dur: 0.65, from: 880, to: 620 }
      ];

      for (const n of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.from, now + n.start);
        osc.frequency.exponentialRampToValueAtTime(n.to, now + n.start + n.dur);

        gain.gain.setValueAtTime(0.0001, now + n.start);
        gain.gain.linearRampToValueAtTime(0.14, now + n.start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      }
    });
  }

  /**
   * Tiếng chuông làng (chuyển sang bỏ phiếu hoặc sự kiện khẩn cấp).
   */
  function playBell() {
    runWithAudio((ctx) => {
      const now = ctx.currentTime;
      const partials = [
        { freq: 587.33, vol: 0.16, dur: 0.9 },
        { freq: 1174.66, vol: 0.07, dur: 0.65 },
        { freq: 1567.98, vol: 0.04, dur: 0.45 }
      ];

      for (const p of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(p.vol, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + p.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + p.dur + 0.02);
      }
    });
  }

  /**
   * Âm thanh chiến thắng cuối ván (hợp âm tươi sáng).
   */
  function playVictory() {
    runWithAudio((ctx) => {
      const now = ctx.currentTime;
      const freqs = [523.25, 659.25, 783.99, 1046.5];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = now + idx * 0.11;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.15, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.58);
      });
    });
  }

  /**
   * Âm thanh trầm khi thua ván.
   */
  function playDefeat() {
    runWithAudio((ctx) => {
      const now = ctx.currentTime;
      const freqs = [392.0, 349.23, 293.66];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = now + idx * 0.18;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.14, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.58);
      });
    });
  }

  function findVietnameseVoice() {
    const list = refreshVoices();
    return (
      list.find((v) => String(v.lang || '').toLowerCase().startsWith('vi-vn')) ||
      list.find((v) => String(v.lang || '').toLowerCase().startsWith('vi')) ||
      null
    );
  }

  /**
   * Đọc câu dẫn tiếng Việt bằng SpeechSynthesis nếu trình duyệt hỗ trợ và có giọng vi-VN.
   * Nếu không có giọng tiếng Việt (hoặc đang tắt tiếng), gọi callback onSubtitle để hiện chữ lên màn hình.
   */
  function speakVietnamese(text, { onSubtitle, interrupt = false } = {}) {
    if (!text) return { spoken: false, hasViVoice: false };

    const hasApi = 'speechSynthesis' in global && typeof global.SpeechSynthesisUtterance === 'function';
    const viVoice = hasApi ? findVietnameseVoice() : null;
    const canSpeak = !muted && hasApi && Boolean(viVoice);

    if (canSpeak) {
      try {
        if (interrupt) {
          global.speechSynthesis.cancel();
        }
        const utter = new global.SpeechSynthesisUtterance(text);
        utter.lang = viVoice.lang || 'vi-VN';
        utter.voice = viVoice;
        utter.rate = 1.02;
        utter.pitch = 1.0;
        global.speechSynthesis.speak(utter);
      } catch {
        // Bỏ qua lỗi runtime TTS của trình duyệt, phụ đề vẫn đảm bảo hiển thị
      }
    }

    if (typeof onSubtitle === 'function') {
      onSubtitle(text, {
        spoken: canSpeak,
        hasViVoice: Boolean(viVoice),
        muted,
        fallbackOnly: !canSpeak
      });
    }

    return {
      spoken: canSpeak,
      hasViVoice: Boolean(viVoice)
    };
  }

  /**
   * Tiện ích gắn vào phần tử DOM phụ đề chữ cho Admin hoặc Người chơi.
   */
  function showSubtitleBanner(bannerEl, text, meta = {}) {
    if (!bannerEl) return;
    if (!text) {
      bannerEl.classList.add('hidden');
      bannerEl.textContent = '';
      recentSubtitleLines = [];
      return;
    }

    let prefix = '🗣️ Quản trò:';
    if (meta.muted) {
      prefix = '🔇 Quản trò (đang tắt tiếng):';
    } else if (!meta.hasViVoice) {
      prefix = '💬 Quản trò (máy thiếu giọng vi-VN):';
    }

    const now = Date.now();
    // Nếu có 2 câu nối tiếp nhau trong cùng đợt chuyển pha (< 2.5 giây), giữ cả 2 dòng để không bị ghi đè mất chữ đầu
    if (now - lastSubtitleAt <= 2500 && recentSubtitleLines.length > 0) {
      recentSubtitleLines = [...recentSubtitleLines.slice(-1), text];
    } else {
      recentSubtitleLines = [text];
    }
    lastSubtitleAt = now;

    bannerEl.textContent = `${prefix} ${recentSubtitleLines.join('\n• ')}`;
    bannerEl.classList.remove('hidden');

    clearTimeout(subtitleTimer);
    subtitleTimer = setTimeout(() => {
      bannerEl.classList.add('hidden');
      recentSubtitleLines = [];
    }, 9500);
  }

  global.SoundEngine = {
    unlock,
    isMuted,
    setMuted,
    toggleMuted,
    playWolfHowl,
    playRoosterCrow,
    playBell,
    playVictory,
    playDefeat,
    findVietnameseVoice,
    speakVietnamese,
    showSubtitleBanner
  };
})(window);
