# NHẬT KÝ THIẾT KẾ GIAO DIỆN MEMBER — NEXUS MONITOR

> Tài liệu ghi nhận đầy đủ mô tả, yêu cầu, chỉnh sửa và quyết định của người dùng đối với giao diện Member.
> Khi tiếp tục công việc giao diện Member, phải đọc tài liệu này trước để tránh làm sai hoặc bỏ sót yêu cầu.

## 1. Phạm vi

- Đối tượng: giao diện thành viên (Member).
- File giao diện đang được Dashboard phục vụ: `public/member.html`.
- Nền tảng ưu tiên: điện thoại; giao diện máy tính là bố cục thích ứng.
- Chỉ sửa giao diện Member khi người dùng mô tả hoặc yêu cầu. Không tự ý thay đổi chức năng nghiệp vụ/API nếu không được yêu cầu.

## 2. Nguyên tắc đã thống nhất

- Giao diện phải ưu tiên trải nghiệm trên điện thoại.
- Bố cục cần gọn, rõ ràng, dễ đọc; tránh chia nhiều cột không cần thiết và tránh làm nội dung xuống quá nhiều hàng.
- Không tự ý đổi tên mục, xóa thông tin hoặc thay đổi cách hoạt động nếu chưa có yêu cầu.
- Khi người dùng mô tả chi tiết, ghi lại đầy đủ vào tài liệu này trước khi sửa mã.
- Sau khi sửa, cập nhật trực tiếp nhánh `main`; không tự tạo nhánh phụ hoặc Pull Request.
- File HTML được chỉnh sửa trong GitHub. Người dùng tự lấy mã để cập nhật lên Cloudflare Dashboard.

## 3. Cấu trúc và điều hướng Member

### 3.1 Thanh menu
**Mô tả của người dùng:**
- [Chờ mô tả]

**Quy tắc hiển thị và thao tác:**
- [Chờ mô tả]

### 3.2 Trang Tổng quan
**Bố cục:**
- [Chờ mô tả]

**Thông tin cần hiển thị:**
- [Chờ mô tả]

**Thứ tự, cách trình bày và định dạng số liệu:**
- [Chờ mô tả]

### 3.3 Trang Ví của tôi
**Bố cục từng ví:**
- [Chờ mô tả]

**Thông tin từng ví:**
- [Chờ mô tả]

**Biểu tượng, nhãn và trạng thái:**
- [Chờ mô tả]

**Thao tác với ví:**
- [Chờ mô tả]

### 3.4 Các trang/mục khác
- [Chờ mô tả]

## 4. Quy chuẩn giao diện

### 4.1 Điện thoại
- Kích thước màn hình cần ưu tiên: [Chờ mô tả]
- Khoảng cách, lề và chiều rộng: [Chờ mô tả]
- Cỡ chữ và độ đậm: [Chờ mô tả]
- Cách xử lý số liệu dài/địa chỉ ví dài: [Chờ mô tả]

### 4.2 Máy tính
- Bố cục: [Chờ mô tả]
- Khác biệt so với điện thoại: [Chờ mô tả]

### 4.3 Màu sắc và biểu tượng
- Màu nền: [Chờ mô tả]
- Màu chữ: [Chờ mô tả]
- Màu trạng thái: [Chờ mô tả]
- Kiểu biểu tượng: [Chờ mô tả]

## 5. Quy tắc dữ liệu và cách hiển thị

- Đơn vị/nhãn số dư: [Chờ mô tả]
- Quy tắc làm tròn số: [Chờ mô tả]
- Quy tắc hiển thị số 0 hoặc dữ liệu chưa có: [Chờ mô tả]
- Trạng thái đang tải/lỗi/không có ví: [Chờ mô tả]
- Thời gian đồng bộ: [Chờ mô tả]

## 6. Các yêu cầu cần tránh

- [Ghi rõ những bố cục, cách trình bày hoặc hành vi người dùng không muốn.]

## 7. Nhật ký mô tả và thay đổi

| Lần | Ngày | Mô tả/yêu cầu của người dùng | Phần bị ảnh hưởng | Trạng thái |
|---|---|---|---|---|
| 01 | 2026-12-23 | Tạo tài liệu nền để tiếp nhận mô tả chi tiết giao diện Member. | Toàn bộ giao diện Member | Đang chờ mô tả |

## 8. Danh sách việc cần thực hiện

- [ ] Tiếp nhận mô tả chi tiết từ người dùng.
- [ ] Cập nhật mô tả vào đúng mục trong tài liệu.
- [ ] Xác nhận các điểm còn mâu thuẫn (nếu có) trước khi sửa mã.
- [ ] Sửa giao diện theo mô tả đã ghi nhận.
- [ ] Kiểm tra lại trên kích thước điện thoại và máy tính.
- [ ] Cập nhật trạng thái và commit GitHub.

## 9. Lịch sử quyết định

| Ngày | Quyết định | Ghi chú |
|---|---|---|
| 2026-12-23 | Dùng tài liệu này làm nhật ký chính cho thiết kế giao diện Member. | Các yêu cầu mới phải được ghi nhận tại đây để tránh thất lạc. |
