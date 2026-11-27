const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const ROLES_PATH = path.join(DATA_DIR, 'roles.json');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const HISTORY_PATH = path.join(DATA_DIR, 'history.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    ensureDataDir();
    if (!fs.existsSync(filePath)) {
      writeJsonSafe(filePath, fallback);
      return JSON.parse(JSON.stringify(fallback));
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`[storage] Lỗi đọc ${filePath}:`, err.message);
    return JSON.parse(JSON.stringify(fallback));
  }
}

function writeJsonSafe(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadRoles() {
  const data = readJsonSafe(ROLES_PATH, { roles: [] });
  return Array.isArray(data.roles) ? data.roles : [];
}

function saveRoles(roles) {
  writeJsonSafe(ROLES_PATH, { roles });
}

function loadConfig() {
  return readJsonSafe(CONFIG_PATH, {
    port: 3000,
    defaultMode: 'deal',
    defaultNameMode: 'real_name',
    defaultMaxPlayers: 8,
    settings: {
      voiceMode: 'off',
      enableDayChat: true,
      enableSpectatorForDead: true,
      tieRule: 'no_lynch',
      minNightSeconds: 5,
      nightSeconds: 25,
      discussionSeconds: 120,
      voteSeconds: 45,
      soundEnabled: true
    }
  });
}

function saveConfig(config) {
  writeJsonSafe(CONFIG_PATH, config);
}

function loadHistory() {
  const data = readJsonSafe(HISTORY_PATH, { games: [] });
  return Array.isArray(data.games) ? data.games : [];
}

function appendGameHistory(gameRecord) {
  const games = loadHistory();
  games.unshift(gameRecord);
  writeJsonSafe(HISTORY_PATH, { games });
}

module.exports = {
  DATA_DIR,
  loadRoles,
  saveRoles,
  loadConfig,
  saveConfig,
  loadHistory,
  appendGameHistory
};
