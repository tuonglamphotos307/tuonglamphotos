# DriveDock

Phần mềm desktop để **tải xuống / tải lên Google Drive**, ý tưởng giống Air Explorer nhưng tập trung vào việc chuyển file nhanh và không phải trông chừng.

**Cách dùng nhanh nhất:** dán link Google Drive vào thanh trên cùng (hoặc `Ctrl+L`, hoặc dán ở bất kỳ đâu trong app), xem trước tên và dung lượng, chọn thư mục lưu rồi bấm **Tải xuống**.

![Tab Tải xuống từ link](build/screenshot.png)

Giao diện chỉ có **hai tab**, giống DriveFlow và Air Explorer:

- **Tải xuống từ link**: dán link là tải. Không cần đăng nhập, không cần cài đặt gì.
- **Tải lên & quản lý Drive**: hai khung (máy tính ⇄ Google Drive) và hàng đợi, kéo thả hoặc bấm mũi tên ở giữa. Tab này mới cần kết nối tài khoản Google.

![Tab Explorer](build/screenshot-explorer.png)

Các thứ ít dùng (Cài đặt, Lịch tự động, Đồng bộ thư mục, giao diện sáng/tối, chẩn đoán) nằm gọn trong nút **Tuỳ chọn**.

## Tính năng

- **Dán link, chọn file, tải**: file, **thư mục công khai** (cả thư mục con) và Google Docs/Sheets/Slides chia sẻ công khai đều tải được mà **không cần tài khoản hay API key**. Dán link xong, app hiện cây thư mục để anh **tick chọn file hoặc thư mục con** muốn tải (mặc định chọn hết), rồi mới tải. Nhiều link thì mỗi link là một cây. Muốn bỏ bước chọn thì bật "Dán link là tải ngay" trong Cài đặt (không khuyên dùng). Google có thể chỉ cho xem 50 mục đầu của thư mục công khai; app báo khi gặp đúng 50.
- **Hàng đợi tự chạy tuần tự**: link 1 tải xong thì tự sang link 2, không phải bấm gì. Mặc định 3 file chạy cùng lúc (chỉnh được). Đóng app giữa chừng thì lần sau mở lại tự tải tiếp (có thể tắt trong Cài đặt).
- **Tăng tốc**: file từ 16 MB trở lên được tải bằng nhiều kết nối song song (mặc định 4, chỉnh 1–8), cả với link công khai lẫn khi đã kết nối tài khoản; nếu Google không cho tải theo đoạn thì tự quay về một luồng. Tải lên thì chạy nhiều file song song và gửi theo từng phần lớn (8–128 MB); một file đơn lẻ chỉ gửi tuần tự được vì Google quy định như vậy.
- **Bắt clipboard**: bật công tắc trên màn hình chính, từ đó link Google Drive nào anh copy ở bất cứ đâu (trình duyệt, Zalo…) sẽ làm app bật lên với danh sách để anh chọn file (hoặc tải ngay nếu anh đã bật "tải ngay").
- **Tải bằng link**: file, thư mục (tải cả cây thư mục con), link Docs/Sheets/Slides, link có `resourcekey`, dán nhiều link cùng lúc. Link được kiểm tra trước để anh thấy tên và dung lượng trước khi tải.
- **Không cần đăng nhập với file công khai**: file "Bất kỳ ai có link" tải được ngay, kể cả file lớn có cảnh báo "không quét được virus". Thư mục công khai cần đăng nhập hoặc một API key.
- **Hai khung, kéo thả**: bên trái là máy tính, bên phải là Google Drive (Drive của tôi, Được chia sẻ, Bộ nhớ dùng chung). Kéo từ khung này sang khung kia để tải lên / tải xuống, kéo thẳng vào một thư mục, hoặc kéo file từ Explorer vào khung Drive.
- **Hàng đợi bền bỉ**:
  - chạy song song nhiều file (1–8, chỉnh trong Cài đặt);
  - tạm dừng / tiếp tục / huỷ từng file hoặc tất cả;
  - **tải tiếp từ chỗ bị ngắt**: tải xuống dùng file tạm `.drivedock-part` và HTTP Range; tải lên dùng phiên resumable của Google, nên mất mạng hay tắt app đều không phải làm lại từ đầu;
  - tự thử lại khi mất mạng hoặc khi Google giới hạn tốc độ (backoff tăng dần);
  - hàng đợi được lưu lại, có tuỳ chọn *Tự tiếp tục khi mở app*.
