# TODO

## Giảm chi phí khi công cụ trả về nhiều dữ liệu

Đo ngày 27/12/2026: một câu hỏi Linear tốn khoảng 0,21 USD và đưa hội thoại từ 4.000 lên gần 70.000 token. Sau 5 phút nghỉ, bộ nhớ đệm hết hạn nên mỗi tin tiếp theo tốn khoảng 0,17 USD. Tạm thời gõ `/new` khi chuyển sang việc khác.

- [ ] Giảm trần mỗi kết quả công cụ từ 60.000 xuống 20.000 ký tự (`MAX_RESULT` trong `apps/server/src/accounts/mcp.ts`), nhắc model lọc hẹp hơn khi bị cắt.
- [ ] `find_tools` nạp công cụ theo tổng độ dài mô tả thay vì luôn tới 8 cái (`searchTools` trong `apps/server/src/tools.ts`). Mỗi lần nạp tốn khoảng 17.000 token với Linear, 21.000 với Google (lịch và thư), 23.000 với Notion, tức 0,05–0,06 USD cho mỗi hội thoại mới. Đây là phần tốn nhất ở các câu hỏi thường ngày.
- [ ] Khi chủ nhắn lại sau hơn 5 phút mà hội thoại đã dài, tóm tắt trước rồi mới trả lời (`apps/server/src/engine/engine.ts`, `apps/server/src/engine/compact.ts`).

Đánh đổi: có thể phải gọi thêm một hai lần khi cần dữ liệu dài, và bản tóm tắt có thể sót chi tiết cũ.

## Cho người khác dùng

- [ ] Đo lại việc phân loại Slack và soạn tin với lời dặn bản tiếng Anh. Con số trong README đo bằng bản tiếng Việt cũ.
- [ ] Bot review: mới đọc được câu trả lời của Claude và Codex (`apps/server/src/plugins/github/pulls.ts`).
- [ ] Máy chủ MCP chạy bằng lệnh (không có địa chỉ) mới dùng được qua plugin tự viết, chưa thêm được trên web.
- [ ] Cổng AG-UI: ảnh, file, và công cụ chạy phía giao diện.
- [ ] CI trên GitHub chạy test, kiểm tra kiểu và định dạng.
