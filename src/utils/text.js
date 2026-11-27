/**
 * Các hàm xử lý chuỗi tiếng Việt dùng cho tên thật & nickname.
 */

// Làm sạch tên để hiển thị: cắt khoảng trắng đầu/cuối và gộp nhiều dấu cách liên tiếp thành 1
function cleanDisplayName(input) {
  if (typeof input !== 'string') return '';
  return input.trim().replace(/\s+/g, ' ');
}

// Chuẩn hóa tên để so sánh trùng lặp:
// - Không phân biệt hoa thường
// - Bỏ dấu tiếng Việt (kể cả đ/Đ -> d)
// - Xóa toàn bộ khoảng trắng ("Minh Anh" và "MinhAnh" coi là trùng)
function normalizeNameForCompare(input) {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, '');
}

module.exports = {
  cleanDisplayName,
  normalizeNameForCompare
};
