# 🐺 Web Chơi Ma Sói Nội Bộ (Node.js + Express + Socket.IO)

Ứng dụng chơi **Ma Sói** chạy hoàn toàn trên máy tính cá nhân của bạn — **không cần thuê server, không phụ thuộc cloud hay database ngoài**, dữ liệu lá bài, cấu hình và lịch sử ván lưu trực tiếp trong thư mục `data/`.

---

## ✨ Tính năng chính

1. **Hai chế độ chơi linh hoạt**:
   - **Chế độ 1 — Chia bài**: Web chia vai bí mật ngẫu nhiên; mọi người giữ ngón tay trên màn hình để xem bài và thả tay ra để úp lại. Quản trò người thật điều khiển ván trực tiếp (có nút ẩn/hiện **Bảng vai dành cho Quản trò** trên trang Admin).
   - **Chế độ 2 — Online hoàn toàn**: Web tự điều phối toàn bộ Đêm / Ngày / Thảo luận / Bỏ phiếu (hỗ trợ bỏ phiếu ngay khi thảo luận, `"Không vote"`, hòa phiếu), chat chữ ban ngày và chế độ Khán giả cho người đã chết.
2. **Hỗ trợ Nickname ẩn danh**: Kiểm tra trùng tên thông minh (bỏ dấu tiếng Việt, bỏ khoảng trắng, không phân biệt hoa/thường); cuối ván lộ diện đầy đủ `Nickname (Tên thật)`.
3. **Chỉnh sửa lá bài & Bộ vai gợi ý (4–20 người)**: Thêm, sửa, nhân bản, xóa lá bài và tham số vai (Tiên tri soi phe hoặc soi đúng vai, Phù thủy số bình thuốc, Bảo vệ, Thợ săn bắn kéo theo, Bán sói hóa sói, Thần tình yêu Cupid, Hầu gái thừa kế vai, Cô bé nhận manh mối, Phe thứ ba...).
4. **Hiệu ứng, Âm thanh & Giọng đọc tiếng Việt**:
   - Nền trời chuyển cảnh sáng/tối theo Ngày/Đêm.
   - Âm thanh offline tổng hợp bằng Web Audio API (sói hú, gà gáy, chuông làng, chiến thắng/thua) với nút bật/tắt tiếng riêng trên từng máy.
   - Giọng đọc quản trò `vi-VN` (Web Speech API) với tùy chọn Tắt / Phát từ máy Admin / Phát trên từng điện thoại; **tự động hiện phụ đề chữ lên màn hình** nếu thiết bị không có giọng tiếng Việt.
5. **Lịch sử & Thống kê**: Tự động lưu các ván hoàn chỉnh vào `data/history.json` và tổng hợp tỷ lệ thắng theo **Tên thật**, **Phe**, và **Lá bài** ngay trên trang Admin.
6. **Bảo mật trang Admin**: `/admin` chỉ truy cập được từ chính máy chạy server (`localhost` / `127.0.0.1`), tự động chặn mọi request đi qua proxy hoặc đường hầm.

---

## 🚀 1. Cài đặt & Khởi chạy

Yêu cầu máy tính đã cài **Node.js** (phiên bản 18 trở lên).

Mở Terminal (hoặc PowerShell / Command Prompt) tại thư mục dự án và chạy:

```bash
npm install
npm start
```

Sau khi chạy thành công, mở trình duyệt ngay trên máy tính chủ phòng tại địa chỉ:

- **Trang Quản trị (Admin)**: `http://localhost:3000/admin`

Để chạy bộ kiểm thử tự động:

```bash
npm test
```

> Lưu ý: Có thể đổi cổng mặc định bằng biến môi trường `PORT` (ví dụ trên PowerShell: `$env:PORT=4000; npm start`) hoặc sửa trong `data/config.json`.

---

## 🌐 2. Cách tìm IP máy tính để chơi cùng phòng (Wi-Fi / LAN)

Khi bạn và bạn bè dùng chung một mạng Wi-Fi (hoặc Hotspot phát từ máy tính):

### Cách nhanh nhất
Ngay trên trang Admin (`http://localhost:3000/admin`), mục **"Chọn IP Wi-Fi / Hotspot tạo QR"** tự động liệt kê các địa chỉ IP LAN của máy bạn và sinh sẵn mã QR + đường link `http://IP-máy:3000/?room=XXXXX`.

### Cách tự kiểm tra bằng lệnh
- **Trên Windows (CMD / PowerShell)**:
  Gõ `ipconfig` và tìm dòng **IPv4 Address** dưới mục **Wireless LAN adapter Wi-Fi** hoặc **Local Area Connection*** (khi phát Hotspot), ví dụ: `192.168.1.15` hoặc `192.168.137.1`.
  > Bỏ qua các IP của máy ảo / VPN (VMware, VirtualBox, WSL, Tailscale...). Trang Admin cũng đánh dấu sẵn `[mạng ảo]` để bạn dễ tránh.
- **Trên macOS / Linux**:
  Chạy `ifconfig` hoặc `ip addr` để xem địa chỉ `inet` dạng `192.168.x.x`.

Bạn bè chỉ cần quét mã QR trên màn hình Admin hoặc mở trình duyệt điện thoại vào `http://IP-máy:3000` rồi nhập mã phòng.

---

