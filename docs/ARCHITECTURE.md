# amazonConnect-crm — Kiến trúc đề xuất

> Trạng thái: **v0.8** (2026-12-03). P0 (mục 10), P1 – Agent Desktop (mục 11), P2 – Case, Ghi âm, Dashboard (mục 12), P3 – Outbound Campaign, Omnichannel (mục 13) P4 – Sẵn sàng vận hành (mục 14) P5 – Báo cáo, QA, Zalo OA (mục 15) và P6 – Tuân thủ, Tri thức, ZNS, Messenger (mục 16) đã dựng.
> Định vị: CRM mã nguồn mở, thương mại hóa được, tập trung **Bán lẻ** và **Tài chính – Ngân hàng**, tích hợp sẵn **Amazon Connect**, triển khai trên **VPS / Private cloud**.

---

## 1. Nguyên tắc thiết kế

| Nguyên tắc | Ý nghĩa thực tế |
|---|---|
| **Private-cloud first** | CRM chạy hoàn toàn trên VPS của khách hàng. Kết nối tới AWS là **chiều ra** (outbound HTTPS). Không bắt buộc mở cổng vào từ AWS. |
| **Connect Adapter** | Mọi lời gọi tới Amazon Connect đi qua một lớp adapter. Lõi CRM không phụ thuộc trực tiếp vào AWS SDK, nên sau này có thể thêm adapter cho tổng đài khác. |
| **Modular monolith** | Một backend chia module theo nhóm chức năng, triển khai đơn giản trên 1–3 VPS. Khi tải lớn thì tách dần thành service. |
| **Multi-tenant ngay từ đầu** | Mọi bảng đều có `tenant_id`, cấu hình Connect instance theo từng tenant. Đây là nền cho SaaS hoặc bán cho nhiều đơn vị. |
| **Bảo mật chuẩn ngân hàng** | RBAC/ABAC, audit log bất biến, che dữ liệu nhạy cảm (masking), mã hóa khi lưu trữ, đáp ứng Nghị định 13/2023 về bảo vệ dữ liệu cá nhân, sẵn sàng cho PCI-DSS. |
| **Open-core** | Lõi mã nguồn mở. Các module doanh nghiệp (ví dụ outbound dự đoán, QA, báo cáo nâng cao) có thể đóng gói thương mại riêng. |

---

## 2. Stack đề xuất

| Lớp | Công nghệ | Lý do |
|---|---|---|
| Frontend | **React + TypeScript + Vite**, Ant Design | `amazon-connect-streams` và `amazon-connect-chatjs` là thư viện JS chính thức của AWS |
| Backend API | **NestJS (TypeScript)** | Chia module rõ ràng, có DI, guard RBAC; dùng AWS SDK v3 cho JS; chung ngôn ngữ với frontend |
| Worker | NestJS standalone + **BullMQ** | Đọc Kinesis, chạy dialer outbound, xử lý job nền |
| CSDL | **PostgreSQL 16** | Tìm kiếm số điện thoại/hồ sơ, JSONB cho thuộc tính tùy biến, dễ dùng Row-Level Security cho multi-tenant |
| Cache / Queue / Pub-sub | **Redis 7** | Hàng đợi BullMQ, adapter Socket.IO, cache tra cứu Screen Pop |
| Realtime | **Socket.IO** (WebSocket) | Đẩy dashboard và sự kiện cuộc gọi tới trình duyệt |
| Identity / SSO | **Keycloak** | OIDC cho CRM, **SAML 2.0 IdP cho Amazon Connect**, liên kết AD/LDAP của ngân hàng |
| Reverse proxy | **Caddy** | HTTPS tự động. CCP bắt buộc chạy trên origin HTTPS đã khai báo |
| Đóng gói | **Docker + Docker Compose**, GitHub Actions, GHCR | Như phương án đã chọn |
| Repo | Monorepo **pnpm + Turborepo** | Chia sẻ type và SDK giữa web, api và worker |

---

## 3. Kiến trúc tổng thể

```mermaid
flowchart LR
  subgraph Browser["Trình duyệt Agent / Supervisor"]
    WEB["CRM Web (React)"]
    CCP["Embedded CCP<br/>amazon-connect-streams"]
    WEB --- CCP
  end

  subgraph VPS["VPS / Private cloud (Docker Compose)"]
    CADDY["Caddy (HTTPS)"]
    API["API (NestJS)"]
    WORKER["Worker<br/>Kinesis consumer, Dialer"]
    KC["Keycloak (SSO)"]
    PG[("PostgreSQL")]
    RD[("Redis")]
    CADDY --> API & KC
    API --> PG & RD
    WORKER --> PG & RD
  end

  subgraph AWS["AWS — Amazon Connect"]
    AC["Connect Instance"]
    KIN["Kinesis Data Streams<br/>CTR + Agent Events"]
    S3["S3 Recordings (KMS)"]
    AC --> KIN
    AC --> S3
  end

  WEB -->|HTTPS| CADDY
  CCP -->|WebRTC / HTTPS| AC
  KC -.->|SAML 2.0| AC
  API -->|AWS SDK v3| AC & S3
  WORKER -->|StartOutboundVoiceContact| AC
  WORKER -->|Pull| KIN
```

**Luồng dữ liệu chính:** VPS chủ động kéo dữ liệu từ Kinesis và gọi API của Connect. Phía AWS không cần gọi vào VPS, nên VPS có thể nằm sau firewall và chỉ mở chiều ra.

---

## 4. Thiết kế từng nhóm chức năng

