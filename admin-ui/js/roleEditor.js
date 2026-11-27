/**
 * Module quản lý Form chỉnh sửa, thêm mới, nhân bản và xóa lá bài trên Trang Admin.
 * Lưu trực tiếp vào data/roles.json thông qua sự kiện Socket.IO `admin:roles_crud`.
 */
(function attachRoleEditor(global) {
  function createRoleEditor({ socket }) {
    const esc = global.UiHelpers.escapeHtml;

    const listEl = document.getElementById('role-editor-list');
    const formEl = document.getElementById('role-editor-form');
    const formTitleEl = document.getElementById('role-form-title');
    const idInput = document.getElementById('role-edit-id');
    const nameInput = document.getElementById('role-edit-name');
    const emojiInput = document.getElementById('role-edit-emoji');
    const emojiPaletteEl = document.getElementById('role-emoji-palette');
    const teamSelect = document.getElementById('role-edit-team');
    const thirdWinWrap = document.getElementById('role-edit-third-win-wrap');
    const thirdWinSelect = document.getElementById('role-edit-third-win');
    const descInput = document.getElementById('role-edit-description');
    const activeNightsSelect = document.getElementById('role-edit-active-nights');
    const nightOrderInput = document.getElementById('role-edit-night-order');
    const actionTypeSelect = document.getElementById('role-edit-action-type');

    const paramAllowSelf = document.getElementById('role-param-allow-self');
    const paramAllowConsecutive = document.getElementById('role-param-allow-consecutive');
    const paramRevealModeWrap = document.getElementById('role-param-reveal-wrap');
    const paramRevealMode = document.getElementById('role-param-reveal-mode');
    const paramWitchWrap = document.getElementById('role-param-witch-wrap');
    const paramSaveUses = document.getElementById('role-param-save-uses');
    const paramKillUses = document.getElementById('role-param-kill-uses');
    const paramAllowBoth = document.getElementById('role-param-allow-both');
    const paramSpecial = document.getElementById('role-param-special');

    const btnNewRole = document.getElementById('btn-role-new');
    const btnResetForm = document.getElementById('btn-role-cancel');
    const statusNoteEl = document.getElementById('role-editor-status');

    let rolesCache = [];
    let pendingStatusMessage = '';

    const ACTION_LABELS = {
      none: 'Không hành động',
      select_one: 'Chọn 1 người',
      select_two: 'Chọn 2 người',
      wolf_vote: 'Sói bỏ phiếu chung',
      protect: 'Bảo vệ',
      inspect_role: 'Xem vai / soi',
      witch_potions: 'Cứu / giết (Phù thủy)',
      shoot_on_death: 'Bắn khi chết',
      matchmake: 'Ghép đôi'
    };

    function syncConditionalFields() {
      thirdWinWrap.classList.toggle('hidden', teamSelect.value !== 'third_party');
      paramRevealModeWrap.classList.toggle('hidden', actionTypeSelect.value !== 'inspect_role');
      paramWitchWrap.classList.toggle('hidden', actionTypeSelect.value !== 'witch_potions');
      nightOrderInput.disabled = activeNightsSelect.value === 'none';
    }

    function resetFormToNew() {
      formTitleEl.textContent = '➕ Thêm lá bài mới';
      idInput.value = '';
      nameInput.value = '';
      emojiInput.value = '🎭';
      teamSelect.value = 'villager';
      thirdWinSelect.value = 'survive_to_end';
      descInput.value = '';
      activeNightsSelect.value = 'none';
      nightOrderInput.value = 0;
      actionTypeSelect.value = 'none';
      paramAllowSelf.checked = false;
      paramAllowConsecutive.checked = true;
      paramRevealMode.value = 'team';
      paramSaveUses.value = 1;
      paramKillUses.value = 1;
      paramAllowBoth.checked = false;
      paramSpecial.value = '';
      syncConditionalFields();
    }

    function loadRoleIntoForm(role) {
      formTitleEl.textContent = `✏️ Chỉnh sửa: ${role.name}`;
      idInput.value = role.id;
      nameInput.value = role.name || '';
      emojiInput.value = role.emoji || '🎭';
      teamSelect.value = role.team || 'villager';
      thirdWinSelect.value = role.thirdPartyWinCondition || 'survive_to_end';
      descInput.value = role.description || '';
      activeNightsSelect.value = role.activeNights || 'none';
      nightOrderInput.value = Number(role.nightOrder) || 0;
      actionTypeSelect.value = role.actionType || 'none';

      const p = role.actionParams || {};
      paramAllowSelf.checked = Boolean(p.allowSelf);
      paramAllowConsecutive.checked = p.allowSameConsecutive !== false;
      paramRevealMode.value = p.revealMode || 'team';
      paramSaveUses.value = p.saveUses ?? 1;
      paramKillUses.value = p.killUses ?? 1;
      paramAllowBoth.checked = Boolean(p.allowBothPotionsSameNight);
      paramSpecial.value = p.specialHandler || '';
      syncConditionalFields();
    }

    function renderList(roles) {
      rolesCache = Array.isArray(roles) ? roles : [];
      listEl.innerHTML = rolesCache
        .map((role) => {
          const teamClass =
            role.team === 'werewolf' ? 'badge-danger' : role.team === 'third_party' ? 'badge-warn' : 'badge-success';
          const nightLabel =
            role.activeNights === 'none'
              ? 'Không gọi đêm'
              : `${role.activeNights === 'first_only' ? 'Đêm 1' : 'Mọi đêm'} (#${role.nightOrder || 0})`;
          return `
            <div class="role-card-item">
              <div>
                <div style="display:flex; align-items:center; gap:0.45rem; flex-wrap:wrap;">
                  <span style="font-size:1.35rem;">${esc(role.emoji || '🎭')}</span>
                  <strong>${esc(role.name)}</strong>
                  <span class="badge ${teamClass}" style="font-size:0.72rem;">${global.UiHelpers.formatTeamLabel(role.team)}</span>
                </div>
                <div class="muted" style="font-size:0.82rem; margin-top:0.2rem;">
                  ${esc(ACTION_LABELS[role.actionType] || role.actionType)} • ${nightLabel}
                </div>
              </div>
              <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-secondary btn-role-edit" data-id="${role.id}">Sửa</button>
                <button type="button" class="btn btn-sm btn-secondary btn-role-dup" data-id="${role.id}">Nhân bản</button>
                <button type="button" class="btn btn-sm btn-danger btn-role-del" data-id="${role.id}">Xóa</button>
              </div>
            </div>
          `;
        })
        .join('');

      listEl.querySelectorAll('.btn-role-edit').forEach((btn) => {
        btn.addEventListener('click', () => {
          const role = rolesCache.find((r) => r.id === btn.dataset.id);
          if (role) loadRoleIntoForm(role);
        });
      });

      listEl.querySelectorAll('.btn-role-dup').forEach((btn) => {
        btn.addEventListener('click', () => {
          pendingStatusMessage = 'Đã nhân bản lá bài!';
          socket.emit('admin:roles_crud', { action: 'duplicate', roleId: btn.dataset.id });
        });
      });

      listEl.querySelectorAll('.btn-role-del').forEach((btn) => {
        btn.addEventListener('click', () => {
          const role = rolesCache.find((r) => r.id === btn.dataset.id);
          if (!role) return;
          pendingStatusMessage = `Đã xóa lá bài "${role.name}".`;
          socket.emit('admin:roles_crud', { action: 'delete', roleId: btn.dataset.id });
        });
      });
    }

    if (emojiPaletteEl) {
      emojiPaletteEl.querySelectorAll('.emoji-pick').forEach((btn) => {
        btn.addEventListener('click', () => {
          emojiInput.value = btn.textContent.trim();
        });
      });
    }

    [teamSelect, actionTypeSelect, activeNightsSelect].forEach((el) => {
      el.addEventListener('change', syncConditionalFields);
    });

    btnNewRole.addEventListener('click', () => {
      resetFormToNew();
      statusNoteEl.textContent = '';
    });

    btnResetForm.addEventListener('click', () => {
      resetFormToNew();
      statusNoteEl.textContent = '';
    });

    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const roleData = {
        name: nameInput.value,
        emoji: emojiInput.value,
        team: teamSelect.value,
        thirdPartyWinCondition: teamSelect.value === 'third_party' ? thirdWinSelect.value : null,
        description: descInput.value,
        activeNights: activeNightsSelect.value,
        nightOrder: Number(nightOrderInput.value) || 0,
        actionType: actionTypeSelect.value,
        actionParams: {
          allowSelf: paramAllowSelf.checked,
          allowSameConsecutive: paramAllowConsecutive.checked,
          revealMode: paramRevealMode.value,
          saveUses: Number(paramSaveUses.value) || 0,
          killUses: Number(paramKillUses.value) || 0,
          allowBothPotionsSameNight: paramAllowBoth.checked,
          specialHandler: paramSpecial.value || null
        }
      };

      const editingId = idInput.value.trim();
      if (editingId) {
        pendingStatusMessage = `Đã cập nhật lá bài "${roleData.name}" vào data/roles.json.`;
        socket.emit('admin:roles_crud', { action: 'update', roleId: editingId, roleData });
      } else {
        pendingStatusMessage = `Đã thêm lá bài mới "${roleData.name}" vào data/roles.json.`;
        socket.emit('admin:roles_crud', { action: 'create', roleData });
        resetFormToNew();
      }
    });

    resetFormToNew();

    return {
      renderList(roles) {
        renderList(roles);
        if (pendingStatusMessage) {
          statusNoteEl.textContent = pendingStatusMessage;
          pendingStatusMessage = '';
        }
        if (idInput.value && !rolesCache.some((r) => r.id === idInput.value)) {
          resetFormToNew();
        }
      },
      clearPendingStatus() {
        pendingStatusMessage = '';
        statusNoteEl.textContent = '';
      }
    };
  }

  global.RoleEditor = {
    createRoleEditor
  };
})(window);
