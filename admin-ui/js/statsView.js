/**
 * Hiển thị lịch sử các ván đã chơi (data/history.json) và bảng thống kê trên Trang Admin:
 * - Thống kê theo tên thật
 * - Thống kê theo phe
 * - Thống kê theo lá bài
 * - Danh sách lịch sử từng ván kèm chi tiết vai và dòng thời gian
 */
(function attachStatsView(global) {
  function formatDateTimeVi(isoString) {
    if (!isoString) return '--';
    try {
      const d = new Date(isoString);
      return d.toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
      });
    } catch {
      return isoString;
    }
  }

  function createStatsView({ socket }) {
    const esc = global.UiHelpers.escapeHtml;

    const btnRefresh = document.getElementById('btn-refresh-stats');
    const summaryBadge = document.getElementById('stats-summary-badge');
    const playersBody = document.getElementById('stats-players-body');
    const teamsBody = document.getElementById('stats-teams-body');
    const rolesBody = document.getElementById('stats-roles-body');
    const historyList = document.getElementById('stats-history-list');

    if (btnRefresh && socket) {
      btnRefresh.addEventListener('click', () => {
        socket.emit('admin:get_stats');
      });
    }

    function renderStats(summary = {}) {
      const totalGames = Number(summary.totalGames) || 0;
      const byPlayer = summary.byPlayer || [];
      const byTeam = summary.byTeam || [];
      const byRole = summary.byRole || [];
      const history = summary.history || [];

      if (summaryBadge) {
        summaryBadge.textContent = `Tổng: ${totalGames} ván • ${byPlayer.length} người chơi`;
      }

      if (playersBody) {
        if (byPlayer.length === 0) {
          playersBody.innerHTML = `<tr><td colspan="6" class="muted">Chưa có dữ liệu thống kê người chơi.</td></tr>`;
        } else {
          playersBody.innerHTML = byPlayer
            .map(
              (p) => `
              <tr>
                <td><strong>${esc(p.realName)}</strong></td>
                <td>${p.gamesPlayed}</td>
                <td style="color:var(--badge-text-success); font-weight:700;">${p.wins}</td>
                <td>${p.losses}</td>
                <td>${p.aliveEndings}</td>
                <td><span class="badge ${p.winRate >= 50 ? 'badge-success' : ''}">${p.winRate}%</span></td>
              </tr>
            `
            )
            .join('');
        }
      }

      if (teamsBody) {
        if (totalGames === 0 && byTeam.every((t) => t.playerAppearances === 0)) {
          teamsBody.innerHTML = `<tr><td colspan="4" class="muted">Chưa có dữ liệu phe thắng.</td></tr>`;
        } else {
          teamsBody.innerHTML = byTeam
            .map(
              (t) => `
              <tr>
                <td><strong>${esc(t.label)}</strong></td>
                <td>${t.gamesWon}</td>
                <td><span class="badge">${t.winRate}%</span></td>
                <td>${t.playerWins} / ${t.playerAppearances}</td>
              </tr>
            `
            )
            .join('');
        }
      }

      if (rolesBody) {
        if (byRole.length === 0) {
          rolesBody.innerHTML = `<tr><td colspan="5" class="muted">Chưa có dữ liệu lá bài.</td></tr>`;
        } else {
          rolesBody.innerHTML = byRole
            .map(
              (r) => `
              <tr>
                <td>${esc(r.roleEmoji || '🎭')} <strong>${esc(r.roleName)}</strong></td>
                <td>${r.gamesPlayed}</td>
                <td style="color:var(--badge-text-success); font-weight:700;">${r.wins}</td>
                <td>${r.losses}</td>
                <td><span class="badge">${r.winRate}%</span></td>
              </tr>
            `
            )
            .join('');
        }
      }

      if (historyList) {
        if (history.length === 0) {
          historyList.innerHTML = `<p class="muted">Chưa có ván Online hoàn chỉnh nào được lưu.</p>`;
        } else {
          historyList.innerHTML = history
            .map((g, idx) => {
              const playerHtml = (g.players || [])
                .map((p) => {
                  const badge = p.won
                    ? '<span class="badge badge-success">Thắng</span>'
                    : '<span class="badge">Thua</span>';
                  return `
                    <li class="history-player-row">
                      <span>${esc(p.roleEmoji || '🎭')} <strong>${esc(p.summaryName || p.realName)}</strong> — ${esc(p.roleName)} ${p.alive ? '(Sống)' : '(💀 Chết)'}</span>
                      ${badge}
                    </li>
                  `;
                })
                .join('');

              const timelineHtml = (g.timeline || [])
                .map((item) => `<div>• <strong>${esc(item.cycle)}:</strong> ${(item.events || []).map((e) => esc(e)).join(' | ')}</div>`)
                .join('');

              return `
                <details class="history-card" ${idx === 0 ? 'open' : ''}>
                  <summary class="history-summary">
                    <span>
                      <strong>${esc(g.winnerLabel || 'Kết thúc ván')}</strong>
                      <span class="muted"> • Phòng ${esc(g.roomCode)} • ${g.daysCount || 1} ngày • ${esc(formatDateTimeVi(g.endedAt))}</span>
                    </span>
                    <span class="badge ${g.winnerTeam === 'werewolf' ? 'badge-danger' : 'badge-success'}">${g.players?.length || 0} người</span>
                  </summary>
                  <div class="history-detail-body">
                    <ul class="history-player-list">${playerHtml}</ul>
                    ${timelineHtml ? `<div class="history-timeline muted">${timelineHtml}</div>` : ''}
                  </div>
                </details>
              `;
            })
            .join('');
        }
      }
    }

    return {
      renderStats
    };
  }

  global.StatsView = {
    createStatsView
  };
})(window);