| # | Nhóm chức năng | Cơ chế tích hợp Amazon Connect | Phần CRM xây dựng |
|---|---|---|---|
| 1 | **SSO** | Keycloak làm **SAML IdP** cho Connect instance (Identity management = SAML 2.0). CCP dùng `loginUrl` trỏ tới IdP-initiated SAML với RelayState `https://<region>.console.aws.amazon.com/connect/federate/<instance-id>` | CRM đăng nhập qua OIDC với cùng Keycloak, nên **một tài khoản** dùng cho cả CRM và CCP. Ánh xạ user CRM với Connect user |
| 2 | **Embedded CCP** | `connect.core.initCCP()` trong iframe, origin CRM được thêm vào *Approved origins* | Panel softphone thu gọn được. Đồng bộ trạng thái agent (Available, Offline, ACW) với CRM |
| 3 | **Screen Pop** | `contact.onConnecting` đọc ANI và contact attributes (ví dụ `customerId`, `intent` do Contact Flow hoặc IVR gán) | API `/lookup?phone=` chuẩn hóa số theo E.164 và dùng cache Redis. Mở Customer 360 hoặc form tạo khách mới. Hỗ trợ trường hợp một số điện thoại ứng với nhiều hồ sơ |
| 4 | **Click-to-Call** | `agent.connect(connect.Endpoint.byPhoneNumber(n), {queueARN})` từ CCP. Dự phòng bằng API `StartOutboundVoiceContact` | Nút gọi trên mọi trường số điện thoại. Kiểm tra danh sách DNC và khung giờ được phép gọi trước khi quay số |
| 5 | **Call History** | **CTR (Contact Trace Records)** đẩy qua Kinesis, worker ghi vào bảng `interactions`. Sự kiện realtime từ Streams để hiển thị ngay | Timeline tương tác theo khách hàng, có lọc và tìm kiếm |
| 6 | **Customer 360** | Tùy chọn đồng bộ với **Amazon Connect Customer Profiles** | Hồ sơ, sản phẩm/tài khoản (theo ngành), timeline đa kênh, case đang mở, chiến dịch. Field tùy biến lưu bằng JSONB |
| 7 | **Call Disposition** | Ghi ngược kết quả bằng `UpdateContactAttributes` hoặc `UpdateContact`. Agent phải chọn disposition trong ACW trước khi `Available` | Danh mục disposition nhiều cấp theo tenant hoặc campaign, có trường bắt buộc |
| 8 | **Case Management** | Tùy chọn đồng bộ **Amazon Connect Cases**. Có thể tạo **Task** để chuyển case giữa các nhóm | Module case riêng của CRM: SLA, phân công, trạng thái, escalation, liên kết nhiều interaction |
| 9 | **Recording Integration** | Bản ghi trên S3 (KMS) lấy theo `contactId` trong CTR | API kiểm tra quyền (RBAC theo queue, team, case), cấp **presigned URL ngắn hạn** hoặc stream qua proxy, ghi **audit log** mỗi lượt nghe hoặc tải |
| 10 | **Real-time Dashboard** | `GetCurrentMetricData`, `GetCurrentUserData`, `GetMetricDataV2` (polling 5–15 giây) và **Agent Event Stream** qua Kinesis | Worker tổng hợp số liệu, đẩy qua Socket.IO. Màn hình supervisor gồm trạng thái agent, hàng chờ, SLA và cảnh báo ngưỡng |
| 11 | **Outbound Campaign** | **Dialer tự xây** (đã chốt): worker gọi `StartOutboundVoiceContact`, điều tốc bằng BullMQ theo số agent rảnh (progressive). Không phụ thuộc Amazon Connect Outbound Campaigns | Import danh sách, phân đoạn, lịch gọi, DNC, giới hạn số lần gọi lại, báo cáo kết quả theo disposition. Tuân thủ Nghị định 91/2020 về chống cuộc gọi rác |
| 12 | **Omnichannel** | **Voice** (CCP), **Chat** (`amazon-connect-chatjs`, `StartChatContact`), **Task** (`StartTaskContact`), **Email** (kênh Email của Connect), **SMS** (AWS End User Messaging) | Inbox hợp nhất, mọi kênh đổ vào cùng timeline. Kiến trúc channel adapter để thêm **Zalo OA** hoặc **Facebook Messenger** cho thị trường Việt Nam |

---

## 5. Mô hình dữ liệu cốt lõi (rút gọn)

```
tenants ─┬─ connect_instances (region, instance_arn, kinesis streams, s3 bucket)
         ├─ users (keycloak_sub, connect_user_id, roles)
         ├─ customers ── customer_identifiers (phone E.164, email, CIF, CCCD hash)
         ├─ interactions (contact_id, channel, direction, queue, agent, timestamps, disposition_id, recording_key)
         ├─ dispositions (tree)
         ├─ cases ── case_events
         ├─ campaigns ── campaign_contacts ── campaign_attempts
         ├─ dnc_list
         └─ audit_logs (append-only)
```

Ghi chú bảo mật: CCCD và số tài khoản chỉ lưu dạng **hash hoặc mã hóa cột**. Khi hiển thị thì mask theo quyền.

---

## 6. Cấu trúc monorepo dự kiến

```
amazonConnect-crm/
├─ apps/
│  ├─ web/            # React + Streams + ChatJS
│  ├─ api/            # NestJS — modules: auth, customers, interactions, cases, recordings, dashboard, campaigns, channels
│  └─ worker/         # Kinesis consumer, dialer, scheduled jobs
├─ packages/
│  ├─ connect-adapter/  # Bọc AWS SDK v3 (Connect, S3, Campaigns) và Streams helpers
│  ├─ shared/           # DTO, types, constants
│  └─ ui/               # Component dùng chung
├─ deploy/
│  ├─ docker-compose.yml
│  ├─ Caddyfile
│  └─ keycloak/realm-export.json
├─ .github/workflows/   # build → GHCR → deploy VPS
└─ docs/
```

---

## 7. Lộ trình phát hành

| Phase | Phạm vi | Mục tiêu |
|---|---|---|
| **P0 — Nền tảng** | Monorepo, Docker Compose, CI/CD, Keycloak, multi-tenant, RBAC, audit log | Chạy được trên VPS |
| **P1 — Agent Desktop (MVP)** | SSO, Embedded CCP, Screen Pop, Click-to-Call, Call History, Customer 360, Disposition | Agent làm việc hằng ngày được |
| **P2 — Vận hành** | Case Management, Recording Integration, Real-time Dashboard | Supervisor và QA dùng được |
| **P3 — Mở rộng** | Outbound Campaign, Omnichannel (Chat, Task, Email, SMS, Zalo) | Sẵn sàng bán thương mại |
| **P4 — Sẵn sàng vận hành** | Kiểm tra kết nối AWS, audit chống sửa, SLA giờ làm việc, thông báo, quản trị người dùng/tenant, sao lưu, giám sát | Đưa lên production |
| **P5 — Nghiệp vụ** | Báo cáo/phân tích, QA + Contact Lens, Zalo OA | Mở rộng giá trị |
| **P6 — Tuân thủ và kênh** | Đồng ý nhận quảng cáo, DNC quốc gia, knowledge base, Zalo ZNS, Facebook Messenger | Bán cho ngân hàng/bán lẻ |

