const fs = require('fs');
const path = require('path');

const DEFAULT_DATA_DIR = path.join(__dirname, '..', '..', 'data');

function createStorage(customDataDir) {
  const dataDir = customDataDir || DEFAULT_DATA_DIR;
  const rolesPath = path.join(dataDir, 'roles.json');
  const configPath = path.join(dataDir, 'config.json');
  const historyPath = path.join(dataDir, 'history.json');

  function ensureDataDir() {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
  }

  function writeJsonSafe(filePath, data) {
    ensureDataDir();
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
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

  function loadRoles() {
    const data = readJsonSafe(rolesPath, { roles: [] });
    return Array.isArray(data.roles) ? data.roles : [];
  }

  function saveRoles(roles) {
    writeJsonSafe(rolesPath, { roles });
  }

  function loadConfig() {
    return readJsonSafe(configPath, {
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
    writeJsonSafe(configPath, config);
  }

  function loadHistory() {
    const data = readJsonSafe(HISTORY_PATH_COMPAT(historyPath), { games: [] });
    return Array.isArray(data.games) ? data.games : [];
  }

  function appendGameHistory(gameRecord) {
    const games = loadHistory();
    games.unshift(gameRecord);
    writeJsonSafe(historyPath, { games });
  }

  return {
    DATA_DIR: dataDir,
    loadRoles,
    saveRoles,
    loadConfig,
    saveConfig,
    loadHistory,
    appendGameHistory
  };
}

function HISTORY_PATH_COMPAT(p) {
  return p;
}

const defaultStorage = createStorage(DEFAULT_DATA_DIR);

module.exports = {
  ...defaultStorage,
  createStorage
};
