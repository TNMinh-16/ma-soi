const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const { requireLocalAdmin, requireAdminAccess, getLocalIPv4Addresses } = require('./src/utils/network');
const { createStorage } = require('./src/utils/storage');
const { RoomManager } = require('./src/state/roomManager');
const { RoleManager } = require('./src/state/roleManager');
const { setupSocketIO } = require('./src/sockets');

function createAppServer(options = {}) {
  const storage = createStorage(options.dataDir);
  const { loadRoles, loadConfig, saveConfig, loadHistory, appendGameHistory } = storage;
  const config = loadConfig();
  const port = Number(options.port ?? process.env.PORT ?? config.port ?? 3000);

  // Token bí mật ngẫu nhiên mỗi lần khởi chạy server, chỉ cấp qua endpoint Admin hợp lệ
  const adminToken = crypto.randomBytes(32).toString('hex');

  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: false,
    maxHttpBufferSize: 10 * 1024 // Giới hạn gói tin Socket.IO tối đa 10 KB
  });

  app.use(express.json());
  // Không tự tin tưởng proxy headers để tránh giả mạo IP
  app.set('trust proxy', false);

  const roomManager = new RoomManager({ loadRoles, loadConfig });
  const roleManager = new RoleManager(storage);

  // === KHU VỰC ADMIN ===
  // Local: chỉ chấp nhận loopback, không có proxy header
  // Cloud (ADMIN_PASSWORD được set): bảo vệ bằng Basic Auth
  const rawAdminPassword = options.adminPassword !== undefined ? options.adminPassword : process.env.ADMIN_PASSWORD;
  const adminPassword = typeof rawAdminPassword === 'string' && rawAdminPassword.length > 0 ? rawAdminPassword : '';
  const adminGuard = requireAdminAccess(adminPassword);
  app.use('/admin', adminGuard);
  app.use('/api/admin', adminGuard);

  // Endpoint trả token xác thực Socket.IO + dữ liệu khởi tạo cho trang Admin
  app.get('/api/admin/bootstrap', (req, res) => {
    res.json({
      adminToken,
      port,
      networkIps: getLocalIPv4Addresses(),
      roles: loadRoles(),
      config: loadConfig()
    });
  });

  // Phục vụ trang Admin từ thư mục riêng ngoài public/
  app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin-ui', 'admin.html'));
  });
  app.use('/admin', express.static(path.join(__dirname, 'admin-ui')));

  // === KHU VỰC NGƯỜI CHƠI (CÔNG KHAI QUA HOTSPOT / ĐƯỜNG HẦM) ===
  app.get('/api/room/:code', (req, res) => {
    const meta = roomManager.getPublicRoomMeta(req.params.code);
    if (!meta) return res.status(404).json({ error: 'Không tìm thấy phòng.' });
    return res.json({ meta });
  });
  app.use(express.static(path.join(__dirname, 'public')));

  // Thiết lập Socket.IO cho người chơi & Admin
  const { gameEngine } = setupSocketIO({
    io,
    adminToken,
    adminPassword,
    roomManager,
    roleManager,
    loadRoles,
    saveConfig,
    loadConfig,
    loadHistory,
    appendGameHistory,
    port
  });

  // Dọn dẹp toàn bộ bộ đếm thời gian khi server đóng
  httpServer.on('close', () => {
    gameEngine.clearAllTimers();
  });

  return {
    app,
    httpServer,
    io,
    port,
    adminToken,
    roomManager,
    roleManager,
    gameEngine
  };
}

// Đăng ký listener toàn cục chỉ để ghi log lỗi không lường trước, không thay thế xử lý gốc
if (!global.__maSoiProcessErrorHandlersRegistered) {
  global.__maSoiProcessErrorHandlersRegistered = true;
  process.on('uncaughtException', (err) => {
    console.error('[process] uncaughtException:', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[process] unhandledRejection:', reason);
  });
}

// Chỉ tự động lắng nghe cổng khi chạy trực tiếp `node server.js`
if (require.main === module) {
  const { httpServer, port } = createAppServer();
  httpServer.listen(port, '0.0.0.0', () => {
    const ips = getLocalIPv4Addresses();
    console.log('====================================================');
    console.log('  🐺 SERVER MA SÓI ĐÃ KHỞI ĐỘNG!');
    console.log(`  🔐 Trang Admin (chỉ trên máy này): http://localhost:${port}/admin`);
    if (ips.length > 0) {
      console.log('  📱 Link cho bạn bè cùng Wi-Fi / Hotspot:');
      ips.forEach((item) => {
        const tag = item.isVirtual ? ' [ảo]' : '';
        console.log(`     - http://${item.address}:${port} (${item.name}${tag})`);
      });
    } else {
      console.log(`  📱 Link nội bộ: http://127.0.0.1:${port}`);
    }
    console.log('====================================================');
  });
}

module.exports = {
  createAppServer
};
