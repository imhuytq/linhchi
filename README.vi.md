# Trợ lý cá nhân

Một trợ lý riêng cho một người, viết bằng TypeScript trên thư viện vòng lặp agent của [Pi](https://github.com/earendil-works/pi). Trò chuyện qua web, Telegram, terminal hoặc giao diện tự làm; đọc thư, lịch, file, Slack, GitHub, Linear, Notion; nhắc việc, làm việc theo lịch, chạy script. Mọi thứ gửi ra ngoài đều chờ chủ duyệt.

Mỗi người tự cài một bản: khoá Anthropic, tài khoản và database của riêng mình. **Mỗi dịch vụ là một plugin, cần thì thêm, và thêm được nhiều tài khoản.** Không nối gì thì vẫn dùng được trên web. Tên trợ lý, cách xưng hô, ngôn ngữ (Việt hoặc Anh), múi giờ và khi nào được làm phiền nằm trong hồ sơ, không nằm trong code. English: [README.md](README.md).

## Cài cho mình

Cần Node 24. Tải repo về, rồi trong thư mục đó:

1. `npm ci`
2. `npm run setup` hỏi tên, cách xưng hô, múi giờ, khi nào được làm phiền và khoá Anthropic. Khoá nằm ở `secrets/` (git bỏ qua), không hiện ra khi gõ. Lệnh cũng tạo `secrets/api-token` để đăng nhập web và thêm bốn lịch mẫu, đều tắt.
3. `npm run web` dựng giao diện web, làm lại mỗi khi `apps/web/` đổi.
4. `npm start`, mở http://127.0.0.1:8787 rồi dán khoá (trên Mac: `pbcopy < secrets/api-token`).

**Model tự host** cũng dùng được, nếu máy chủ nói theo chuẩn OpenAI (vLLM, SGLang, llama.cpp, Ollama, LM Studio): vào **Cài đặt**, thêm nhà cung cấp *Máy chủ riêng* rồi điền địa chỉ, ví dụ `https://models.example.com/v1`. Ngữ cảnh cần ít nhất 32.000 token, tốt hơn là từ 64.000, và model phải gọi được công cụ. Với vLLM, chạy kèm `--enable-auto-tool-choice` và `--tool-call-parser` đúng với model. Mọi thứ trợ lý đọc đều gửi tới địa chỉ đó, nên dùng HTTPS kèm khoá, hoặc mạng riêng. Ảnh thì không gửi.

Mọi thứ trợ lý nhớ nằm trong một file SQLite, `data/linhchi.db`, app tự tạo. Muốn lưu một bản thì tắt app rồi chép cả thư mục `data`. Để file trên ổ đĩa của máy, không để ở ổ mạng hay thư mục đồng bộ như iCloud. `LINHCHI_DATABASE` đổi sang file khác.

### Nối dịch vụ

Ở trang **Kết nối**, chọn dịch vụ rồi điền form; form chỉ rõ lấy từng thứ ở đâu. Đổi gì cũng có hiệu lực ngay. Muốn thêm tài khoản thứ hai của cùng dịch vụ thì thêm lần nữa với một tên ngắn, ví dụ `congty`.

Có sẵn: Telegram, Slack, Google, GitHub, Notion, Linear, ezBookkeeping, Google Cloud, và **MCP server** bất kỳ theo địa chỉ, với quyền của từng công cụ do bạn chọn. `npm run check` nối thử mọi tài khoản và báo công cụ nào thiếu hoặc đổi tên, không đọc dữ liệu.

### Làm thành của mình

- Dịch vụ chưa có: thêm MCP server của nó, hoặc viết plugin theo [docs/plugins.md](docs/plugins.md).
- Dạy cách làm một loại việc: thêm skill, tức một thư mục có `SKILL.md`, theo [docs/skills.md](docs/skills.md).
- Giao diện khác: app nói chuẩn AG-UI nên các giao diện chat có sẵn dùng được, xem [docs/ui.md](docs/ui.md).

### Đổi lại sau này

- Trên web, mục **Cài đặt**: ngôn ngữ, tên, xưng hô, múi giờ, khi nào được làm phiền, có hiệu lực ngay. Ô "Điều trợ lý luôn cần biết" là nơi ghi những gì riêng của mình, như tài khoản nào dùng cho việc công ty.
- Hoặc chạy lại `npm run setup`, Enter để giữ giá trị cũ. Khoá đã có thì không bị thay.
- Hoặc `npm run setup -- ho-so.json` với những mục cần đổi. Tên các mục ở `Profile` trong `apps/server/src/profile.ts`.
- Đổi ngôn ngữ thì giao diện, thẻ và lời trợ lý đổi theo. Kênh, ghi chú và lịch đã có giữ nguyên chữ cũ.

### Mọi thứ và các kênh

- **Mọi thứ** luôn có sẵn: nói chuyện chung ở đây, và mọi việc đang chờ bạn (yêu cầu, thẻ duyệt, tin soạn sẵn) của tất cả các kênh cũng hiện ở đây. Tin khác trong kênh chỉ hiện một dòng, như "Trang thanh toán: có 3 tin mới".
- **Kênh** gom một chuyện vào một chỗ, có hội thoại và việc riêng. Đặt tên và một câu "Những gì vào đây", ví dụ "ai đó nhờ review hoặc approve một pull request". Trợ lý dựa vào câu đó để xếp tin; không hợp kênh nào thì ở lại Mọi thứ.
- Chuyện nhắc tới 3 lần mà chưa có kênh thì trợ lý gợi ý tạo: trên web gợi ý nằm trong danh sách kênh bên trái, bấm vào để xem và trả lời. Chỉ bạn bấm hoặc bảo thì kênh mới được tạo; đã bấm Không cần thì thôi. Không còn việc chờ và 7 ngày không ai nhắc tới thì gợi ý tự gỡ, có người nhắc lại thì hiện lại. Tự tạo kênh trùng tên với một chuyện từng gợi ý (kể cả đã bấm Không cần) thì việc cũ của chuyện đó vào theo; tên khác thì tin mới về chuyện đó, cùng PR và thread, chuyển sang kênh khi trợ lý thấy hợp.
- Trả lời thẻ ở kênh hay ở Mọi thứ đều được, bấm một nơi thì nơi kia cũng xong. Đóng kênh thì việc còn chờ chuyển về Mọi thứ, nội dung cũ vẫn xem lại được, nhắn vào là kênh mở lại.

### Dùng hằng ngày

- Trong Telegram: `/new` (hoặc `/moi`) bắt đầu lại, `/stop` (`/dung`) dừng việc đang chạy, `/close` (`/dong`) đóng kênh của topic này. Chat chính là Mọi thứ, mỗi topic là một kênh; tạo topic mới trong Telegram cũng là tạo kênh.
- Lịch hẹn: nhắn trợ lý ("mỗi thứ Sáu 16 giờ nhắc viết báo cáo"), dùng mục Lịch trên web, hoặc `npm run schedule`: `-- resume L1` bật, `pause`, `run` chạy thử, `remove` xoá. App đang chạy nhận thay đổi trong khoảng 15 giây.
- `npm run watch` bật tắt việc theo dõi từng tài khoản. `npm run requests` liệt kê kênh và việc đang chờ. `npm run chat` trò chuyện trong terminal.

### Khi sửa code

`npm run format` định dạng code bằng Biome. `npm run typecheck` và `npm run lint` kiểm tra kiểu, định dạng và quy tắc. `npm test` chạy toàn bộ test với model, Telegram và MCP giả; test dùng file tạm rồi xoá.

Bảng dữ liệu khai báo ở `apps/server/src/schema.ts` (Drizzle). Sửa xong thì `npm run db:generate -- --name=doi-gi` viết file trong `apps/server/migrations/`, app tự chạy file đó khi khởi động. File đã phát hành thì không sửa lại.

Chữ cho người đọc nằm ở `apps/server/src/i18n/` và `apps/web/src/i18n/`, mỗi ngôn ngữ một file; thiếu một câu thì kiểm tra kiểu báo lỗi. Thêm ngôn ngữ: thêm file ở hai nơi đó, thêm mã vào `LANGUAGES` trong `apps/server/src/profile.ts` và các chỗ mà kiểm tra kiểu chỉ ra. Lời dặn cho model viết một bản tiếng Anh, nằm cạnh code dùng nó, và yêu cầu model trả lời bằng ngôn ngữ của chủ.

## Cách hoạt động

| Thư mục | Là gì |
|---|---|
| `apps/server` | Trợ lý: hội thoại, plugin, lịch, trí nhớ, HTTP |
| `apps/web` | Giao diện web |
| `packages/api` | Kiểu dữ liệu và hàm gọi API, dùng chung cho mọi giao diện |
| `data`, `plugins`, `skills`, `secrets` | Của riêng bạn, git bỏ qua |

Trong `apps/server/src/`, mỗi thư mục một mảng. File ở gốc là phần mọi mảng dùng chung.

| File | Việc |
|---|---|
| `main.ts`, `app.ts`, `open.ts` | Khởi động, nối các mảng với nhau |
| `profile.ts`, `persona.ts` | Hồ sơ của chủ; lời dặn chính cho model, ghép từ hồ sơ, plugin đang nối và skill |
| `schema.ts`, `db.ts`, `store.ts` | Bảng dữ liệu; kết nối và nâng cấp; trạng thái hội thoại, thẻ duyệt, cài đặt |
| `plugin.ts` | Hợp đồng giữa lõi và plugin. Plugin chỉ được dùng file này |
| `tools.ts`, `skills.ts` | Quyền của từng công cụ, tìm công cụ khi cần, bản xem trước cho thẻ duyệt; đọc skill |
| **`plugins/`** | **Mỗi dịch vụ một thư mục.** Lõi không nhắc tên dịch vụ nào, có test giữ luật này |
| **`accounts/`** | **Tài khoản:** mở, đóng, nối lại, đăng nhập, khoá, theo dõi thư và lịch họp |
| **`engine/`** | **Hội thoại với model:** hàng đợi, một lượt chạy, thẻ duyệt, nén, hiện kết quả ra các kênh |
| **`desk/`** | **Việc người khác nhờ:** nhận tin mới, đọc ngữ cảnh, phân loại, xếp vào kênh, thẻ, nhắc, soạn tin, thói quen |
| **`schedules/`** | **Việc theo giờ:** lịch hẹn, lịch canh |
| **`box/`** | **Script và code** trong hộp cách ly |
| **`memory/`** | **Ghi chú và tìm kiếm** |
| **`channels/`** | **HTTP:** API cho web, cổng AG-UI, webhook, phiên đăng nhập |
| **`i18n/`** | **Chữ cho người đọc,** tiếng Việt và tiếng Anh |
| **`cli/`** | Các lệnh `npm run` |

Trong `apps/web`: `src/lib/` gọi API và giữ dữ liệu, `src/components/` thẻ và chat, `src/pages/` từng màn hình, `src/components/ui/` là mã của shadcn, sửa càng ít càng tốt.

- **Duyệt:** công cụ ghi không chạy ngay. Lượt chạy kết thúc, yêu cầu nằm trong database cho tới khi bạn bấm. Nội dung thực hiện là đúng nội dung trên thẻ, mỗi thẻ dùng một lần, hết hạn sau 24 giờ. Nhắn tin mới thì thẻ đang chờ bị huỷ.
- **Nguồn tin quyết định quyền:** tin của bạn dùng được mọi công cụ. Lịch tự động chỉ đọc. Tin do một dịch vụ tự gửi tới (webhook) chỉ dùng được công cụ của đúng tài khoản đó, ví dụ thông báo ngân hàng chỉ ghi được vào sổ thu chi của nó. Quyền gắn với từng tin nên các nguồn dùng chung một hội thoại, mỗi nguồn chạy lượt riêng.
- **Việc nền** (lịch và webhook) chạy tối đa 3 lượt cùng lúc, tin của bạn không phải chờ hàng này. Trong cùng một hội thoại thì vẫn lần lượt. Hội thoại nền được nén từ 20.000 token cho đỡ tốn.
- **Ghi không cần duyệt:** chỉ có ghi nhớ và sổ thu chi.
- **Lịch hẹn** (bảng `schedules`): lặp lại theo cron hoặc một lần, giờ của bạn, dày nhất mỗi phút một lần. Lượt trước còn chờ thì bỏ lượt sau. Loại *nhắc* gửi nguyên văn, không gọi model. Loại *em làm* thì model làm theo lời dặn, chỉ được đọc. Giờ chạy tới nằm trong database nên khởi động lại không chạy trùng. Lịch lặp lại trễ quá một giờ thì bỏ lượt đó, lịch một lần thì vẫn chạy muộn rồi tự xoá. Kết quả vào Mọi thứ hoặc kênh bạn chọn; kênh đã đóng thì vào Mọi thứ. Lỗi thì chỉ báo lần đầu; lỗi liền từ 10 lần và đã quá một ngày thì lịch tự tắt và báo bạn, tính cả lịch canh.
- **Lịch canh** ("khi nào PR này merge thì báo bạn"): mỗi lượt code gọi một công cụ chỉ đọc và so với lần trước. Giống thì im lặng, không gọi model. Khác thì một lượt gọi model không có công cụ xem những dòng thêm, mất và quyết định có nhắn không, khoảng 0,01 USD. Kiểm tra lỗi 3 lần liền thì báo một lần, lịch thưa thì báo ngay. Đạt điều kiện dừng thì lịch tự xoá. Mười lần liền có đổi mà không đáng báo thì app gợi ý giãn lịch. Kết quả lần trước lưu ở cột `seen`.
- **Theo dõi liên tục:** bật tắt cho từng tài khoản ở trang Kết nối. Không phải lịch hẹn nên không sửa qua chat.
- **Google hỏi xác nhận** khi đọc thư hoặc file của người ngoài: hiện thành thẻ, chờ 4 phút. Hết giờ, nhắn tin mới hay khởi động lại đều tính là không. Form đòi nhập thêm dữ liệu thì bị từ chối.
- **Hội thoại** có mã riêng, topic Telegram chỉ là nơi hiển thị. Kênh (trong code gọi là `topic`) là một hội thoại có tên và mô tả.
- **Sập giữa lúc đang ghi:** không tự làm lại, vì có thể đã ghi xong. Trợ lý báo là không rõ kết quả.
- **Nén:** khi hội thoại vượt 100.000 token (sớm hơn với model có ngữ cảnh nhỏ), model viết tóm tắt và giữ nguyên văn 6 tin gần nhất. Hội thoại quá 20.000 token mà im 4 phút thì cũng tự tóm tắt, kịp trước khi bộ nhớ đệm hết hạn, để tin sau không phải trả tiền cho cả đoạn dài. Bản đầy đủ vẫn ở database và vẫn cuộn xem được.
- **Log** chỉ có tên, số lượng và loại lỗi, không có nội dung tin nhắn hay token.

## Theo dõi Slack

- **Nhận tin:** tài khoản có app-level token thì Slack báo ngay khi có tin (Socket Mode, app tự mở kết nối, không cần địa chỉ công khai). Tìm lại mỗi 10 phút và sau mỗi lần nối lại để lấy tin bị lỡ. Không có token hoặc đang mất kết nối thì tìm mỗi phút.
- **Đọc:** chỉ trong các kênh và chat của bạn. Lấy tin riêng, nhóm riêng, thread có nhắc tới bạn hoặc bạn có tham gia. Chờ yên lặng để gom tin: 10 giây nếu nhắc tên bạn trong kênh hoặc có chữ như "gấp", "duyệt", "prod"; 25 giây với chat riêng; 1 phút với nơi khác; tối đa 5 phút. Tin của bot không tự mở yêu cầu. Khi bật thì chỉ đọc từ lúc đó. Máy tắt lâu thì đọc bù tối đa 3 ngày.
- **Xếp vào kênh:** PR, mã Linear hoặc task đã biết trước, rồi tới thread đã biết, sau đó mới tới ý kiến của model dựa trên mô tả từng kênh. Không chắc thì hiện nút cho bạn chọn và nhớ lựa chọn đó. Không hợp kênh nào thì ở Mọi thứ.
- **Tin mơ hồ** như "xem giúp em cái này": model thấy 15 tin trước, tên file, tin được dẫn lại hoặc dẫn link tới. Chưa đủ thì được xin xem tin cũ tới 3 ngày hoặc ảnh, tối đa 2 lần; code chỉ lấy trong chính cuộc trò chuyện đó. Thẻ ghi vì sao đoán như vậy, có nút **Không phải cái này**. Không biết là gì thì nói thẳng và soạn sẵn câu hỏi lại. Xem ảnh cần thêm quyền `files:read` cho token Slack, chưa có thì chỉ thấy tên file.
- **Nhờ review:** nếu trong tài khoản GitHub (trang Kết nối) có ghi câu gọi bot, như `@claude review`, thẻ có nút comment đúng câu đó bằng tài khoản của bạn. Mặc định để trống, không có nút. Bạn tự comment trên GitHub thì app cũng nhận ra. Bot xong thì app tóm tắt lỗi và soạn tin trả lời vào thread của tin nhờ. Không có lỗi thì nhắc bạn vào approve. Một bot im lặng quá 10 phút thì dùng kết quả của bot kia, quá 45 phút không bot nào trả lời thì báo bạn.
- **Duyệt deploy:** bạn duyệt ở nơi quen thuộc rồi bấm nút báo đã duyệt, app soạn sẵn tin "approved".
- **Tin soạn sẵn** chỉ gửi khi bạn bấm **Gửi**, đúng nguyên văn trên thẻ, một lần, trong 24 giờ. Không rõ đã gửi được chưa thì không tự gửi lại. Gửi xong, yêu cầu chuyển sang chờ họ và không nhắc nữa cho tới khi họ trả lời.
- **Việc giống lần trước:** trước khi phân loại, code tìm 5 việc đã xong có chữ giống tin mới; model chọn nếu đúng là cùng chuyện, thẻ ghi "Giống R12" kèm kết quả lần đó và link.
- **Kênh lâu không dùng:** kênh đã im quá 45 ngày vẫn được xét lại nếu tin mới nhắc tới ít nhất nửa số từ trong tên.
- **Thói quen** (ai làm mảng nào, cách xưng hô, việc nào bỏ qua) nằm trong bảng `habits`. Bạn nhắn trợ lý để thêm, sửa, bỏ. Mỗi ngày làm việc một lần, nếu bạn đã sửa từ 3 lần trở lên, app tìm điều lặp lại và hỏi; bạn bấm **Đúng** thì mới áp dụng.
- **Thẻ:** mỗi yêu cầu một thẻ có mã R, tin mới về cùng yêu cầu thì sửa thẻ cũ. Nút: Xong, Nhắc sau (2 giờ), Bỏ qua, Đổi kênh. Trả lời thẻ hoặc nhắn trong kênh để trợ lý soạn tin Slack, gửi vẫn phải duyệt. Gửi tới nơi chưa từng xuất hiện trong kênh thì thẻ duyệt có cảnh báo.
- **Tự đóng** khi bạn đã trả lời trên Slack, thả biểu tượng như ✅ 👍 (👀 không tính), đã review PR, hoặc PR đã merge hay đóng. Kiểm tra lại trước mỗi lần nhắc và mỗi giờ, PR thì mỗi 5 phút.
- **Nhiều tài khoản cùng một nhà cung cấp:** ở **Cài đặt**, thêm nhà cung cấp đó lần nữa và đặt tên, ví dụ "công ty". Mỗi tài khoản có khoá riêng; model viết chữ và model quyết định tự chọn tài khoản của mình. Đổi tài khoản giữa một cuộc chat thì phần suy luận của tài khoản cũ không được gửi đi, vì nơi cung cấp có thể từ chối. Máy chủ riêng chỉ có một.
- **Model quyết định (tuỳ chọn):** loại model không viết chữ, chỉ trả lời có/không hoặc chọn một mục, rẻ hơn nhiều. Chọn ở **Cài đặt**: Cloudflare Clef, OpenAI GPT-6 Luna, TypeSafe Jev, hoặc Gemini Decision và nhiều model khác qua OpenRouter. Nó đọc tin mới trước; nhóm tin nào chắc chắn (từ 90%) không ai cần bạn và không có gì đáng ghi thì dừng ở đó, còn lại model viết chữ đọc như thường, kể cả khi nó không chắc, bị lỗi, tin có file hoặc có nhắc tên bạn. Lịch canh và ghi nhớ cũng dùng nó: loại thay đổi không đáng báo, tìm mật khẩu mà bộ lọc theo dạng không thấy. Bật lên thì tin nhắn được gửi thêm tới nhà cung cấp đó.
- **Nhắc:** việc gấp sau 30 phút rồi 2 giờ, việc khác sau 1 giờ rồi sáng hôm sau. Nếu bạn chọn "Chỉ trong giờ" ở Cài đặt thì ngoài giờ đó chỉ nhắc việc gấp. Tối đa 2 lần, sau đó chỉ còn trong danh sách gửi kèm báo cáo sáng (nếu lịch Bản tin sáng bật). Nhiều việc đến hạn cùng lúc gộp một tin.
- Đổi tên topic trong Telegram thì tên kênh đổi theo.
- **An toàn:** model đọc Slack và kết quả bot không có công cụ nào, chỉ gắn nhãn và viết nháp; đường link, tên người và nơi gửi do code lấy từ tin gốc. Chữ trông giống bí mật được che trước khi gửi cho model và Telegram, nhưng không chắc che hết. Tối đa 60 lượt gọi model mỗi giờ, quá thì chờ giờ sau.
- **Chưa làm được:** việc đã xong ở nơi khác mà không ai nhắc lại thì vẫn hiện là đang chờ. Model có thể xếp nhầm, hoặc đóng nhầm một thẻ vì lời người khác nói. Chưa nhắc chiều ngược lại (bạn nhờ mà người khác chưa trả lời). Thông báo từ tài khoản do code tự viết, không qua model, luôn vào Mọi thứ.

### Bật nhận tin tức thì

Trên https://api.slack.com/apps, mở Slack app của bạn:

1. **Basic Information → App-Level Tokens → Generate:** thêm quyền `connections:write`. Copy token `xapp-...` rồi dán vào ô App-level token của tài khoản Slack ở trang Kết nối.
2. **Socket Mode:** bật.
3. **Event Subscriptions:** bật, mở **Subscribe to events on behalf of users**, thêm `message.channels`, `message.groups`, `message.im`, `message.mpim`. Không cần mục bot events.
4. Slack đòi cài lại thì cài lại. User OAuth Token mà đổi thì điền lại ở trang Kết nối.
5. Tắt app rồi thử: `npm run requests -- listen`. Lệnh chỉ hiện loại tin, không hiện nội dung.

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

Database giữ những gì trợ lý tự ghi, app gốc giữ nguyên văn. Không dùng Hindsight hay vector.

Mọi hội thoại và kênh dùng chung một trí nhớ, trong cùng file SQLite.

- **Ghi chú** (`notes`): điều bạn nói mà còn giúp ích về sau, trợ lý tự ghi lúc đang chat. Mỗi điều có một dòng ngắn và có thể có thêm phần chi tiết tối đa 2.000 ký tự. Bộ lọc xét giá trị chứ không xét từ: nói về mật khẩu, token hay lương thì ghi bình thường; gặp đúng mật khẩu, khoá, số tài khoản, số điện thoại, email hay mức lương thì bỏ giá trị đó ra và báo bạn. Bạn bảo nhớ thì mới ghi, chỉ trong phần chi tiết, và bị che ở chat lẫn kết quả tìm. Tất cả dòng ngắn đang đúng được đưa vào hội thoại, tối đa 4.000 ký tự, chỉ đưa lại khi có thay đổi; phần chi tiết chỉ mở khi cần. Mỗi lần ghi, chat hiện "ghi nhớ: …" kèm nút **Quên**. Điều mới thay điều cũ thì điều cũ được giữ kèm ngày hết đúng. Bạn bảo quên thì xoá hẳn.
- **Điều nghe được** (`heard`): điều người khác đã chốt hoặc giải thích với nhau ở nơi trợ lý đang theo dõi, lấy ra trong chính lượt đọc tin nên không tốn thêm lượt gọi. Model chỉ viết lại nội dung; ai nói, ở đâu, lúc nào do code lấy từ tin gốc. Để riêng với ghi chú, không tự đưa vào hội thoại, chỉ hiện ra khi tìm, luôn kèm tên người nói và link. Không ghi tin của bot, tiền bạc, mật khẩu, liên hệ.
- **Việc đã xong của chính thread đó:** thread có tin mới thì model được xem lại 10 việc đã xong gần nhất ở đó, không giới hạn thời gian.
- **`search_memory`** tìm trong việc Slack, ghi chú, điều nghe được và chat cũ của mọi hội thoại, ngay trong SQLite. Không phân biệt dấu, hoa thường, thứ tự từ. Từ hiếm nặng điểm hơn, không bắt khớp đủ từ. Chat cũ chỉ gồm câu bạn hỏi và câu trả lời cuối, không gồm kết quả công cụ hay tin ngân hàng.
- **Từ cùng nghĩa** (`aliases`): lúc ghi, model viết kèm 6 đến 10 cách gọi khác bằng tiếng Việt và tiếng Anh, nên "login" tìm ra "đăng nhập".
- **Nhiều vòng:** chưa đủ thì trợ lý tìm tiếp ở Slack, Linear, GitHub, Notion, Drive, thư, mở ra đọc rồi mới trả lời. Cách làm nằm trong `apps/server/src/persona.ts`.

Cách xếp hạng viết bằng TypeScript trong `memory/search.ts`, đọc hết dữ liệu mỗi lần tìm: 10.000 việc mất khoảng 0,25 giây.

Đo ngày 27/12/2026, khi app còn dùng Postgres với cùng công thức xếp hạng, trên 231 việc thật trong 2 tuần Slack, câu hỏi do model soạn:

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

- **Mọi thứ và từng kênh:** tin nhắn, việc, thẻ duyệt xếp theo thời gian. Thẻ duyệt đã trả lời còn lại một dòng, như "Đã duyệt: …", bấm vào thì mở lại nội dung lúc đó. Yêu cầu đã xong hay bỏ qua cũng vậy: mở ra thấy nguyên văn, link và lúc đóng. Nút "N đang chờ" chỉ hiện những gì cần bạn, gấp lên trước. Bút chì để sửa tên, mô tả hoặc đóng kênh. Trên điện thoại, danh sách kênh là trang đầu. **Hội thoại khác:** những cuộc trò chuyện không thuộc kênh nào.
- **Lịch:** thêm, sửa, bật tắt, chạy thử, xoá. Lịch canh phải nhờ trợ lý tạo trong chat, sau đó sửa ở đây được. **Trí nhớ:** ghi chú và thói quen, qua cùng bộ lọc như khi trợ lý tự ghi; tìm và xoá điều nghe được. **Script:** xem, sửa, xoá; muốn chạy thì nhờ trong chat. **Kết nối:** thêm, sửa, tắt, gỡ tài khoản, bật tắt theo dõi, kênh và người không đọc, quyền của từng công cụ. **Cài đặt:** hồ sơ của bạn, các tài khoản ở từng nhà cung cấp và khoá của chúng (thêm, đặt tên, thay, thử, xoá; không xem lại được), model viết chữ và model quyết định, mỗi model chọn một tài khoản.
- **Chi phí** (bảng `spending`): mọi lượt gọi model, theo ngày của bạn và theo việc. Tính theo giá niêm yết nên có thể lệch hoá đơn. Phần trước khi có bảng này lấy lại từ hội thoại, không gồm các lượt phân loại Slack và nén.
- Dùng chung dữ liệu với Telegram: bấm ở một nơi thì nơi kia đổi theo. Nhắn trên web vào hội thoại của Telegram thì câu trả lời cũng hiện ở Telegram.
- **Dừng** bỏ cả tin và thẻ đang chờ của hội thoại đó, như `/stop`. Việc tự dừng giữa chừng (model lỗi, quá nhiều bước, câu trả lời dài quá) thì lý do được ghi lại trong hội thoại, kể cả khi không nối ứng dụng chat nào.
- **Tạm dừng tất cả** (cuối danh sách kênh): lịch, theo dõi tin mới, nhắc việc và webhook đều đứng lại, kể cả sau khi khởi động lại. Bạn nhắn thì trợ lý vẫn trả lời, việc đang chạy dở thì chạy nốt. Khi chạy tiếp: tin Slack được đọc bù như lúc máy tắt, việc trong hàng đợi và lời nhắc một lần được làm nốt, còn lượt lặp lại đã lỡ thì bỏ.
- **Đăng nhập:** khoá đổi lấy cookie HttpOnly dùng 30 ngày, trang không giữ khoá. Sai 10 lần trong một phút thì phải chờ. Thay `api-token` rồi khởi động lại là mọi phiên hết hạn.
- **Nội dung từ ngoài** (Slack, thư, code) chỉ hiện dạng chữ: không chạy HTML, không tải ảnh, trang chỉ được nối tới chính máy chủ này.
- **Phát triển:** `npm start`, rồi ở tab khác `npm run dev` và mở http://127.0.0.1:8788. Sửa code trong `apps/web` là trang đổi ngay, không cần dựng lại; dữ liệu là của server đang chạy. `LINHCHI_SERVER` chỉ tới server ở địa chỉ khác. `VITE_API_URL` đổi địa chỉ máy chủ khi dựng.
- **Giới hạn:** chỉ có chữ, chưa gửi được ảnh, file, giọng nói. Cookie dùng chung cho mọi cổng của `127.0.0.1`, nên app khác chạy trên máy này ở cùng địa chỉ có thể nhận được nó khi bạn mở app đó.

## HTTP

- `POST /webhooks/<tài khoản>/<tên>`, ví dụ `/webhooks/ezbookkeeping/bank-sms`: khoá đặt trong form của tài khoản, gửi trong header `X-Gitlab-Token` hoặc `Authorization: Bearer`. Tin giống hệt chỉ xử lý một lần, tối đa 20 tin mỗi phút cho mỗi tài khoản.
- `/api`, nhận khoá ở header `Authorization: Bearer` hoặc cookie của trang web. `POST /api/agent` là cổng AG-UI cho giao diện ngoài; phần còn lại là API của trang web. Cả hai mô tả ở [docs/ui.md](docs/ui.md).
- Trang web ở địa chỉ khác muốn gọi thẳng từ trình duyệt thì khai báo: `HTTP_ORIGINS=http://localhost:3000`.
- Khi lên VM: đặt `ACCESS_TEAM`, `ACCESS_AUD`, `ACCESS_WEBHOOK_AUD`, `OWNER_EMAIL`. Lúc đó API chỉ nhận đúng danh tính của bạn do Cloudflare Access ký, app tự kiểm tra lại chữ ký, và `api-token` hết tác dụng.

## Giới hạn

- Nếu Telegram nhận tin nhưng mất kết nối trước khi báo lại, tin đó có thể hiện hai lần.
- Hội thoại và kết quả công cụ lưu dạng thường trong file SQLite, chỉ tài khoản của bạn trên máy đọc được. Muốn mã hoá thì bật mã hoá ổ đĩa (FileVault).
- Bộ lọc ghi nhớ giảm chứ không loại hết khả năng lưu nhầm bí mật. Mật khẩu bạn bảo nhớ được lưu không mã hoá, và được gửi tới model khi mở ghi chú đó. Điều nghe được có thể sai hoặc do người khác cố tình viết ra, nên chỉ được coi là lời của người đó.
- Chỉ đọc tin chữ, chưa nhận ảnh, file, ghi âm.
