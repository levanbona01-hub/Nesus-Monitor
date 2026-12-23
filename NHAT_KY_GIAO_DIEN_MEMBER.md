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
- Giữ 3 mục menu hiện tại; tăng cỡ chữ lên một chút để dễ đọc trên điện thoại.
- Không thay đổi cấu trúc điều hướng nếu không cần thiết.

### 3.2 Trang Tổng quan
- Bốn chỉ tiêu xếp thành 4 hàng, 1 cột theo thứ tự: Tổng số ví, Tổng PI, PI khả dụng, PI đang khóa.
- Nhãn nhỏ phía trên, giá trị lớn phía dưới; các khối có kích thước và căn chỉnh thống nhất.
- Hiển thị gói dịch vụ hiện tại trên Tổng quan; tên gói màu xanh.
- Bỏ các mô tả dài dòng/không cần thiết về cách đồng bộ và việc ví thuộc gói dịch vụ.

### 3.3 Trang VÍ CỦA TÔI
- Tên mục hiển thị viết hoa chính xác: **VÍ CỦA TÔI**.
- Mỗi ví có hàng nhận diện gồm tên ví và địa chỉ ví thu gọn cùng hàng, sát nhau; ví dụ `GFDR...KJIH`.
- Nhấn vào địa chỉ thu gọn phải sao chép toàn bộ địa chỉ ví.
- Tên ví màu xanh khi đồng bộ thành công, màu đỏ khi đồng bộ không thành công.
- Phần dữ liệu mỗi ví có 4 mục: PI KHẢ DỤNG, PI ĐANG KHÓA, TỔNG PI, ĐỒNG BỘ GẦN NHẤT; bên dưới có mục **XEM CHI TIẾT**.
- Nhãn mỗi mục nhỏ ở phía trên, giá trị lớn ở phía dưới. Các giá trị phải được căn thẳng hàng, không lệch do độ dài nhãn.
- Tối ưu bố cục cho màn hình điện thoại.

### 3.4 Chi tiết ví và Token
- Trang chi tiết ví dùng cùng quy tắc: nhãn nhỏ phía trên, giá trị lớn phía dưới; các giá trị căn thẳng hàng.
- Mục Token cũng dùng cách trình bày nhãn nhỏ phía trên và giá trị lớn phía dưới.
- Tên tài sản/ký hiệu phải theo dữ liệu và cách gọi chính xác của blockchain Pi; không tự chế ký hiệu.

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

- Giữ độ chính xác số dư, không tự làm tròn mất chữ số thập phân có sẵn.
- Ký hiệu/tên tài sản lấy theo dữ liệu blockchain Pi, không tự thay bằng ký hiệu tùy ý.
- Trạng thái đồng bộ thể hiện qua màu tên ví: xanh thành công, đỏ thất bại.

## 6. Lịch sử giao dịch và yêu cầu cần tránh
- Lịch sử giao dịch mỗi giao dịch chỉ chiếm một hàng, gồm đúng 3 giá trị: thời gian, số lượng, mã tài sản.
- Không hiển thị tiêu đề cột/nhãn mục trong danh sách giao dịch.
- Áp dụng cho cả PI và Token.
- Giao dịch chuyển đi hiển thị số âm có dấu trừ; giao dịch nhận hiển thị số không có dấu trừ.
- Màu xanh là nhận vào; màu đỏ là chuyển đi. Không thêm chữ “Nhận/Chuyển” vì dấu âm đã thể hiện chiều giao dịch.
- Rút gọn cách hiển thị lịch sử theo phong cách Blockchain Pi.
- Loại bỏ nội dung giải thích thừa, đặc biệt các đoạn mô tả kỹ thuật đồng bộ và thông tin ví thuộc gói dịch vụ.

## 7. Nhật ký mô tả và thay đổi

| Lần | Ngày | Mô tả/yêu cầu của người dùng | Phần bị ảnh hưởng | Trạng thái |
|---|---|---|---|---|
| 01 | 2026-12-23 | Tạo tài liệu nền để tiếp nhận mô tả chi tiết giao diện Member. | Toàn bộ giao diện Member | Hoàn tất |
| 02 | 2026-12-23 | Ghi nhận toàn bộ yêu cầu về menu, Tổng quan, VÍ CỦA TÔI, chi tiết ví, Token và lịch sử giao dịch. | Toàn bộ giao diện Member | Đã thống nhất, chuyển sang triển khai |

## 8. Danh sách việc cần thực hiện

- [x] Tiếp nhận mô tả chi tiết và cập nhật vào tài liệu.
- [x] Thống nhất yêu cầu trước khi sửa mã.
- [x] Hoàn tất chỉnh sửa giao diện trong `public/member.html`.
- [x] Kiểm tra các vùng HTML/CSS/JS đã chỉnh sửa và giữ nguyên các chức năng hiện có.
- [x] Cập nhật trạng thái và commit GitHub.

## 9. Lịch sử quyết định

| Ngày | Quyết định | Ghi chú |
|---|---|---|
| 2026-12-23 | Dùng tài liệu này làm nhật ký chính cho thiết kế giao diện Member. | Các yêu cầu mới phải được ghi nhận tại đây để tránh thất lạc. |


## 10. Nguyên tắc triển khai lần chỉnh sửa này
- Chỉ sửa giao diện Member trong `public/member.html`; không thay đổi API/nghiệp vụ nếu không cần thiết.
- Giữ ba mục menu hiện có và các chức năng đăng nhập, đồng bộ, thêm ví, xem chi tiết.
- Người dùng tự lấy file HTML từ GitHub để cập nhật Cloudflare Dashboard; không yêu cầu trợ lý upload Cloudflare.


## 11. Sửa lỗi sau khi đối chiếu bản HTML người dùng đã upload (2026-12-23)
- Phát hiện lỗi triển khai: danh sách ví được render thành `article.wallet-card` bên trong `#walletRows` (div), nhưng CSS trước đó lại nhắm vào `#walletRows tbody tr`; do đó các quy tắc hiển thị danh sách ví không tác động đến phần tử thực tế.
- Bổ sung CSS đúng cho `wallet-list`, `wallet-card`, `wallet-head`, `wallet-identity`, `wallet-lines`, `wallet-line` và nút `XEM CHI TIẾT`; bố cục 4 hàng dọc trên điện thoại cho 4 mục số liệu, nhãn nhỏ phía trên và giá trị lớn phía dưới.
- Sửa lịch sử giao dịch: xác định màu và dấu chỉ dựa trên dấu âm/dương của `asset_amount`, không suy đoán chiều giao dịch từ chuỗi `change_type/effect_type`. Số âm màu đỏ, số không âm màu xanh; giữ nguyên dấu của dữ liệu.
- Đã đối chiếu API: trạng thái đồng bộ thực tế là `success/failed`; tài sản native của Pi được API gán mã `PI`. Giao diện tiếp tục lấy mã tài sản trực tiếp từ `asset_code` của API.
- Cập nhật trực tiếp trên nhánh `main`; không thay đổi API, không deploy Cloudflare.
- Commit sửa lỗi CSS ví: `7676d8a06758265105bbcb03fb72486a4a5e4add`.
- Commit điều chỉnh đúng 4 hàng dữ liệu dọc theo yêu cầu: `51ec4eb14bf0b68127a0ce392ee19b214fc816e9`.
