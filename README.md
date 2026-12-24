# telegram_apartment
Chuyển tiếp tin nhắn, ảnh, video và album giữa các nhóm, kênh và topic Telegram theo routes.json.

## Cài đặt trên máy mới

1. Chạy npm ci với Node.js 20.17 trở lên.
2. Tạo .env từ .env.example và điền TG_API_ID, TG_API_HASH.
3. Chạy npm run chats để đăng nhập và liệt kê nhóm. Chạy npm run topics để lấy ID topic.
4. Tạo routes.json từ routes.example.json, thay các ID mẫu bằng ID thật.
5. Chạy npm start để chuyển tiếp tin mới. Nhấn Ctrl+C để dừng. Chạy npm test để kiểm thử ngoại tuyến.

## Cấu hình

Mỗi luồng có sources, targets và enabled. chatId là chuỗi số âm. topicId là số nguyên dương. Bỏ topicId ở nguồn để lấy toàn nhóm, ở đích để gửi bình thường. Topic 1 là General. Khởi động lại khi sửa cấu hình.

TG_MODE=copy và MEDIA_MODE=download tải media một lần vào temp/, gửi tới các đích và dọn tệp tạm. TG_MODE=forward dùng chuyển tiếp trực tiếp. Chỉ chia sẻ nội dung được phép.

Giữ kín .env, .session và routes.json. Hai bản sao của cùng một .session dùng chung phiên Telegram. Nếu chạy đồng thời trên nhiều máy, hãy đăng nhập riêng cho mỗi máy. Không chạy hai bản relay với cùng cấu hình để tránh gửi trùng.

## Định dạng tin căn hộ

APT_AI_ENABLED=true áp dụng cho tất cả luồng. Điền OPENAI_API_KEY, APT_PHONE và APT_TELEGRAM trong .env. APT_AI_MODEL mặc định gpt-5.4-mini. Đặt APT_AI_ENABLED=false để trở lại chuyển tiếp nguyên bản, bao gồm cả liên hệ gốc.

Khi bật, chương trình ưu tiên viết lại nội dung và tải lại media dù TG_MODE hay MEDIA_MODE được đặt khác. Chỉ gửi văn bản đã lọc sơ bộ tới OpenAI, một lần cho mỗi bài hoặc album khớp luồng. Chi phí tính theo API. Bản đồ được gắn lại bằng link nếu nhận diện được. Ảnh và video giữ nguyên, kể cả chữ có sẵn trong ảnh. Bài không có chữ, không xác định được căn hộ, thiếu dữ liệu cần kiểm tra hoặc lỗi AI sẽ bị bỏ qua, không tự gửi lại. Kiểm tra log và đối chiếu các tin đầu tiên.