- **Tăng tốc đa kết nối**: file từ 16 MB trở lên được chia thành nhiều đoạn và tải song song (mặc định 4 kết nối mỗi file, chỉnh được 1–8). Kết nối nào xong sớm sẽ tự nhận nửa phần còn lại của đoạn chậm nhất, nên không có kết nối nào ngồi chờ. Vị trí từng đoạn được lưu lại, nên vẫn tải tiếp được sau khi mất mạng hay tắt app. Nếu máy chủ không hỗ trợ tải theo đoạn thì app tự chuyển về một luồng.
- **Đồng bộ thư mục an toàn**: bấm nút đồng bộ ở cột giữa để so sánh thư mục đang mở ở hai khung. App liệt kê file thiếu ở mỗi bên và file khác nhau, anh xem trước rồi mới chạy. Chỉ copy phần thiếu, **không bao giờ xoá**. File khác nhau chỉ bị thay khi anh tick chọn (bản mới hơn thắng, bản Drive cũ vẫn còn trong lịch sử phiên bản). Google Docs/Sheets/Slides và shortcut được bỏ qua.
- **Lịch tự động** (mục *Lịch tự động* ở thanh bên): hẹn giờ **tải link** hoặc **đồng bộ thư mục** hằng ngày, vài ngày trong tuần, cách N phút/giờ, hoặc một lần. Đồng bộ theo lịch có thể chỉ tải lên (sao lưu), chỉ tải về, hoặc hai chiều, và không bao giờ xoá file. Mỗi lịch hiện lần chạy tiếp theo và kết quả lần trước, có nút *Chạy ngay*. Lịch chạy khi DriveDock đang chạy (kể cả khi thu vào khay, xem *Chạy nền* bên dưới); nếu lỡ giờ vì đã tắt hẳn app thì lịch chạy bù một lần ngay khi mở lại.
- **Chạy nền** (Cài đặt → *Chạy nền*, hoặc bấm *Bật chạy nền* ngay trong hộp thoại Lịch): đóng cửa sổ thì DriveDock thu vào khay hệ thống thay vì thoát, nên lịch và hàng đợi vẫn chạy. Biểu tượng ở khay hiện tốc độ khi đang tải, bấm vào để mở lại, chuột phải để tạm dừng/tiếp tục hoặc *Thoát hẳn*. Có thể cho DriveDock tự mở ẩn khi đăng nhập máy (chỉ hoạt động với bản đã cài đặt, không phải khi chạy bằng `npm start`). Mặc định tắt.
- **Thông báo hệ điều hành**: khi một đợt tải/tải lên kết thúc, DriveDock báo một lần ("12 file đã tải về · 1,4 GB", kèm số file lỗi nếu có), và báo riêng khi một lịch tự động bị lỗi. Chỉ hiện khi cửa sổ không đang được xem; bấm vào thông báo để mở app. Tắt được trong Cài đặt.
- **Khung giờ chạy hàng đợi** (Cài đặt): chỉ truyền file trong khoảng giờ anh chọn, ví dụ 23:00–06:00 để dùng mạng ban đêm. Ngoài khung giờ, file đang chạy được tạm dừng và giữ nguyên tiến độ, sáng ra tự chạy tiếp.
- **Giới hạn tốc độ** tải xuống và tải lên riêng biệt, áp dụng tức thì cho các file đang chạy.
- **Tìm trong toàn bộ Drive**: gõ vào ô tìm kiếm của khung Drive để lọc nhanh thư mục đang mở, rồi nhấn **Enter** để tìm theo tên trên cả Drive của tôi, Được chia sẻ và Bộ nhớ dùng chung. Chuột phải một kết quả để *Mở thư mục chứa*. Kết quả tải xuống được như bình thường. Lưu ý: Drive khớp theo từ và tiền tố của tên, không bỏ dấu tiếng Việt như bộ lọc cục bộ.
- **Kiểm tra MD5** sau khi tải xuống, phát hiện được file hỏng.
- **Google Docs / Sheets / Slides** được xuất sang Office (hoặc PDF / OpenDocument), kể cả file lớn quá giới hạn của API export.
- **Xử lý trùng tên**: tự đổi tên (`ảnh (1).jpg`), bỏ qua, hoặc ghi đè (trên Drive thì tạo phiên bản mới, không tạo file trùng).
- Giữ nguyên ngày sửa của file, xử lý tên file có ký tự Windows không cho phép.
- Tìm kiếm không dấu trong thư mục ("tieu chi" khớp "TIÊU CHÍ"), sắp xếp theo tên / ngày / dung lượng, chọn nhiều file bằng Ctrl/Shift, menu chuột phải, phím tắt.
- Token đăng nhập được mã hoá bằng kho khoá của hệ điều hành (DPAPI trên Windows).

