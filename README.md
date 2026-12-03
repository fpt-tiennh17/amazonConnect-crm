# amazonConnect-crm

CRM mã nguồn mở cho contact center, tích hợp sẵn **Amazon Connect**, tập trung vào ngành **bán lẻ** và **tài chính – ngân hàng**, triển khai trên **VPS / private cloud**.

> Trạng thái: **P6 – Tuân thủ quảng cáo, Tri thức, ZNS, Messenger**.
> Lộ trình và thiết kế: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Triển khai: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) · SSO cho CCP: [docs/SSO-AMAZON-CONNECT.md](docs/SSO-AMAZON-CONNECT.md)

## Tính năng theo lộ trình

| Phase | Tính năng |
|---|---|
| **P0** ✅ | Monorepo, Docker Compose, CI/CD, SSO (Keycloak), multi-tenant (Postgres RLS), RBAC, audit log |
| **P1** ✅ | Embedded CCP, Screen Pop, Click-to-Call, Call History (CCP + CTR từ Kinesis), Customer 360, Call Disposition, giả lập cuộc gọi |
| **P2** ✅ | Case Management (SLA, phân quyền, diễn biến), Recording Integration (nghe ghi âm từ S3, có audit), Real-time Dashboard |
| **P3** ✅ | Outbound Campaign (dialer tự xây: xem trước + progressive, DNC, Nghị định 91/2020), Omnichannel (Voice, Chat, SMS, Email, Task trong một softphone; gửi SMS, tạo Task) |
| **P6** ✅ | Đồng ý nhận quảng cáo theo số và kênh (chặn trong dialer, SMS, ZNS), đồng bộ DNC quốc gia, Knowledge base (tìm không dấu, gợi ý trong softphone và hộp thư), Zalo ZNS, Facebook Messenger chung hộp thư |
| **P5** ✅ | Báo cáo (tương tác, năng suất agent, chiến dịch, SLA case; xuất CSV/Excel), QA chấm điểm cuộc gọi (phiếu chấm tùy biến, agent xác nhận/khiếu nại, phiên âm và cảm xúc từ Contact Lens), Zalo Official Account (hộp thư hội thoại, trả lời từ CRM) |
| **P4** ✅ | Sẵn sàng vận hành: kiểm tra kết nối AWS/IAM, audit log chống sửa (hash-chain), SLA theo giờ làm việc + tạm dừng khi chờ khách, thông báo (trong app + email), quản lý người dùng và tenant trong CRM, sao lưu tự động, trang Hệ thống |

## Kiến trúc

```
Trình duyệt ──HTTPS──► Caddy ─┬─ /        → web     (React + Vite, nginx)
                              ├─ /api/*   → api     (NestJS) ──► PostgreSQL (RLS)
                              └─ /auth/*  → keycloak (OIDC / SAML)
                       worker (BullMQ) ──► Redis
```

## Cấu trúc

```
apps/api         NestJS API: auth, RBAC, audit, khách hàng, cuộc gọi, case, ghi âm, dashboard
apps/worker      Job nền: CTR từ Kinesis, số liệu hàng chờ Connect, dialer chiến dịch
apps/web         Giao diện React + Ant Design
packages/shared  Kiểu dữ liệu, vai trò và quyền dùng chung
deploy/          docker-compose, Caddy, Keycloak realm, Postgres init
docs/            Kiến trúc, triển khai
```

## Phát triển

Yêu cầu: Node.js 22+, pnpm 10, Docker (WSL2 trên Windows).

```bash
pnpm install
pnpm build        # build mọi package
pnpm typecheck
pnpm test
```

Chạy cả hệ thống ở máy local:

```bash
cd deploy && cp .env.example .env    # sửa theo hướng dẫn trong file
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Muốn hot-reload giao diện: để stack Docker chạy, rồi `pnpm --filter @crm/web dev` và mở `http://localhost:5173`. Vite sẽ proxy `/api` và `/auth` sang stack. Cần thêm `http://localhost:5173/*` vào *Valid redirect URIs* của client `crm-web` trong Keycloak.

## Bảo mật

- Mọi route API đều phải đăng nhập, trừ `/api/health`.
- Dữ liệu tách theo tenant ở tầng database (Row-Level Security). API kết nối bằng role không phải superuser.
- Audit log chỉ được ghi thêm, trigger chặn mọi thao tác sửa hoặc xóa.
- Thông tin xác thực AWS không lưu trong database. Dùng IAM role hoặc biến môi trường trên VPS.
- Không commit `deploy/.env`.

## Giấy phép

[GNU AGPL-3.0-or-later](LICENSE). Nếu cung cấp phiên bản đã sửa đổi cho người khác dùng qua mạng, bạn phải công bố mã nguồn của phiên bản đó. Giấy phép thương mại riêng cho doanh nghiệp: liên hệ chủ sở hữu dự án.
