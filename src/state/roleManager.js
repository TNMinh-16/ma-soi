const crypto = require('crypto');

const VALID_TEAMS = new Set(['villager', 'werewolf', 'third_party']);
const VALID_ACTIVE_NIGHTS = new Set(['none', 'first_only', 'every']);
const VALID_ACTION_TYPES = new Set([
  'none',
  'select_one',
  'select_two',
  'wolf_vote',
  'protect',
  'inspect_role',
  'witch_potions',
  'shoot_on_death',
  'matchmake'
]);
const VALID_THIRD_PARTY_WIN = new Set(['survive_to_end', 'last_standing', 'lynched_day']);

function slugifyRoleId(name) {
  const base = String(name || 'role')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return base || 'custom_role';
}

function generateUniqueRoleId(name, existingRoles) {
  const used = new Set(existingRoles.map((r) => r.id));
  const base = slugifyRoleId(name);
  if (!used.has(base)) return base;
  let idx = 2;
  while (used.has(`${base}_${idx}`)) idx += 1;
  return `${base}_${idx}`;
}

function sanitizeRolePayload(input, existingRole = null) {
  const name = String(input?.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 40) {
    return { ok: false, error: 'Tên lá bài phải từ 1 đến 40 ký tự.' };
  }

  const emoji = String(input?.emoji || '🎭').trim().slice(0, 8) || '🎭';
  const team = VALID_TEAMS.has(input?.team) ? input.team : 'villager';
  const description = String(input?.description || '').trim().slice(0, 400);
  const activeNights = VALID_ACTIVE_NIGHTS.has(input?.activeNights) ? input.activeNights : 'none';
  const nightOrder = activeNights === 'none' ? 0 : Math.max(0, Math.min(999, Math.floor(Number(input?.nightOrder) || 0)));
  const actionType = VALID_ACTION_TYPES.has(input?.actionType) ? input.actionType : 'none';

  const rawParams = input?.actionParams && typeof input.actionParams === 'object' ? input.actionParams : {};
  let defaultTargetCount = 0;
  if (actionType === 'select_two' || actionType === 'matchmake') defaultTargetCount = 2;
  else if (actionType !== 'none') defaultTargetCount = 1;

  const targetCount = Math.max(0, Math.min(2, Math.floor(Number(rawParams.targetCount ?? defaultTargetCount) || 0)));
  const usesPerGameRaw = rawParams.usesPerGame;
  const usesPerGame =
    usesPerGameRaw === null || usesPerGameRaw === '' || usesPerGameRaw === undefined
      ? null
      : Math.max(1, Math.min(99, Math.floor(Number(usesPerGameRaw) || 1)));

  const specialHandler =
    typeof rawParams.specialHandler === 'string' && rawParams.specialHandler.trim()
      ? rawParams.specialHandler.trim()
      : null;

  const thirdPartyWinCondition =
    team === 'third_party'
      ? VALID_THIRD_PARTY_WIN.has(input?.thirdPartyWinCondition)
        ? input.thirdPartyWinCondition
        : 'survive_to_end'
      : null;

  const role = {
    id: existingRole ? existingRole.id : null,
    name,
    emoji,
    team,
    description,
    nightOrder,
    activeNights,
    actionType,
    actionParams: {
      targetCount,
      allowSelf: Boolean(rawParams.allowSelf),
      allowSameConsecutive: rawParams.allowSameConsecutive !== false,
      usesPerGame,
      saveUses: Math.max(0, Math.min(10, Math.floor(Number(rawParams.saveUses ?? (actionType === 'witch_potions' ? 1 : 0)) || 0))),
      killUses: Math.max(0, Math.min(10, Math.floor(Number(rawParams.killUses ?? (actionType === 'witch_potions' ? 1 : 0)) || 0))),
      allowBothPotionsSameNight: Boolean(rawParams.allowBothPotionsSameNight),
      revealMode: rawParams.revealMode === 'exact_role' ? 'exact_role' : 'team',
      specialHandler
    },
    thirdPartyWinCondition,
    isDefault: existingRole ? Boolean(existingRole.isDefault) : false
  };

  return { ok: true, role };
}

class RoleManager {
  constructor(storage) {
    this.storage = storage;
  }

  listRoles() {
    return this.storage.loadRoles();
  }

  createRole(roleData) {
    const roles = this.storage.loadRoles();
    const res = sanitizeRolePayload(roleData, null);
    if (!res.ok) return res;

    res.role.id = generateUniqueRoleId(res.role.name, roles);
    res.role.isDefault = false;
    roles.push(res.role);
    this.storage.saveRoles(roles);
    return { ok: true, role: res.role, roles };
  }

  updateRole(roleId, roleData) {
    const roles = this.storage.loadRoles();
    const idx = roles.findIndex((r) => r.id === roleId);
    if (idx === -1) return { ok: false, error: 'Không tìm thấy lá bài cần sửa.' };

    const res = sanitizeRolePayload(roleData, roles[idx]);
    if (!res.ok) return res;

    roles[idx] = res.role;
    this.storage.saveRoles(roles);
    return { ok: true, role: res.role, roles };
  }

  duplicateRole(roleId) {
    const roles = this.storage.loadRoles();
    const src = roles.find((r) => r.id === roleId);
    if (!src) return { ok: false, error: 'Không tìm thấy lá bài cần nhân bản.' };

    const cloned = JSON.parse(JSON.stringify(src));
    cloned.name = `${src.name} (Bản sao)`.slice(0, 40);
    cloned.id = generateUniqueRoleId(cloned.name, roles) || `role_${crypto.randomBytes(3).toString('hex')}`;
    cloned.isDefault = false;

    roles.push(cloned);
    this.storage.saveRoles(roles);
    return { ok: true, role: cloned, roles };
  }

  deleteRole(roleId) {
    const roles = this.storage.loadRoles();
    const idx = roles.findIndex((r) => r.id === roleId);
    if (idx === -1) return { ok: false, error: 'Không tìm thấy lá bài cần xóa.' };
    if (roles.length <= 1) {
      return { ok: false, error: 'Phải giữ lại ít nhất 1 lá bài trong hệ thống.' };
    }

    roles.splice(idx, 1);
    this.storage.saveRoles(roles);
    return { ok: true, deletedId: roleId, roles };
  }
}

module.exports = {
  RoleManager,
  sanitizeRolePayload
};