## Cài đặt và chạy

### Cách 1: file .exe chạy thẳng (khuyên dùng)

Bấm đúp **`DriveDock-Portable-x.y.z.exe`**, không cần cài gì thêm (không cần Node.js). Lần đầu mở hơi chậm vài giây vì app tự giải nén. Cài đặt, hàng đợi và lịch được lưu ở `%APPDATA%\DriveDock` nên mở lại vẫn còn.

Windows có thể hiện cảnh báo xanh **"Windows protected your PC"** vì file chưa có chữ ký số: bấm **More info → Run anyway**. Nếu để file ở chỗ khác sau khi bật "tự mở khi đăng nhập máy", hãy mở lại app một lần để nó ghi nhớ vị trí mới.

### Cách 2: chạy từ mã nguồn trên Windows (không cần GitHub)

1. Cài [Node.js](https://nodejs.org) bản **LTS** (bấm Next cho đến hết).
2. Giải nén file zip mã nguồn ra một thư mục bất kỳ.
3. Bấm đúp **`Chay-DriveDock.bat`**. Lần đầu mất vài phút để tải thành phần cần thiết và một gói Electron khoảng 100 MB. Từ lần sau mở ngay. Giữ cửa sổ đen mở trong lúc dùng app; nếu có lỗi, nó hiện ngay ở đó.

### Cách 3: chạy từ mã nguồn bằng dòng lệnh

Cần [Node.js 20+](https://nodejs.org).

```bash
npm install
npm start
```

Tự build file cài đặt: `npm run dist:win` (kết quả nằm trong thư mục `dist/`).

## Tạo file .exe trên máy Windows

Bấm đúp **`Build-exe-Windows.bat`** (cần Node.js). Sau vài phút, thư mục `dist` có **`DriveDock-Setup-x.y.z.exe`** (cài đặt, có shortcut) và **`DriveDock-Portable-x.y.z.exe`** (chạy thẳng). Hoặc gõ `npm run dist:win`. Không cần quyền admin, không cần Wine.

## Dành cho người phát hành: bỏ bước thiết lập Google cho người dùng

Mỗi ứng dụng muốn vào Drive của người dùng đều cần một "OAuth client" của Google. Nếu để người dùng tự tạo thì rất mệt. Cách gọn: **người phát hành tạo một client duy nhất, điền vào `src/main/oauth-client.js`** (hai dòng `clientId`, `clientSecret`) rồi build. Từ đó người dùng chỉ bấm **Kết nối Google**, trình duyệt của họ (Chrome, Firefox, Edge…) mở trang xin phép của Google, bấm Cho phép là xong.

Lưu ý về Google: khi app ở chế độ *Testing*, chỉ các email trong danh sách *Test users* (tối đa 100) đăng nhập được và phiên hết hạn sau 7 ngày. Chuyển sang *In production* thì hết hạn chế đó, nhưng Google sẽ hiện cảnh báo "ứng dụng chưa xác minh" cho đến khi app qua xét duyệt. Quyền đọc/ghi toàn bộ Drive thuộc nhóm "restricted" nên việc xét duyệt đầy đủ (cần cho app phát hành rộng rãi) mất thời gian và có thể tốn phí đánh giá bảo mật.

## Kết nối Google Drive (làm một lần, khi app chưa có client dựng sẵn)

DriveDock dùng OAuth Client của chính anh (miễn phí), nên hạn mức API là của riêng anh và không đi qua máy chủ trung gian nào.

1. Mở [Google Cloud Console](https://console.cloud.google.com/projectcreate) và tạo một project.
2. Bật [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com).
3. Vào [Google Auth Platform](https://console.cloud.google.com/auth/overview), chọn *External*, rồi thêm email của anh vào **Test users**.
   Khi app còn ở chế độ *Testing*, Google bắt đăng nhập lại sau 7 ngày. Bấm **Publish app** (không cần xác minh nếu chỉ anh dùng) để không bị như vậy.
4. Vào [Clients](https://console.cloud.google.com/auth/clients), bấm **Create client**, chọn loại **Desktop app**, rồi tải file JSON về.
5. Trong DriveDock: **Cài đặt**, bấm **Nhập từ credentials.json**, **Lưu**, rồi **Kết nối Google Drive**. Trình duyệt sẽ mở ra để anh đăng nhập.

Muốn tải thư mục công khai mà không đăng nhập thì tạo thêm một **API key** (Credentials → Create credentials → API key) và dán vào Cài đặt.

## Báo lỗi

Mở **Cài đặt → Sao chép thông tin chẩn đoán** rồi dán vào tin nhắn. Báo cáo gồm phiên bản, hệ điều hành, cài đặt, trạng thái hàng đợi/lịch và các lỗi gần đây. Báo cáo **không chứa** Client ID/Secret, API key, token đăng nhập, và đường dẫn thư mục người dùng được rút gọn.

## Phím tắt

| Phím | Tác dụng |
| --- | --- |
| `Ctrl+L` / dán link | Đưa con trỏ vào thanh dán link |
| `Enter` / nhấp đúp | Mở thư mục / file |
| `Backspace` | Lên thư mục cha |
| `F5` | Làm mới |
| `F2` | Đổi tên |
| `Delete` | Xoá (vào Thùng rác / thùng rác Drive) |
| `Ctrl+A` | Chọn tất cả |
| Gõ chữ bất kỳ | Tìm trong thư mục |

## Cấu trúc mã nguồn

```
src/main/        tiến trình chính (Node)
  main.js        cửa sổ, IPC
  auth.js        OAuth 2.0 loopback + PKCE, lưu token mã hoá
  drive.js       client Drive REST v3: liệt kê, tải, export, resumable upload, retry
  transfers.js   logic tải xuống / tải lên từng file và thư mục
  segmented.js   tải một file lớn bằng nhiều kết nối
  schedule.js    lịch tự động và khung giờ
  notify.js      nội dung thông báo khi xong một đợt
  diagnostics.js báo cáo chẩn đoán (đã lọc bí mật)
  sync.js        so sánh hai thư mục để đồng bộ
  throttle.js    giới hạn tốc độ
  queue.js       hàng đợi: song song, tạm dừng, thử lại, lưu trạng thái
  links.js       nhận diện mọi dạng link Google Drive
  local.js       duyệt ổ đĩa trên máy
src/preload.js   cầu nối an toàn giữa giao diện và tiến trình chính
src/renderer/    giao diện (HTML/CSS/JS thuần, không cần build)
test/            test (node --test)
```

Chạy test: `npm test`.