---

## 8. Yêu cầu phía AWS (checklist)

- [ ] Connect instance: bật **SAML 2.0**, thêm origin CRM vào *Approved origins*
- [ ] Bật **Contact Trace Records** và **Agent Events** ra Kinesis Data Streams
- [ ] S3 bucket ghi âm có mã hóa KMS
- [ ] IAM user hoặc role cho CRM với **quyền tối thiểu** (Connect read/update contact, `StartOutboundVoiceContact`, Kinesis read, S3 GetObject theo prefix)
- [ ] (Tùy chọn) Customer Profiles, Cases, Email, SMS

## 9. Quyết định đã chốt (2026-11-30)

| Chủ đề | Quyết định |
|---|---|
| Giấy phép | **AGPL-3.0-or-later** (file `LICENSE`). Bên thứ ba chạy bản sửa đổi dưới dạng dịch vụ phải công bố mã nguồn; bản thương mại hoặc module doanh nghiệp cấp theo giấy phép riêng (dual licensing) |
| Outbound | **Tự xây dialer** trong worker |
| Air-gapped | **Không cần**. VPS private cloud có Internet chiều ra (GHCR, AWS, Let's Encrypt) |
| Core banking / POS | **Không tích hợp ở P1**. Để lại điểm mở rộng qua Customer 360 |

## 10. P0 đã triển khai

| Hạng mục | Vị trí | Ghi chú |
|---|---|---|
| Monorepo pnpm + Turborepo | `package.json`, `turbo.json` | `apps/api`, `apps/worker`, `apps/web`, `packages/shared` |
| SSO | `deploy/keycloak/realm-crm.json`, `apps/web/src/auth.ts`, `apps/api/src/auth/` | OIDC + PKCE, chính sách mật khẩu, chống brute-force, bắt đổi mật khẩu lần đầu |
| Multi-tenant | `apps/api/migrations/0001_init.sql`, `apps/api/src/db/tenant-db.service.ts` | Tenant = Keycloak group `/tenants/<slug>`. **Postgres RLS** (FORCE) theo `app.tenant_id`, app chạy bằng role không phải superuser |
| RBAC | `packages/shared/src/roles.ts` | 5 vai trò, phân quyền chi tiết, mặc định mọi route phải đăng nhập |
| Audit log | `apps/api/src/audit/` | Tự ghi mọi request thay đổi dữ liệu (kể cả request thất bại). DB trigger chặn UPDATE, DELETE, TRUNCATE |
| Cấu hình Amazon Connect theo tenant | `apps/api/src/connect-instances/` | Kiểm tra ARN, region, CCP URL phải thuộc `*.my.connect.aws` hoặc `*.awsapps.com` |
| Worker | `apps/worker/` | BullMQ + Redis, heartbeat, health endpoint |
| Đóng gói | `apps/*/Dockerfile`, `deploy/docker-compose.yml`, `deploy/Caddyfile` | Image chạy non-root; chỉ Caddy mở cổng; admin console Keycloak giới hạn theo IP |
| CI/CD | `.github/workflows/` | CI: build, typecheck, test, build Docker. Release: GHCR rồi deploy qua SSH hoặc self-hosted runner |

## 11. P1 – Agent Desktop đã triển khai

| Tính năng | Cách làm | Vị trí |
|---|---|---|
| **Embedded CCP** | Streams `initCCP` trong dock bên phải, `loginPopup` + `loginUrl` (SAML) | `apps/web/src/softphone/ccp.ts`, `SoftphoneDock.tsx` |
| **SSO CCP** | Keycloak làm SAML IdP cho Amazon Connect | `docs/SSO-AMAZON-CONNECT.md` |
| **Screen Pop** | `onConnecting` báo `POST /interactions/events`. Ưu tiên attribute `crmCustomerId` do Contact Flow gán, sau đó tra số E.164. Một kết quả thì mở Customer 360, không có thì mở form tạo mới, nhiều kết quả thì cho agent chọn | `interactions.service.ts` |
| **Click-to-Call** | `agent.connect(Endpoint.byPhoneNumber)`. Nút gọi tự khóa khi đang có cuộc gọi | `components/CallButton.tsx` |
| **Call History** | (1) Sự kiện từ CCP của agent; (2) **CTR từ Kinesis** do worker đọc, ghi đè dữ liệu thời gian, hàng chờ, ghi âm nhưng giữ khách hàng và disposition agent đã nhập | `apps/worker/src/ctr-consumer.ts` |
| **Customer 360** | Hồ sơ, nhiều số điện thoại, mã CIF, phân khúc, timeline tương tác. Mỗi lần mở hồ sơ ghi audit `customer.view` | `pages/Customer360Page.tsx` |
| **Call Disposition** | Danh mục theo tenant (8 mặc định), có loại bắt buộc ghi chú. Phải chọn kết quả mới được "Hoàn tất ACW" (`contact.clear()`) | `dispositions/`, `SoftphoneDock.tsx` |
| **Giả lập cuộc gọi** | `CRM_ENABLE_CCP_SIMULATOR=true` để demo hoặc đào tạo khi chưa có instance. Contact `sim-…` được gắn cờ `simulated` | `SoftphoneContext.tsx` |

Số điện thoại lưu chuẩn **E.164**, chuẩn hóa theo `tenants.default_country` (mặc định `VN`) bằng libphonenumber.

**Hạn chế đã biết của P1:**
- Chỉ dùng instance Amazon Connect **đầu tiên** của tenant cho softphone.
- Agent vẫn có thể bấm "Clear contact" trong iframe CCP để thoát ACW mà không qua CRM. Muốn chặn hoàn toàn thì cần ẩn CCP (custom CCP) hoặc dùng ACW timeout trong routing profile.
- Kiểm tra DNC và khung giờ gọi ra sẽ làm cùng Outbound Campaign (P3).
- Luồng CCP thật, SSO SAML và đọc Kinesis **chưa được kiểm chứng với AWS thật**. Câu SQL upsert CTR và toàn bộ luồng agent đã kiểm tra qua simulator và dữ liệu CTR tổng hợp.

**Hạn chế đã biết của P0:**
- Ghi audit diễn ra sau khi request xong. Nếu ghi lỗi thì chỉ log ở mức error, không rollback thao tác. Hash-chain chống sửa ở mức file **chưa làm** (dự kiến cùng đợt hardening bảo mật).
- Chỉ có tenant khởi tạo (`CRM_BOOTSTRAP_TENANT_SLUG`). API tạo và quản lý tenant cho `platform_admin` chưa có.
- Người dùng và vai trò hiện quản lý trực tiếp trong Keycloak admin console.

## 12. P2 – Case, Ghi âm, Dashboard đã triển khai

| Tính năng | Cách làm | Vị trí |
|---|---|---|
| **Case Management** | Case đánh số theo tenant (`CASE-000123`), gắn khách hàng và nhiều cuộc gọi. Trạng thái Mới → Đang xử lý → Chờ phản hồi → Đã giải quyết → Đã đóng. Diễn biến (ghi chú nội bộ, đổi trạng thái/ưu tiên/người xử lý) chỉ được ghi thêm, trigger chặn sửa. Tạo case ngay từ cuộc gọi trong softphone dock hoặc từ Customer 360 | `apps/api/src/cases/`, `pages/Case*.tsx` |
| **SLA** | Hạn phản hồi đầu và hạn giải quyết theo mức ưu tiên, cấu hình theo tenant (`/admin/sla`). Đổi ưu tiên thì tính lại hạn từ lúc tạo. Case tạo trong cuộc gọi coi như đã phản hồi | `case_sla_policies`, `slaState()` trong `packages/shared` |
| **Phân quyền case** | Agent sửa được case của mình, case chưa giao hoặc case mình tạo; nhận/trả case của chính mình; ghi chú được trên mọi case chưa đóng. Giám sát viên (`case:supervise`) giao cho người khác, mở lại case đã đóng, sửa SLA. Giải quyết/đóng case bắt buộc ghi chú xử lý | `cases.service.ts` |
| **Recording Integration** | Ghi âm ở nguyên bucket S3 của Amazon Connect. Người có `recording:listen` xin một vé (HMAC, 30 phút, gắn tenant + cuộc gọi + người nghe), mỗi lần xin vé ghi audit `recording.access`. API stream file từ S3, hỗ trợ `Range` để tua. Bucket không bao giờ lộ ra trình duyệt | `apps/api/src/recordings/` |
| **Real-time Dashboard** | Tự làm mới mỗi 10 giây. Số liệu cuộc gọi hôm nay theo múi giờ tenant, biểu đồ theo giờ, case trễ/sắp trễ SLA, bảng agent (trạng thái CCP báo về mỗi 45 giây, cuộc gọi hiện tại, số cuộc đã xử lý) và hàng chờ Amazon Connect | `apps/api/src/dashboard/`, `pages/DashboardPage.tsx` |
| **Số liệu hàng chờ** | Worker gọi `ListQueues` + `GetCurrentMetricData` mỗi 15 giây cho mọi instance, lưu ảnh chụp mới nhất. Lỗi AWS hiện ngay trên dashboard | `apps/worker/src/queue-metrics.ts` |

**Quyền IAM cần thêm cho P2:**
- API: `s3:GetObject` trên bucket ghi âm; `kms:Decrypt` nếu bucket mã hóa bằng KMS.
- Worker: `connect:ListQueues`, `connect:GetCurrentMetricData` trên instance.
- Nhiều bản sao API: đặt `CRM_RECORDING_TICKET_SECRET` giống nhau cho mọi bản sao.

**Hạn chế đã biết của P2:**
- SLA tính theo giờ lịch 24/7: chưa có lịch làm việc, ngày nghỉ, hay tạm dừng SLA khi "Chờ phản hồi".
- Chưa có thông báo (email/chat) khi case sắp trễ hoặc được giao. Dashboard là nơi duy nhất thấy cảnh báo.
- Trạng thái agent lấy từ CCP nhúng trong CRM. Agent dùng CCP ngoài CRM không hiện trên bảng agent (số liệu hàng chờ từ Connect thì vẫn đủ). Agent event stream (Kinesis) chưa dùng.
- Dashboard làm mới bằng polling, chưa dùng WebSocket/SSE.
- Ghi âm mới kiểm chứng với một server giả lập S3 (đúng giao thức GET + Range, không kiểm chữ ký). `GetCurrentMetricData` mới kiểm chứng đường lỗi (AWS từ chối khóa giả) và phần chuyển đổi dữ liệu bằng unit test, chưa chạy với instance thật.
- Chưa có Contact Lens (phiên âm, cảm xúc) và chưa có màn hình chấm điểm QA.

## 13. P3 – Outbound Campaign, Omnichannel đã triển khai

| Tính năng | Cách làm | Vị trí |
|---|---|---|
| **Chiến dịch gọi ra** | Hai mục đích: *quảng cáo* (áp Nghị định 91/2020) và *chăm sóc / nhắc nợ / thông báo*. Hai cách quay số: *xem trước* (agent lấy khách, đọc dữ liệu, bấm Gọi qua CCP) và *tự động – progressive*. Danh sách gọi nhập từ CSV (cột `phone` bắt buộc, các cột khác hiện cho agent) hoặc theo phân khúc khách hàng. Kịch bản hiện trong softphone | `apps/api/src/campaigns/`, `pages/Campaign*.tsx` |
| **Dialer tự xây** | Worker chạy mỗi 2 giây: số cuộc cần gọi = số agent rảnh trong queue (`GetCurrentMetricData`) × hệ số (1–3) − số cuộc đang gọi. Chọn khách bằng `FOR UPDATE SKIP LOCKED` (chạy nhiều worker vẫn an toàn), gọi `StartOutboundVoiceContact` với `ClientToken` = id lượt gọi (không gọi trùng khi retry) và thuộc tính `crmCampaignId`, `crmAttemptId` để CRM hiện thông tin chiến dịch. Theo dõi cuộc gọi bằng `DescribeContact` (không phụ thuộc Kinesis). Lỗi cấu hình/IAM thì tự tạm dừng chiến dịch và hiện lỗi | `apps/worker/src/dialer.ts` |
| **Gọi lại** | Không nghe máy, máy bận, lỗi, khách gác máy khi chờ: tự xếp gọi lại sau khoảng chờ. Agent chọn kết quả nằm trong "kết quả cần gọi lại" thì được hẹn giờ gọi lại cụ thể. Hết số lần gọi tối đa thì dừng | `nextContactState()` trong `packages/shared` |
| **Tuân thủ** | Chiến dịch quảng cáo: chỉ gọi 08:00–17:00 (kiểm ở form, API và dialer), mỗi số tối đa 1 cuộc quảng cáo / 24 giờ trên mọi chiến dịch của tenant. Danh sách DNC theo tenant áp cho mọi chiến dịch; agent chọn "Yêu cầu không gọi lại" thì số tự vào DNC | `dnc_numbers`, `pages/DncPage.tsx` |
| **Omnichannel trong softphone** | Agent xử lý đồng thời một cuộc gọi và nhiều chat, SMS, email, Task (chuyển qua lại bằng tab). Screen pop theo số điện thoại hoặc email; Task tạo cho case mở thẳng case; cuộc gọi chiến dịch mở khách của chiến dịch. SMS của Amazon Connect (chat subtype `connect:SMS`) được ghi là kênh SMS | `softphone/`, `interactions.service.ts`, `worker/src/ctr.ts` |
| **Gửi SMS** | Từ Customer 360, qua AWS End User Messaging `SendTextMessage`. Đếm ký tự / số tin (tiếng Việt có dấu 70 ký tự/tin). Tin gửi đi nằm trong lịch sử tương tác | `apps/api/src/channels/` |
| **Tạo Task** | Từ Customer 360 hoặc case: `StartTaskContact` qua contact flow cấu hình trên instance, kèm link về case/khách hàng và thuộc tính `crmCaseId`. Task tự gắn vào case | `apps/api/src/channels/` |

**Cấu hình cần thêm trên instance Amazon Connect (màn hình Amazon Connect của CRM):** contact flow cho Task, số/brandname gửi SMS (End User Messaging). Mỗi chiến dịch tự động cần Queue ID, contact flow gọi ra và số hiển thị.

**Quyền IAM cần thêm cho P3:**
- Worker: `connect:StartOutboundVoiceContact`, `connect:DescribeContact` (cùng `connect:GetCurrentMetricData` đã có).
- API: `connect:StartTaskContact`; `sms-voice:SendTextMessage` trên origination identity.

**Hạn chế đã biết của P3:**
- Chưa có predictive dialer và nhận diện máy trả lời tự động (AMD). Hệ số >1 có thể làm khách phải chờ agent.
- Khung giờ quảng cáo và giới hạn 24 giờ được hệ thống áp dụng; việc có **sự đồng ý nhận quảng cáo** của khách và đối chiếu **DNC quốc gia** (đăng ký qua 5656) là trách nhiệm của đơn vị – danh sách DNC quốc gia cần nhập định kỳ vào CRM. Cần pháp chế rà soát lại nếu Nghị định 91/2020 được thay thế.
- Agent làm chiến dịch xem trước qua CCP: CCP không gắn được thuộc tính vào cuộc gọi do agent bấm, nên CRM ghép cuộc gọi với lượt gọi theo thứ tự (cuộc gọi ra kế tiếp của agent).
- Chưa gửi email từ CRM (agent trả lời email trong CCP), chưa có Zalo OA / Facebook Messenger.
- Dialer, SMS và Task mới kiểm chứng với chế độ giả lập; `StartOutboundVoiceContact`, `DescribeContact`, `StartTaskContact`, `SendTextMessage` chưa chạy với tài khoản AWS thật.

## 14. P4 – Sẵn sàng vận hành đã triển khai

| Tính năng | Cách làm | Vị trí |
|---|---|---|
| **Kiểm tra kết nối AWS** | Nút "Kiểm tra kết nối" trên mỗi instance (màn Amazon Connect). API gọi thử các lệnh chỉ đọc bằng chính credentials của máy chủ: `sts:GetCallerIdentity`, `connect:DescribeInstance`, `ListQueues`, `GetCurrentMetricData`, `kinesis:DescribeStreamSummary`, `s3:GetObject` (1 byte của một ghi âm có sẵn). Lỗi được dịch ra quyền IAM còn thiếu, credentials sai/hết hạn hoặc tài nguyên không tồn tại. Gọi ra, Task, SMS không thử tự động (sẽ phát sinh liên hệ/tin nhắn thật) | `connect-instances/connectivity.service.ts`, `components/ConnectivityCheck.tsx` |
| **Audit log chống sửa** | Trigger `BEFORE INSERT` gán số thứ tự và băm SHA-256 (nội dung + băm bản ghi trước) theo chuỗi riêng của từng tenant; đầu chuỗi lưu ở `audit_chain_heads` (khóa dòng để nối tuần tự). `GET /audit-logs/verify` tính lại toàn chuỗi, báo bản ghi đầu tiên bị sửa, bị xóa hoặc sai liên kết, và trả mã đầu chuỗi để lưu ra ngoài (phát hiện việc cắt đuôi). Bản ghi cũ được nối chuỗi khi migrate | `migrations/0005`, `audit.service.ts` |
| **SLA theo giờ làm việc** | Cấu hình theo tenant: 24/7 hoặc giờ làm việc (nhiều ca mỗi ngày, ngày lễ), theo múi giờ tenant. Tùy chọn **tạm dừng** hạn giải quyết khi case "Chờ phản hồi": thời gian chờ (tính theo cùng lịch) được cộng vào hạn khi case chạy lại. Case đang tạm dừng không tính là trễ trên dashboard và bộ lọc "quá hạn" | `addBusinessMinutes()` trong `packages/shared/src/ops.ts`, `cases.service.ts`, `components/SlaCalendarCard.tsx` |
| **Thông báo** | Bảng `notifications` (RLS). API tạo thông báo khi giao case (trong cùng transaction). Worker mỗi phút đánh dấu và báo case **sắp trễ** (còn < 20% thời hạn, tối đa 1 giờ), **trễ hạn xử lý** (người xử lý + giám sát) và **trễ phản hồi đầu**, mỗi loại một lần cho mỗi case; đổi ưu tiên/chạy lại SLA thì đặt lại. Dialer tự dừng chiến dịch thì báo người tạo và giám sát. Chuông trên thanh trên cùng (polling 30 giây, dừng khi tab ẩn) | `notifications/`, `worker/src/sla-watcher.ts`, `components/NotificationBell.tsx` |
| **Email** | Worker gửi email cho thông báo mới qua SMTP (`SMTP_URL`, nodemailer), kèm link về CRM. Không có SMTP, tenant tắt email hoặc người dùng không có địa chỉ thì đánh dấu `skipped` | `worker/src/mailer.ts` |
| **Quản lý người dùng** | Tenant admin (`user:manage`) xem/tạo người dùng, sửa vai trò, khóa/mở khóa, đặt lại mật khẩu ngay trong CRM. CRM gọi Keycloak Admin API bằng service account `crm-admin` (client credentials). Người dùng của tenant = thành viên nhóm `/tenants/<slug>`. Mật khẩu tạm sinh theo chính sách realm, hiện một lần, bắt đổi khi đăng nhập. Khóa tài khoản thì đăng xuất mọi phiên | `admin/admin-users.service.ts`, `pages/UsersPage.tsx` |
| **Quản lý tenant** | Platform admin (`tenant:manage`) tạo tenant (bản ghi CRM + nhóm Keycloak + quản trị viên đầu tiên + danh mục kết quả cuộc gọi và SLA mặc định, tất cả trong một transaction), sửa tên/múi giờ, tạm ngưng/kích hoạt | `admin/platform-tenants.service.ts`, `pages/TenantsPage.tsx` |
| **Sao lưu** | Container `backup` chạy `pg_dump -Fc` hằng ngày cho `crm` và `keycloak` vào `BACKUP_DIR`, kèm `SHA256SUMS`, xóa bản cũ hơn `BACKUP_RETENTION_DAYS`. `restore.sh` kiểm checksum rồi khôi phục | `deploy/backup/` |
| **Giám sát** | Worker ghi tình trạng từng thành phần (worker, dialer, CTR, số liệu hàng chờ, SLA, email) vào `system_components` mỗi 30 giây; container backup ghi kết quả mỗi lần chạy. Trang **Hệ thống** (`system:view`) hiện DB, migration, từng thành phần và cảnh báo khi một thành phần ngừng cập nhật. Log container xoay vòng (5 × 20 MB) | `admin/system.controller.ts`, `worker/src/components.ts`, `pages/SystemPage.tsx` |

**Quyền mới:** `user:manage` và `system:view` cho `tenant_admin`; `tenant:manage` (đã có) chỉ `platform_admin`.

**Keycloak:** client `crm-admin` (confidential, service account) với các vai trò `realm-management`: `manage-users`, `view-users`, `query-users`, `query-groups`, `view-realm`. Bản cài mới có sẵn từ `realm-crm.json`. Bản cài trước P4 chạy `deploy/keycloak/setup-admin-client.sh` một lần (xem DEPLOYMENT.md).

**Quyền IAM thêm cho kiểm tra kết nối (API):** `connect:DescribeInstance`, `connect:ListQueues`, `connect:GetCurrentMetricData`, `kinesis:DescribeStreamSummary`. `sts:GetCallerIdentity` không cần quyền.

**Hạn chế đã biết của P4:**
- Vai trò Keycloak là vai trò cấp realm, dùng chung cho mọi tenant mà một tài khoản thuộc về. Trang Người dùng cảnh báo khi tài khoản thuộc nhiều tenant. Service account `crm-admin` có `manage-users` toàn realm; CRM tự giới hạn tenant admin trong nhóm của mình và không cho cấp `platform_admin`.
- Hash-chain phát hiện sửa/xóa/chèn bản ghi, nhưng người có quyền superuser DB vẫn có thể tính lại toàn bộ chuỗi. Cần định kỳ lưu mã đầu chuỗi ra ngoài (email, biên bản, WORM S3) để đối chiếu; việc đẩy tự động chưa làm.
- Sao lưu nằm cùng máy chủ. Cần đồng bộ `BACKUP_DIR` ra nơi khác (rclone/rsync/S3), chưa tích hợp sẵn. Chưa có sao lưu liên tục (WAL/PITR).
- Đổi lịch SLA chỉ áp dụng cho case tạo mới, đổi ưu tiên hoặc chạy lại sau khi chờ khách; hạn của case cũ không tính lại.
- Thông báo dùng polling 30 giây; chưa có WebSocket/SSE (dashboard cũng vậy). Chưa có tùy chọn tắt từng loại thông báo theo người dùng.
- Kiểm tra kết nối chạy bằng credentials của API; nếu worker dùng credentials khác (không phải cấu hình mặc định) thì quyền của worker không được kiểm tra.
- Vẫn chưa chạy với tài khoản AWS thật; toàn bộ P4 đã kiểm tra trên Docker local (Keycloak, Postgres thật; AWS bằng khóa giả).

## 15. P5 – Báo cáo, QA, Zalo OA đã triển khai

| Tính năng | Cách làm | Vị trí |
|---|---|---|
| **Báo cáo** | Menu **Báo cáo** (`report:view`: tenant admin, giám sát, QA). Khoảng ngày theo múi giờ tenant (tối đa 366 ngày), các mốc nhanh. Bốn báo cáo: **Tương tác** (tổng, vào/ra, trả lời/nhỡ, AHT, tỷ lệ ghi kết quả, theo ngày/kênh/giờ, kết quả cuộc gọi, **FCR** = tương tác vào của khách đã biết mà khách không liên hệ lại trong 7 ngày); **Năng suất agent** (đã xử lý, nhỡ, tổng thời gian, AHT, case giải quyết, điểm QA); **Chiến dịch** (danh sách, chờ/hoàn tất/hết lượt/DNC, lượt gọi, tỷ lệ kết nối, phân bố kết quả); **SLA case** (đạt phản hồi đầu, đạt hạn xử lý, thời gian giải quyết theo ưu tiên và phân loại). Xuất **CSV UTF-8 có BOM** (Excel mở đúng tiếng Việt). Dữ liệu giả lập bị loại trừ, trừ khi máy chủ bật chế độ giả lập (môi trường demo) | `apps/api/src/reports/`, `pages/ReportsPage.tsx` |
| **QA – phiếu chấm** | Mục → tiêu chí; mỗi tiêu chí *Đạt/Không* hoặc *thang 1–5*, có trọng số; tiêu chí Đạt/Không có thể là **lỗi nghiêm trọng** (không đạt thì cả phiếu 0 điểm). Điểm quy về 100, "N/A" không tính. Mỗi đánh giá lưu **bản chụp** phiếu nên sửa phiếu không đổi điểm cũ. Tenant có sẵn một phiếu mẫu | `computeQaScore()` trong `packages/shared/src/p5.ts`, `components/QaFormEditor.tsx` |
| **QA – chấm điểm** | Người chấm (`qa:evaluate`) lọc tương tác đã kết thúc theo ngày, chỉ chưa chấm, hoặc **lấy mẫu ngẫu nhiên**; nghe ghi âm và xem Contact Lens ngay trên trang chấm; lưu nháp hoặc gửi. Không tự chấm tương tác của mình. Agent (`qa:self`) nhận thông báo, xem đánh giá của mình, **xác nhận** hoặc **khiếu nại** (bắt buộc lý do); người chấm sửa và gửi lại. Điểm QA vào báo cáo năng suất | `apps/api/src/qa/`, `pages/QaPage.tsx`, `pages/QaEvaluationPage.tsx` |
| **Contact Lens** | Đọc kết quả phân tích sau cuộc gọi trong bucket ghi âm (`Analysis/Voice[/Redacted]/YYYY/MM/DD/<contactId>_analysis_*.json`, cùng gốc với `CallRecordings/`), ưu tiên bản đã che PII. Hiện cảm xúc tổng (agent/khách), thời gian nói, im lặng, ngắt lời, danh mục và phiên âm có cảm xúc từng câu. Kết quả được lưu đệm (`interaction_analyses`); "chưa có" được thử lại sau 10 phút | `qa/contact-lens.service.ts` |
| **Zalo OA – kết nối** | Menu **Kênh nhắn tin** (`channel:manage`). Khai báo OA ID, App ID, App secret, OA secret key; bí mật và token được **mã hóa AES-256-GCM** bằng `CRM_DATA_KEY`. Nút **Kết nối Zalo OA** chạy OAuth v4 + PKCE (callback `/api/zalo/oauth/callback`), hoặc dán refresh token lấy thủ công. Worker làm mới access token trước khi hết hạn (refresh token dùng một lần, khóa dòng để không dùng trùng) | `apps/api/src/zalo/zalo-accounts.service.ts`, `worker/src/zalo-tokens.ts`, `pages/ChannelsPage.tsx` |
| **Zalo OA – webhook** | `POST /api/webhooks/zalo/<token>` (token ngẫu nhiên theo OA). Kiểm chữ ký `X-ZEvent-Signature` = sha256(appId + body gốc + timestamp + OA secret key). Nhận tin văn bản và tệp/ảnh/sticker/vị trí, tin OA gửi từ công cụ của Zalo (để lịch sử đủ), follow/unfollow. Tin trùng (retry) bị bỏ qua theo `msg_id` | `zalo.controller.ts`, `zalo-events.ts` |
| **Zalo OA – hộp thư** | Menu **Zalo** (`channel:send`). Hội thoại = một tương tác kênh `ZALO`, mở từ tin đầu của khách đến khi agent kết thúc; tin mới sau đó mở hội thoại mới. Lọc *Chờ nhận / Của tôi / Đang mở / Đã xong*, đếm tin chưa trả lời, tự làm mới 4 giây. Nhận xử lý, trả lời (chặn sau **7 ngày** từ tin cuối của khách theo chính sách tin tư vấn của Zalo), gắn khách hàng (áp cho mọi hội thoại sau của người dùng Zalo đó), kết thúc kèm kết quả. Tin gửi lỗi vẫn hiện trong hội thoại kèm lỗi. Hội thoại Zalo nằm trong lịch sử tương tác và Customer 360 | `zalo-inbox.service.ts`, `pages/ZaloInboxPage.tsx` |
| **Giả lập** | Khi máy chủ bật `CRM_ENABLE_CCP_SIMULATOR`: tạo **OA giả lập** và nút "Giả lập tin đến" trong hộp thư (không gọi Zalo) | |

**Quyền mới:** `report:view` (tenant admin, giám sát, QA), `qa:evaluate` (tenant admin, giám sát, QA), `qa:self` (agent), `channel:manage` (tenant admin).

**Cấu hình mới:** `CRM_DATA_KEY` (API và worker, cùng giá trị). Ứng dụng Zalo cần: liên kết OA, quyền gửi tin tư vấn và đọc thông tin người dùng, Webhook URL và Callback URL lấy từ trang Kênh nhắn tin.

**Quyền IAM thêm cho Contact Lens (API):** `s3:ListBucket` trên bucket ghi âm (prefix `Analysis/`), cùng `s3:GetObject` (đã có) và `kms:Decrypt` nếu bucket mã hóa.

**Hạn chế đã biết của P5:**
- Báo cáo tính trực tiếp trên bảng giao dịch; với hàng triệu tương tác cần bảng tổng hợp theo ngày (materialized view) hoặc kho dữ liệu riêng.
- FCR là xấp xỉ theo khách hàng đã nhận diện và mọi kênh vào; chưa phân biệt cùng một vấn đề.
- Contact Lens chỉ đọc kết quả **sau cuộc gọi**; phân tích thời gian thực (cảnh báo cho giám sát khi khách bực) chưa làm. Chưa kiểm chứng với tệp Contact Lens thật (mới kiểm tra bằng tệp mẫu theo định dạng tài liệu AWS).
- Zalo: mới gửi **văn bản**; chưa gửi ảnh/tệp, chưa gửi tin ZNS (tin chăm sóc ngoài 7 ngày, cần mẫu được Zalo duyệt). Chưa kiểm chứng với OA thật (đã kiểm tra chữ ký, OAuth/PKCE và định dạng sự kiện bằng unit test theo tài liệu Zalo, luồng hộp thư bằng OA giả lập).
- Đổi `CRM_DATA_KEY` làm mất khả năng giải mã bí mật đã lưu: phải nhập lại và kết nối lại OA.

## 16. P6 – Tuân thủ quảng cáo, Tri thức, ZNS, Messenger đã triển khai

| Tính năng | Cách làm | Vị trí |
|---|---|---|
| **Đồng ý nhận quảng cáo** | Lưu theo **số điện thoại × kênh** (gọi, SMS, Zalo), chỉ ghi thêm (trigger chặn sửa/xóa), kèm bằng chứng (phiếu có chữ ký, cuộc gọi ghi âm, web, SMS, nhập danh sách), ghi chú, người ghi, cuộc gọi liên quan. Trạng thái hiện tại = bản ghi mới nhất (`crm_consent()`). Agent ghi nhận ngay trên Customer 360; quản lý nhập hàng loạt CSV | `apps/api/src/compliance/`, `components/ConsentCard.tsx`, `pages/CompliancePage.tsx` |
| **Chặn quảng cáo** | Quy tắc chung `marketingAllowed()`: DNC luôn chặn; đã rút đồng ý luôn chặn; chưa ghi nhận thì chặn khi tenant bật "Chỉ gọi quảng cáo cho số đã đồng ý". Áp cho chiến dịch **quảng cáo** ở dialer tự động, chế độ xem trước (lấy khách, bấm gọi) — liên hệ bị chuyển sang trạng thái `no_consent`, tự quay lại hàng chờ khi khách đồng ý; cho **SMS** gửi với mục đích "Quảng cáo" (gửi kiểu PROMOTIONAL) và **ZNS** mẫu quảng cáo | `marketingAllowed()` trong `packages/shared/src/p6.ts`, `worker/src/dialer.ts`, `campaigns.service.ts` |
| **DNC quốc gia** | Tải tệp (txt/csv) trên trình duyệt, gửi theo lô 20 000 số. Mỗi lần là một **đồng bộ toàn bộ**: số trong tệp được thêm/giữ, số DNC quốc gia không còn trong tệp bị xóa, DNC do đơn vị tự thêm không bị đụng. Tệp rỗng bị từ chối (tránh xóa sạch). Lịch sử đồng bộ (`dnc_sync_runs`); liên hệ chiến dịch trùng số chuyển sang DNC | `ComplianceService.syncChunk/finishSync` |
| **Knowledge base** | Bài viết (tiêu đề, nội dung Markdown rút gọn, chủ đề, từ khóa; nháp/xuất bản/lưu trữ). Tìm **không dấu** bằng full-text Postgres trên văn bản đã bỏ dấu (không cần extension `unaccent`), tiêu đề và từ khóa được ưu tiên. Agent xem bài, đánh giá hữu ích; người biên tập (`kb:manage`) soạn có xem trước. Panel gợi ý trong **hộp thư** (theo tin cuối của khách) và **softphone** (theo chiến dịch, hoặc tự tìm) | `apps/api/src/kb/`, `pages/KbPage.tsx`, `components/KbPanel.tsx` |
| **Zalo ZNS** | Nút "Gửi ZNS" trên Customer 360: chọn OA, mẫu đã duyệt (lấy từ Zalo, lưu đệm 10 phút), điền tham số có xem trước, gửi tới số điện thoại. Mẫu quảng cáo cần đồng ý Zalo. Tin gửi được ghi thành tương tác kênh ZALO (gửi đi) trong lịch sử khách. OA giả lập có sẵn 3 mẫu demo | `zalo/zns.service.ts`, `components/SendZnsButton.tsx` |
| **Facebook Messenger** | Khai báo trang (Page ID, App secret, Page access token — mã hóa bằng `CRM_DATA_KEY`). Webhook `GET` xác minh `hub.verify_token`, `POST` kiểm `X-Hub-Signature-256` (HMAC-SHA256 trên body gốc), chống trùng theo `mid`, ghi cả tin trang trả lời từ công cụ của Meta. **Cùng hộp thư** với Zalo (component chung theo kênh): nhận, trả lời trong **24 giờ** (Graph API `me/messages`, `messaging_type: RESPONSE`), gắn khách hàng, kết thúc kèm kết quả. Token hết hạn (lỗi 190) đánh dấu trang lỗi | `apps/api/src/messenger/`, `pages/InboxPage.tsx`, `pages/MessengerChannelsPage.tsx` |

**Quyền mới:** `kb:read` (mọi vai trò), `kb:manage` (tenant admin, giám sát, QA). Ghi nhận đồng ý: `customer:manage`; cài đặt, nhập danh sách, DNC quốc gia: `campaign:manage`.

**Cấu hình mới:** `ZALO_BUSINESS_URL`, `FACEBOOK_GRAPH_URL` (mặc định là địa chỉ thật, chỉ đổi khi kiểm thử). Body JSON tối đa 2 MB (lô DNC).

**Hạn chế đã biết của P6:**
- Đồng ý theo số điện thoại; khách đổi số thì phải ghi nhận lại. Chưa có luồng khách **tự** đăng ký/hủy (link trong SMS, cú pháp trả lời "TU CHOI").
- Đồng bộ DNC quốc gia chạy trên trình duyệt người dùng (tệp vài triệu số cần vài phút và giữ tab mở); chưa tự tải từ nguồn của cơ quan quản lý.
- Knowledge base chưa có phân quyền theo nhóm, chưa có phiên bản/lịch sử sửa bài, chưa đính kèm ảnh.
- ZNS: chưa nhận trạng thái đã nhận/đã đọc (webhook `user_received_message`), chưa hiển thị hạn mức còn lại; chưa gửi theo lô.
- Messenger: chưa gửi ảnh/tệp, chưa dùng thẻ `HUMAN_AGENT` (trả lời đến 7 ngày, cần Meta duyệt); chưa có Instagram.
- Chưa kiểm chứng với Zalo ZNS và Meta thật; đã kiểm tra chữ ký, định dạng sự kiện, luồng hộp thư và ZNS bằng unit test và trang/OA giả lập.

