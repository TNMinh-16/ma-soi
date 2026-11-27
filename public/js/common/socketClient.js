/**
 * Kết nối Socket.IO cho Người chơi (namespace '/').
 */
(function attachPlayerSocket(global) {
  function createPlayerSocket() {
    return global.io('/', {
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 800,
      reconnectionDelayMax: 4000
    });
  }

  global.SocketClient = {
    createPlayerSocket
  };
})(window);
