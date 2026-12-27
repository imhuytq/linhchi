# Trợ lý cá nhân

Một trợ lý riêng cho một người, viết bằng TypeScript trên thư viện vòng lặp agent của [Pi](https://github.com/earendil-works/pi). Trò chuyện qua web, Telegram hoặc terminal; đọc thư, lịch, file, Slack, GitHub, Linear, Notion; nhắc việc, làm việc theo lịch, chạy script. Mọi thứ gửi ra ngoài đều chờ chủ duyệt.

Mỗi người tự cài một bản: khoá Anthropic, bot, tài khoản và database của riêng mình. Tên trợ lý, cách xưng hô, ngôn ngữ (Việt hoặc Anh), múi giờ, giờ làm việc và tài khoản nằm trong hồ sơ, không nằm trong code. English: [README.md](README.md).

## Cài cho mình

Cần Node 24 và Docker. Tải repo về, rồi trong thư mục đó:

1. `npm ci`
2. `npm run db` tạo Postgres riêng, chỉ mở ở `127.0.0.1:55433`, không đặt mật khẩu nên chương trình khác trên máy cũng đọc được.
3. `npm run setup` hỏi tên, cách xưng hô, múi giờ, giờ làm, tài khoản Google, rồi khoá Anthropic và bot Telegram. Tạo bot bằng @BotFather và bật chế độ topic (Threaded Mode). Khoá nằm ở `secrets/` (git bỏ qua), không hiện ra khi gõ. Lệnh cũng tạo `secrets/api-token` để đăng nhập web và thêm bốn lịch mẫu, đều tắt.
4. `npm run web` dựng giao diện web, làm lại mỗi khi `apps/web/` đổi.
5. `npm start`, mở http://127.0.0.1:8787 rồi dán khoá (trên Mac: `pbcopy < secrets/api-token`).
6. Nối dịch vụ theo bảng dưới, cái nào không dùng thì bỏ qua, rồi khởi động lại. `npm run check` nối thử mọi dịch vụ và báo công cụ nào thiếu hoặc đổi tên, không đọc dữ liệu.

| Dịch vụ | Cần chuẩn bị | Nối |
|---|---|---|
| Notion | Không cần gì | `npm run connect -- notion` |
| Linear | Khoá API cá nhân, lưu vào `secrets/linear-api-key` | Tự nối |
| Google | Một project Google Cloud đã bật API và MCP API của Gmail, Calendar, Drive, Docs, Sheets. Tạo OAuth client loại Desktop, tải file JSON về `secrets/google-oauth.json` | `npm run connect -- google-TÊN` với từng tài khoản trong hồ sơ. Chỉ xin quyền đọc |
| GitHub | Một GitHub App của mình, callback `http://localhost:27890/callback`, bật "User-to-server token expiration", quyền Issues, Pull requests và Contents (ghi), Actions và Commit statuses (đọc), cài vào các repo cần dùng. Lưu `{"client_id": "…", "client_secret": "…"}` vào `secrets/github-app.json` | `npm run connect -- github` |
| Slack | Một Slack app của mình với các quyền user: `search:read.public`, `search:read.private`, `search:read.im`, `search:read.mpim`, `search:read.users`, `channels:history`, `groups:history`, `im:history`, `mpim:history`, `channels:read`, `groups:read`, `im:read`, `mpim:read`, `users:read`, `chat:write`. Lưu User OAuth Token vào file có tên ghi trong hồ sơ, mặc định `secrets/slack-user-token` | Tự nối. Theo dõi Slack bật ở mục Cài đặt |
| Sổ thu chi | Máy chủ [ezBookkeeping](https://ezbookkeeping.mayswind.net) của mình, khoá MCP ở `secrets/ezbookkeeping-mcp-token` | Khai báo địa chỉ ở Cài đặt |
| Google Cloud | Chạy app trên một máy ảo ở đó, đặt `LINHCHI_VM=1` | Khai báo ở Cài đặt |

### Đổi lại sau này

- Trên web, mục **Cài đặt**: ngôn ngữ, tên, xưng hô, múi giờ, giờ làm có hiệu lực ngay. Đổi tài khoản thì khởi động lại app. Ô "Điều trợ lý luôn cần biết" là nơi ghi những gì riêng của mình, như tài khoản nào dùng cho việc công ty.
- Hoặc chạy lại `npm run setup`, Enter để giữ giá trị cũ. Khoá đã có thì không bị thay.
- Hoặc `npm run setup -- ho-so.json` với những mục cần đổi. Tên các mục ở `Profile` trong `apps/server/src/profile.ts`.
- Đổi ngôn ngữ thì giao diện, thẻ và lời trợ lý đổi theo. Topic, ghi chú và lịch đã có giữ nguyên chữ cũ.

### Dùng hằng ngày

- Trong Telegram: `/new` (hoặc `/moi`) bắt đầu lại, `/stop` (`/dung`) dừng việc đang chạy, `/notices` (`/thongbao`) chọn topic này làm nơi nhận thông báo, `/close` (`/dong`) đóng topic công việc.
- Lịch hẹn: nhắn trợ lý ("mỗi thứ Sáu 16 giờ nhắc viết báo cáo"), dùng mục Lịch trên web, hoặc `npm run schedule`: `-- resume L1` bật, `pause`, `run` chạy thử, `remove` xoá. App đang chạy nhận thay đổi trong khoảng 15 giây.
- `npm run watch` bật tắt việc theo dõi Slack, thư và lịch họp. `npm run slack` thử phân loại tin mà không gửi gì. `npm run chat` trò chuyện trong terminal.

### Khi sửa code

`npm run format` định dạng code bằng Biome. `npm run typecheck` và `npm run lint` kiểm tra kiểu, định dạng và quy tắc. `npm test` chạy toàn bộ test với model, Telegram và MCP giả; test tạo database tạm trong Postgres ở bước 2 rồi xoá.

Chữ cho người đọc nằm ở `apps/server/src/i18n/` và `apps/web/src/i18n/`, mỗi ngôn ngữ một file; thiếu một câu thì kiểm tra kiểu báo lỗi. Thêm ngôn ngữ: thêm file ở hai nơi đó, thêm mã vào `LANGUAGES` trong `apps/server/src/profile.ts` và các chỗ mà kiểm tra kiểu chỉ ra. Lời dặn cho model viết một bản tiếng Anh, nằm cạnh code dùng nó, và yêu cầu model trả lời bằng ngôn ngữ của chủ.

## Cách hoạt động

| Thư mục | Là gì |
|---|---|
| `apps/server` | Trợ lý: hội thoại, dịch vụ, lịch, trí nhớ, Telegram, HTTP |
| `apps/web` | Giao diện web |
| `packages/api` | Kiểu dữ liệu và hàm gọi API, dùng chung cho mọi giao diện |

Trong `apps/server/src/`, mỗi thư mục một mảng. File ở gốc là phần mọi mảng dùng chung.

| File | Việc |
|---|---|
| `main.ts`, `app.ts` | Khởi động, nối các mảng với nhau |
| `profile.ts`, `time.ts` | Hồ sơ của chủ và cách kiểm tra từng mục; đồng hồ theo múi giờ của chủ, kể cả giờ mùa hè |
| `persona.ts` | Lời dặn chính cho model, ghép từ hồ sơ và các dịch vụ đang nối |
| `config.ts`, `log.ts` | Cấu hình và đường dẫn secret; log không chứa nội dung |
| `open.ts`, `db.ts`, `store.ts` | Mở database và nạp hồ sơ; cấu trúc database; trạng thái hội thoại, thẻ duyệt, cài đặt |
| `tools.ts` | Quyền của từng công cụ, tìm công cụ khi cần, bản xem trước cho thẻ duyệt |
| `spending.ts` | Ghi từng lượt gọi model, tính tiền theo ngày |
| `text.ts`, `diff.ts` | Che bí mật, cắt chữ, đọc JSON; so hai văn bản theo dòng |
| `channel.ts` | Những gì một kênh như Telegram phải làm được |
| **`i18n/`** | **Chữ cho người đọc, tiếng Việt và tiếng Bạn** |
| **`engine/`** | **Hội thoại với model** |
| `engine.ts`, `run.ts` | Hàng đợi, dừng, tiếp tục sau khi sập, giới hạn việc nền; một lượt chạy |
| `approvals.ts`, `outbox.ts` | Thẻ duyệt và câu hỏi từ dịch vụ; hiện câu trả lời, thẻ, sự kiện ra kênh |
| `compact.ts`, `transcript.ts` | Nén hội thoại dài; dấu giờ, nhãn nguồn tin |
| `ask.ts` | Hỏi model một câu, không công cụ (phân loại, soạn tin, lịch canh) |
| **`services/`** | **Dịch vụ bên ngoài** |
| `services.ts` | Danh sách dịch vụ và công cụ được phép. Công cụ không có tên ở đây thì model không thấy |
| `mcp.ts`, `oauth.ts` | Kết nối MCP, đăng nhập, làm mới token |
| `guards.ts` | Luật gửi Slack |
| **`slack/`** | **Theo dõi Slack** |
| `slack.ts`, `slack-live.ts` | Đọc và tìm tin; nhận tin tức thì qua Socket Mode, tự kết nối lại |
| `intake.ts`, `reader.ts` | Nhận ra tin mới, chờ người ta nhắn xong; đọc ngữ cảnh quanh tin |
| `triage.ts`, `filing.ts` | Lời dặn và kết quả phân loại, mã PR, mã Linear; xếp thành yêu cầu, ghi chú, topic |
| `desk.ts`, `desk-store.ts` | Điều phối, nút bấm, công cụ cho trợ lý; dữ liệu topic và yêu cầu |
| `cards.ts`, `reminders.ts` | Vẽ và gửi thẻ; tự đóng thẻ, nhắc việc |
| `overview.ts` | Việc, topic và nút bấm cho trang web |
| `replies.ts`, `pulls.ts` | Nhờ bot review, soạn tin trả lời; trạng thái PR trên GitHub |
| `habits.ts`, `worktime.ts` | Thói quen, học từ lần bạn sửa; giờ làm việc và giờ nhắc |
| **`schedules/`** | **Việc theo giờ** |
| `schedules.ts`, `probe.ts` | Lịch hẹn và công cụ quản lý; lịch canh, chỉ hỏi model khi có thay đổi |
| `watchers.ts`, `watch.ts` | Bật tắt nguồn theo dõi liên tục; theo dõi thư, lịch họp |
| **`box/`** | **Script và code** |
| `box.ts`, thư mục `apps/server/box/` | Hộp cách ly: container, cửa ra mạng, image |
| `scripts.ts`, `code.ts` | Chạy và lưu script; lấy code vào hộp, đẩy lên nhánh sau khi bạn duyệt |
| **`memory/`** | **Trí nhớ** |
| `memory.ts`, `search.ts` | Ghi chú về bạn và bộ lọc, cùng luật với `integrations/memory_guard.py`; tìm việc cũ, ghi chú, chat cũ |
| **`channels/`** | **Đường vào** |
| `telegram.ts`, `http.ts` | Bot, chỉ nghe chủ bot trong chat riêng; webhook ngân hàng và API cho web, mobile |
| `manage.ts`, `body.ts` | API lịch, trí nhớ, script, cài đặt, chi phí; đọc nội dung gửi lên có giới hạn |
| `session.ts`, `web.ts` | Phiên đăng nhập của trình duyệt; gửi trang web kèm luật chặn nội dung lạ |
| **`cli/`** | Các lệnh `npm run setup`, `chat`, `check`, `connect`, `schedule`, `slack`, `watch` |

Trong `apps/web`: `src/lib/` gọi API và giữ dữ liệu, `src/components/` thẻ và chat, `src/pages/` từng màn hình, `src/components/ui/` là mã của shadcn, sửa càng ít càng tốt.

- **Duyệt:** công cụ ghi không chạy ngay. Lượt chạy kết thúc, yêu cầu nằm trong Postgres cho tới khi bạn bấm. Nội dung thực hiện là đúng nội dung trên thẻ, mỗi thẻ dùng một lần, hết hạn sau 24 giờ. Nhắn tin mới thì thẻ đang chờ bị huỷ.
- **Nguồn tin quyết định quyền:** tin của bạn dùng được mọi công cụ. Lịch tự động chỉ đọc. Thông báo ngân hàng chỉ dùng sổ thu chi và không xoá được. Quyền gắn với từng tin nên cả ba dùng chung một hội thoại, mỗi nguồn chạy lượt riêng.
- **Việc nền** (lịch và ngân hàng) chạy tối đa 3 lượt cùng lúc, tin của bạn không phải chờ hàng này. Trong cùng một hội thoại thì vẫn lần lượt. Hội thoại nền được nén từ 20.000 token cho đỡ tốn.
- **Ghi không cần duyệt:** chỉ có ghi nhớ và sổ thu chi.
- **Lịch hẹn** (bảng `schedules`): lặp lại theo cron hoặc một lần, giờ của bạn, dày nhất mỗi phút một lần. Lượt trước còn chờ thì bỏ lượt sau. Loại *nhắc* gửi nguyên văn, không gọi model. Loại *em làm* thì model làm theo lời dặn, chỉ được đọc. Giờ chạy tới nằm trong Postgres nên khởi động lại không chạy trùng. Lịch lặp lại trễ quá một giờ thì bỏ lượt đó, lịch một lần thì vẫn chạy muộn rồi tự xoá.
- **Lịch canh** ("khi nào PR này merge thì báo bạn"): mỗi lượt code gọi một công cụ chỉ đọc và so với lần trước. Giống thì im lặng, không gọi model. Khác thì một lượt gọi model không có công cụ xem những dòng thêm, mất và quyết định có nhắn không, khoảng 0,01 USD. Kiểm tra lỗi 3 lần liền thì báo một lần, lịch thưa thì báo ngay. Đạt điều kiện dừng thì lịch tự xoá. Mười lần liền có đổi mà không đáng báo thì app gợi ý giãn lịch. Kết quả lần trước lưu ở cột `seen`.
- **Theo dõi liên tục** (bảng `watchers`): Slack, thư và lịch họp. Không phải lịch hẹn nên không sửa qua chat.
- **Google hỏi xác nhận** khi đọc thư hoặc file của người ngoài: hiện thành thẻ, chờ 4 phút. Hết giờ, nhắn tin mới hay khởi động lại đều tính là không. Form đòi nhập thêm dữ liệu thì bị từ chối.
- **Hội thoại** có mã riêng, topic Telegram chỉ là nơi hiển thị.
- **Sập giữa lúc đang ghi:** không tự làm lại, vì có thể đã ghi xong. Trợ lý báo là không rõ kết quả.
- **Nén:** khi hội thoại vượt 100.000 token, model viết tóm tắt và giữ nguyên văn 6 tin gần nhất. Bản đầy đủ vẫn ở Postgres.
- **Log** chỉ có tên, số lượng và loại lỗi, không có nội dung tin nhắn hay token.

## Theo dõi Slack

- **Nhận tin:** có `secrets/slack-app-token` thì Slack báo ngay khi có tin (Socket Mode, app tự mở kết nối, không cần địa chỉ công khai). Tìm lại mỗi 10 phút và sau mỗi lần nối lại để lấy tin bị lỡ. Không có token hoặc đang mất kết nối thì tìm mỗi phút.
- **Đọc:** chỉ trong các kênh và chat của bạn. Lấy tin riêng, nhóm riêng, thread có nhắc tới bạn hoặc bạn có tham gia. Chờ yên lặng để gom tin: 10 giây nếu nhắc tên bạn trong kênh hoặc có chữ như "gấp", "duyệt", "prod"; 25 giây với chat riêng; 1 phút với nơi khác; tối đa 5 phút. Tin của bot không tự mở yêu cầu. Khi bật thì chỉ đọc từ lúc đó. Máy tắt lâu thì đọc bù tối đa 3 ngày.
- **Gắn topic:** PR, mã Linear hoặc task đã biết trước, rồi tới thread đã biết, sau đó mới tới ý kiến của model. Không chắc thì hiện nút cho bạn chọn và nhớ lựa chọn đó. Việc nhanh vào ba topic cố định: Yêu cầu review, Deploy & vận hành, Cần trả lời.
- **Tin mơ hồ** như "xem giúp em cái này": model thấy 15 tin trước, tên file, tin được dẫn lại hoặc dẫn link tới. Chưa đủ thì được xin xem tin cũ tới 3 ngày hoặc ảnh, tối đa 2 lần; code chỉ lấy trong chính cuộc trò chuyện đó. Thẻ ghi vì sao đoán như vậy, có nút **Không phải cái này**. Không biết là gì thì nói thẳng và soạn sẵn câu hỏi lại. Xem ảnh cần thêm quyền `files:read` cho token Slack, chưa có thì chỉ thấy tên file.
- **Nhờ review:** nút trên thẻ comment đúng câu ghi trên nút (`@claude @codex review`, sau khi họ sửa là `@claude @codex review changed`) bằng tài khoản của bạn. Bạn tự comment trên GitHub thì app cũng nhận ra. Bot xong thì app tóm tắt lỗi và soạn tin trả lời vào thread của tin nhờ. Không có lỗi thì nhắc bạn vào approve. Một bot im lặng quá 10 phút thì dùng kết quả của bot kia, quá 45 phút không bot nào trả lời thì báo bạn.
- **Duyệt deploy:** bạn duyệt ở nơi quen thuộc rồi bấm nút báo đã duyệt, app soạn sẵn tin "approved".
- **Tin soạn sẵn** chỉ gửi khi bạn bấm **Gửi**, đúng nguyên văn trên thẻ, một lần, trong 24 giờ. Không rõ đã gửi được chưa thì không tự gửi lại. Gửi xong, yêu cầu chuyển sang chờ họ và không nhắc nữa cho tới khi họ trả lời.
- **Việc giống lần trước:** trước khi phân loại, code tìm 5 việc đã xong có chữ giống tin mới; model chọn nếu đúng là cùng chuyện, thẻ ghi "Giống R12" kèm kết quả lần đó và link.
- **Topic cũ:** topic đã im quá 45 ngày vẫn được xét lại nếu tin mới nhắc tới ít nhất nửa số từ trong tên.
- **Thói quen** (ai làm mảng nào, cách xưng hô, việc nào bỏ qua) nằm trong bảng `habits`. Bạn nhắn trợ lý để thêm, sửa, bỏ. Mỗi ngày làm việc một lần, nếu bạn đã sửa từ 3 lần trở lên, app tìm điều lặp lại và hỏi; bạn bấm **Đúng** thì mới áp dụng.
- **Thẻ:** mỗi yêu cầu một thẻ có mã R, tin mới về cùng yêu cầu thì sửa thẻ cũ. Nút: Xong, Nhắc sau (2 giờ), Bỏ qua, Đổi topic. Trả lời thẻ hoặc nhắn trong topic để trợ lý soạn tin Slack, gửi vẫn phải duyệt. Gửi tới nơi chưa từng xuất hiện trong topic thì thẻ duyệt có cảnh báo.
- **Tự đóng** khi bạn đã trả lời trên Slack, thả biểu tượng như ✅ 👍 (👀 không tính), đã review PR, hoặc PR đã merge hay đóng. Kiểm tra lại trước mỗi lần nhắc và mỗi giờ, PR thì mỗi 5 phút.
- **Nhắc:** vận hành sau 30 phút rồi 2 giờ, review sau 1 giờ rồi sáng hôm sau, câu hỏi sau 30 phút rồi sáng hôm sau. Chỉ 9:00 tới 18:00 thứ Hai tới thứ Sáu, trừ việc gấp. Tối đa 2 lần, sau đó chỉ còn trong danh sách gửi kèm báo cáo sáng (nếu lịch Bản tin sáng bật). Nhiều việc đến hạn cùng lúc gộp một tin.
- `/close` trong topic công việc: ngừng gắn tin mới vào đó và bỏ các yêu cầu còn chờ. Đổi tên topic trong Telegram thì tên trong app đổi theo.
- **An toàn:** model đọc Slack và kết quả bot không có công cụ nào, chỉ gắn nhãn và viết nháp; đường link, tên người và nơi gửi do code lấy từ tin gốc. Chữ trông giống bí mật được che trước khi gửi cho model và Telegram, nhưng không chắc che hết. Tối đa 60 lượt gọi model mỗi giờ, quá thì chờ giờ sau.
- **Chưa làm được:** việc đã xong ở nơi khác mà không ai nhắc lại thì vẫn hiện là đang chờ. Model có thể xếp nhầm, hoặc đóng nhầm một thẻ vì lời người khác nói. Chưa nhắc chiều ngược lại (bạn nhờ mà người khác chưa trả lời). Linear và email chưa vào chung topic.

### Bật nhận tin tức thì

Trên https://api.slack.com/apps, mở Slack app của bạn:

1. **Basic Information → App-Level Tokens → Generate:** thêm quyền `connections:write`. Copy token `xapp-...` rồi lưu, không dán vào chat: `(umask 077; pbpaste > secrets/slack-app-token)`
2. **Socket Mode:** bật.
3. **Event Subscriptions:** bật, mở **Subscribe to events on behalf of users**, thêm `message.channels`, `message.groups`, `message.im`, `message.mpim`. Không cần mục bot events.
4. Slack đòi cài lại thì cài lại. User OAuth Token mà đổi thì lưu lại token mới.
5. Tắt bot rồi thử: `npm run slack -- listen`. Lệnh chỉ hiện loại tin, không hiện nội dung.

## Script và code

Cần Docker. Tạo image một lần, và mỗi khi `apps/server/box/Dockerfile` đổi: `npm run box` (tải các gói Debian về, khoảng vài trăm MB).

- **Hộp cách ly:** mỗi lần chạy là một container mới, chạy xong thì xoá. Người dùng thường, không quyền, ổ đĩa chỉ đọc, 2 CPU, 2 GB RAM, tối đa 10 phút, không thấy file, biến môi trường hay token nào của máy. Chỉ `/work` (volume `linhchi-box`) được giữ lại.
- **Không mạng** theo mặc định, nên chạy không cần duyệt. Script cần mạng thì bạn duyệt nguyên văn từng lần cùng danh sách tên miền. Container đó chỉ ra được qua `apps/server/box/gate.mjs`: HTTPS tới đúng các tên miền đã duyệt, không tới địa chỉ nội bộ (máy này, database, metadata của VM).
- **Script lưu lại** nằm ở bảng `scripts`. Nhắn "viết script… để dùng lại" là được.
- **Sửa code:** app tải code từ GitHub rồi đưa vào hộp, token không vào hộp. Sửa và test xong, `prepare_push` chụp lại các file đổi vào bảng `pushes`. Thẻ duyệt so với file trên GitHub, và app đẩy đúng bản đã chụp, dù trong hộp có đổi gì sau đó.
- **Không đẩy được** lên nhánh chính, nhánh được bảo vệ, không ghi đè lịch sử, không merge, không xoá nhánh. Đẩy file trong `.github/` cần app GitHub có quyền Workflows; thẻ cảnh báo loại file này và chuỗi giống token.
- Chỉ chạy khi bạn nhắn trực tiếp. Lịch hẹn, tin Slack và tin ngân hàng không dùng được các công cụ này.
- **Giới hạn:** container dùng chung nhân Linux với máy ảo Docker, nên cách ly tốt nhưng không tuyệt đối. `/work` là chung cho mọi hội thoại và không giới hạn dung lượng: xoá sạch bằng `docker volume rm linhchi-box`. Thay đổi dài quá 7.000 ký tự thì thẻ Telegram không hiện, xem trên web. Code tải về không kèm lịch sử commit.

## Trí nhớ và tìm kiếm

Postgres giữ những gì trợ lý tự ghi, app gốc giữ nguyên văn. Không dùng Hindsight hay vector.

- **Ghi chú** (`notes`): mỗi điều một dòng, qua bộ lọc chống lưu bí mật. Tất cả ghi chú đang đúng được đưa vào hội thoại, tối đa 4.000 ký tự, chỉ đưa lại khi có thay đổi. Điều mới thay điều cũ thì điều cũ được giữ kèm ngày hết đúng. Bạn bảo quên thì xoá hẳn.
- **`search_memory`** tìm trong việc Slack, ghi chú và chat cũ. Không phân biệt dấu, hoa thường, thứ tự từ. Từ hiếm nặng điểm hơn, không bắt khớp đủ từ. Chat cũ chỉ gồm câu bạn hỏi và câu trả lời cuối, không gồm kết quả công cụ hay tin ngân hàng.
- **Từ cùng nghĩa** (`aliases`): lúc ghi, model viết kèm 6 đến 10 cách gọi khác bằng tiếng Việt và tiếng Bạn, nên "login" tìm ra "đăng nhập".
- **Nhiều vòng:** chưa đủ thì trợ lý tìm tiếp ở Slack, Linear, GitHub, Notion, Drive, thư, mở ra đọc rồi mới trả lời. Cách làm nằm trong `apps/server/src/persona.ts`.

Đo ngày 27/12/2026 trên 231 việc thật trong 2 tuần Slack, câu hỏi do model soạn:

| Cách tìm, một lần, 54 câu | Đúng trong 5 kết quả đầu |
|---|---|
| Bản đầu, đòi khớp 60% số từ | 50% |
| Markdown và grep | 80% |
| SQLite FTS5 hoặc Postgres, từ hiếm nặng hơn | 81% |
| SQLite FTS5 hoặc Postgres, thêm từ cùng nghĩa | 98% |

| Trợ lý tự tìm nhiều vòng, 45 câu khác, 4.831 việc (4.600 việc giả gây nhiễu) | Có trong 3 việc trả về | Chi phí mỗi câu |
|---|---|---|
| Postgres | 100% | 0,007 USD |
| Markdown và grep | 98% | 0,022 USD |

Vì vậy chưa thêm vector. Nên đo lại bằng câu hỏi thật của bạn sau vài tuần dùng.

## Giao diện web

- **Hôm nay:** thẻ chờ duyệt, việc chờ bạn (gấp lên trước), tin soạn sẵn sửa được rồi mới gửi, việc đang chờ người khác. **Công việc:** các topic. **Chat:** mọi hội thoại, gồm cả các topic Telegram. **Duyệt:** các thẻ chờ duyệt.
- **Lịch:** thêm, sửa, bật tắt, chạy thử, xoá. Lịch canh phải nhờ trợ lý tạo trong chat, sau đó sửa ở đây được. **Trí nhớ:** ghi chú và thói quen, qua cùng bộ lọc như khi trợ lý tự ghi. **Script:** xem, sửa, xoá; muốn chạy thì nhờ trong chat. **Cài đặt:** bật tắt theo dõi, kênh và người không đọc trên Slack, tình trạng các dịch vụ.
- **Chi phí** (bảng `spending`): mọi lượt gọi model, theo ngày của bạn và theo việc. Tính theo giá niêm yết nên có thể lệch hoá đơn. Phần trước khi có bảng này lấy lại từ hội thoại, không gồm các lượt phân loại Slack và nén.
- Dùng chung dữ liệu với Telegram: bấm ở một nơi thì nơi kia đổi theo. Nhắn trên web vào hội thoại của Telegram thì câu trả lời cũng hiện ở Telegram.
- **Dừng** bỏ cả tin và thẻ đang chờ của hội thoại đó, như `/stop`.
- **Đăng nhập:** khoá đổi lấy cookie HttpOnly dùng 30 ngày, trang không giữ khoá. Sai 10 lần trong một phút thì phải chờ. Thay `api-token` rồi khởi động lại là mọi phiên hết hạn.
- **Nội dung từ ngoài** (Slack, thư, code) chỉ hiện dạng chữ: không chạy HTML, không tải ảnh, trang chỉ được nối tới chính máy chủ này.
- **Phát triển:** `npm start`, rồi `npm run dev -w apps/web` mở cổng 5173. `VITE_API_URL` đổi địa chỉ máy chủ khi dựng.
- **Giới hạn:** chỉ có chữ, chưa gửi được ảnh, file, giọng nói. Cookie dùng chung cho mọi cổng của `127.0.0.1`, nên app khác chạy trên máy này ở cùng địa chỉ có thể nhận được nó khi bạn mở app đó.

## HTTP

- `POST /webhooks/bank-sms`: khoá ở `secrets/bank-webhook-secret`, gửi trong header `X-Gitlab-Token`. Tin giống hệt trong cùng một giờ chỉ xử lý một lần, tối đa 20 tin mỗi phút.
- `/api`, nhận khoá ở header `Authorization: Bearer` hoặc cookie của trang web:
  - Phiên: `GET /session`, `POST /session` (`token`).
  - Hội thoại: `GET /threads`, `POST /threads`, `GET /threads/:id/messages`, `POST /threads/:id/messages` (`text`, `key` là UUID do client tạo, gửi lại không bị trùng; `request` là mã việc nếu tin nói về việc đó), `POST /threads/:id/stop`.
  - Duyệt: `GET /approvals`, `GET /approvals/:id/diff`, `POST /approvals/:id` (`approve`).
  - Việc: `GET /desk`, `GET /topics/:id`, `GET /requests/:id/choices`, `POST /desk/press` (`data` của nút), `POST /drafts/:id/send` (`text`).
  - Lịch: `GET /schedules`, `POST /schedules`, `POST /schedules/:id`, `POST /schedules/:id/pause`, `resume`, `run` hoặc `remove`.
  - Trí nhớ: `GET /memory`, `POST /notes` (`content`, `replaces`), `POST /notes/:id/remove`, `POST /habits` và `POST /habits/:id` (`subject`, `rule`), `POST /habits/:id/remove`.
  - Script: `GET /scripts`, `GET /scripts/:name`, `POST /scripts/:name` (`about`, `code`), `POST /scripts/:name/remove`.
  - Cài đặt: `GET /settings`, `POST /settings/sources/:name` (`on`), `POST /settings/skipped` (`name`, `on`). Chi phí: `GET /costs?days=30`.
  - Bị từ chối vì nội dung thì trả 422, lý do ở `said`.
  - `GET /events` (SSE): chữ đang viết và báo có gì đổi, client tự tải lại.
- Khi lên VM: đặt `ACCESS_TEAM`, `ACCESS_AUD`, `ACCESS_WEBHOOK_AUD`, `OWNER_EMAIL`. Lúc đó API chỉ nhận đúng danh tính của bạn do Cloudflare Access ký, app tự kiểm tra lại chữ ký, và `api-token` hết tác dụng.

## Giới hạn

- Nếu Telegram nhận tin nhưng mất kết nối trước khi báo lại, tin đó có thể hiện hai lần.
- Hội thoại và kết quả công cụ lưu dạng thường trong Postgres.
- Bộ lọc ghi nhớ giảm chứ không loại hết khả năng lưu nhầm bí mật.
- Chỉ đọc tin chữ, chưa nhận ảnh, file, ghi âm.