## 📶 3. Cách bật Hotspot trên Windows (chơi không cần Wi-Fi / Internet)

Rất hữu ích khi đi cà phê, dã ngoại hoặc nơi Wi-Fi chập chờn — toàn bộ web chạy **100% nội bộ không tốn dung lượng 4G**:

1. Nhấn tổ hợp phím **Windows + I** để mở **Settings** -> chọn **Network & internet** -> **Mobile hotspot**.
2. Bật công tắc **Mobile hotspot** thành **On**.
3. Nhấn vào mục **Properties** (hoặc **Edit**) để xem/đổi Tên Wi-Fi và Mật khẩu, sau đó cho bạn bè kết nối vào Wi-Fi vừa phát.
4. Trên trang Admin, ở ô **"Chọn IP Wi-Fi / Hotspot tạo QR"**, chọn IP có dạng `192.168.137.1` (IP mặc định của Windows Mobile Hotspot).
5. Cho bạn bè quét mã QR hoặc truy cập `http://192.168.137.1:3000`.

### Nếu bạn bè không vào được (Lỗi Firewall trên Windows)
Khi chạy `npm start` lần đầu, Windows Defender Firewall thường hiện hộp thoại hỏi quyền mạng -> nhớ tích chọn cả **Private networks** và **Public networks** rồi nhấn **Allow access**.
Nếu lỡ bấm từ chối hoặc điện thoại báo không kết nối được:
1. Mở **Windows Security** -> **Firewall & network protection** -> **Allow an app through firewall**.
2. Tìm **Node.js JavaScript Runtime** và tích cả cột **Private** lẫn **Public** (hoặc mở cổng `3000` Inbound TCP trong **Windows Defender Firewall with Advanced Security**).

---

## 🌍 4. Hướng dẫn tạo đường hầm (Tunnel) chơi từ xa qua Internet

Nếu có bạn bè không ở cùng phòng, bạn có thể đưa server trên máy mình ra Internet miễn phí bằng **Cloudflare Tunnel (`cloudflared`)** mà không cần mở port modem/router.

> Quan trọng: Dù mở đường hầm ra Internet, bạn bè chỉ vào được **trang người chơi (`/`)**, tuyệt đối không truy cập được **trang Admin (`/admin`)** vì server chặn mọi request đi qua header `X-Forwarded-For` / `Cf-Connecting-Ip` hoặc `Host` khác `localhost`.

### Các bước thực hiện với Cloudflare Tunnel

1. **Cài đặt `cloudflared` (chỉ làm 1 lần)**:
   - Trên Windows PowerShell (cài qua winget):
     ```powershell
     winget install --id Cloudflare.cloudflared
     ```
   - Hoặc tải file cài đặt trực tiếp từ trang chủ Cloudflare (`developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/`).

2. **Chạy server Ma Sói như bình thường** ở cửa sổ Terminal thứ nhất:
   ```bash
   npm start
   ```

3. **Mở đường hầm** ở cửa sổ Terminal thứ hai (giữ nguyên cửa sổ thứ nhất đang chạy):
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```

4. **Lấy link công khai**:
   Trong màn hình terminal của `cloudflared`, tìm dòng đường link có đuôi `.trycloudflare.com`, ví dụ:
   `https://random-words-here.trycloudflare.com`

5. **Cập nhật mã QR trên trang Admin**:
   - Mở trang Admin trên máy bạn (`http://localhost:3000/admin`).
   - Dán đường link `https://....trycloudflare.com` vào ô **"Hoặc nhập link đường hầm (nếu chơi từ xa)"** rồi bấm **"Đổi QR"**.
   - Gửi link mời (nút **Sao chép**) hoặc ảnh QR mới cho bạn bè ở xa.

> Gợi ý: Mỗi lần tắt và mở lại `cloudflared tunnel --url ...`, link `.trycloudflare.com` sẽ thay đổi. Khi kết thúc buổi chơi, chỉ cần nhấn `Ctrl + C` ở cả hai cửa sổ terminal để đóng hoàn toàn.

---

## 🗂️ Cấu trúc dữ liệu & thư mục chính

- `server.js`: Điểm khởi chạy Express + Socket.IO và bảo vệ route Admin nội bộ.
- `src/state/`: Quản lý phòng (`roomManager.js`), bộ vai gợi ý (`rolePresets.js`), CRUD lá bài (`roleManager.js`), tổng hợp thống kê (`statsManager.js`).
- `src/engine/`: Chia bài trực tiếp (`dealMode.js`), điều phối Đêm/Ngày/Vote (`gameEngine.js`), xử lý thứ tự đêm (`nightResolver.js`), các vai đặc biệt & phe thứ ba (`specialRoles.js`).
- `src/sockets/`: Các trình xử lý sự kiện Socket.IO tách biệt cho Admin (`/admin`) và Người chơi (`/`).
- `public/`: Giao diện mobile-first cho Người chơi (HTML/CSS/JS thuần, tổng hợp âm thanh Web Audio & TTS trong `public/js/common/audio.js`).
- `admin-ui/`: Giao diện bảng điều khiển Admin (`roleEditor.js`, `statsView.js`, `adminApp.js`).
- `data/`: Lưu cấu hình (`config.json`), danh sách lá bài (`roles.json`), lịch sử & thống kê ván (`history.json`).
