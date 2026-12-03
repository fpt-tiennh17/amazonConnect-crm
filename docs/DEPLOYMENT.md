# Triển khai lên VPS / Private cloud

## 1. Yêu cầu

| Thành phần | Tối thiểu (P0–P1) | Khuyến nghị (production) |
|---|---|---|
| CPU / RAM | 2 vCPU / 4 GB | 4 vCPU / 8 GB |
| Ổ đĩa | 40 GB SSD | 100 GB SSD, backup hằng ngày |
| OS | Ubuntu 22.04/24.04, RHEL 9 | |
| Phần mềm | Docker Engine 24+ với Compose v2 | |
| Mạng vào | 80, 443 (Caddy) | Chỉ 443, cùng 80 cho Let's Encrypt HTTP-01 |
| Mạng ra | `ghcr.io`, `*.amazonaws.com`, `*.my.connect.aws`, Let's Encrypt | |
| DNS | Bản ghi A `crm.<domain>` trỏ về VPS | |

## 2. Cài lần đầu

```bash
sudo mkdir -p /opt/amazonconnect-crm && sudo chown "$USER" /opt/amazonconnect-crm
git clone https://github.com/fpt-tiennh17/amazonConnect-crm.git /opt/amazonconnect-crm
cd /opt/amazonconnect-crm/deploy
cp .env.example .env && chmod 600 .env
# Sửa .env: CRM_PUBLIC_URL, CRM_SITE_ADDRESS và mọi mật khẩu "change-me"

# Image trên GHCR ở chế độ private: đăng nhập bằng PAT có quyền read:packages
echo "<PAT>" | docker login ghcr.io -u <github-user> --password-stdin

docker compose pull
docker compose up -d
docker compose ps
```

Mở `https://crm.<domain>` rồi đăng nhập bằng `admin` và `CRM_BOOTSTRAP_ADMIN_PASSWORD`. Keycloak sẽ bắt đổi mật khẩu ngay lần đầu.

> Realm Keycloak chỉ được import **một lần** khi database còn trống. Sau đó mọi thay đổi người dùng, vai trò hay client đều làm trong admin console tại `https://crm.<domain>/auth/admin`. Console này chỉ truy cập được từ các dải IP trong `ADMIN_ALLOWED_CIDRS`.

## 3. Người dùng và tenant

Từ P4, quản lý ngay trong CRM:
- **Người dùng** (menu *Người dùng*, vai trò `tenant_admin`): tạo tài khoản, gán vai trò, khóa/mở khóa, đặt lại mật khẩu. Mật khẩu tạm hiện một lần; người dùng phải đổi khi đăng nhập.
- **Tenant** (menu *Tenant*, vai trò `platform_admin`): tạo tenant kèm quản trị viên đầu tiên, tạm ngưng/kích hoạt.

CRM dùng service account `crm-admin` của Keycloak. Cần đặt `CRM_KEYCLOAK_ADMIN_SECRET` trong `deploy/.env` (sinh bằng `openssl rand -base64 32 | tr -d '/+='`).
- **Cài mới:** client được tạo từ `realm-crm.json` ở lần khởi động đầu.
- **Hệ thống cài trước P4:** sau khi thêm biến, chạy một lần:

```bash
docker compose up -d keycloak api
docker compose exec keycloak sh /opt/keycloak/data/import/setup-admin-client.sh
```

Vẫn có thể làm thủ công trong Keycloak admin console (realm **crm** → Users → Groups `/tenants/<slug>` → Role mapping).

## 4. CI/CD (GitHub Actions)

Workflow `.github/workflows/release.yml` build ba image `amazonconnect-crm-{api,worker,web}` và đẩy lên GHCR mỗi khi push lên `main`. Có hai cách deploy, chọn bằng biến repository `DEPLOY_MODE`:

| `DEPLOY_MODE` | Khi nào dùng | Cần cấu hình |
|---|---|---|
| `ssh` | GitHub Actions SSH được vào VPS | Secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, tùy chọn `VPS_SSH_PORT` |
| `self-hosted` | VPS nằm sau firewall, chỉ có mạng ra | Cài [self-hosted runner](https://docs.github.com/actions/hosting-your-own-runners) trên VPS, gắn label `crm-vps`, user runner thuộc group `docker` |
| *(không đặt)* | Chỉ build image | — |

Tùy chọn: biến `DEPLOY_PATH` (mặc định `/opt/amazonconnect-crm`). Nên bật **Required reviewers** cho environment `production` để mỗi lần deploy cần người duyệt.

Mỗi lần deploy dùng tag image bằng commit SHA. Muốn rollback thì chạy:

```bash
cd /opt/amazonconnect-crm/deploy
CRM_IMAGE_TAG=<sha-cũ> docker compose up -d
```

## 5. Backup

Container `backup` tự chạy `pg_dump` cho `crm` và `keycloak` mỗi ngày lúc `BACKUP_HOUR_UTC` (mặc định 19:00 UTC = 02:00 giờ Việt Nam) vào `BACKUP_DIR` (mặc định `deploy/backups/`), giữ `BACKUP_RETENTION_DAYS` ngày. Lần đầu khởi động sẽ sao lưu ngay. Kết quả hiện trên trang **Hệ thống**.

```bash
docker compose exec backup sh /scripts/backup.sh now      # sao lưu ngay
```

**Bắt buộc:** đồng bộ `BACKUP_DIR` ra ngoài VPS (rclone/rsync/S3) và cất `deploy/.env` ở nơi an toàn: bản sao lưu trên cùng ổ đĩa không bảo vệ được khi mất máy chủ.

Khôi phục (xóa và tạo lại hai database từ một bản sao lưu):

```bash
docker compose stop api worker keycloak
docker compose run --rm --entrypoint /bin/sh backup /scripts/restore.sh            # liệt kê các bản
docker compose run --rm --entrypoint /bin/sh backup /scripts/restore.sh 20261201-190000
docker compose start keycloak api worker
```

Nên diễn tập khôi phục định kỳ trên một máy khác.

## 5a. Thông báo qua email

Đặt `SMTP_URL` (ví dụ `smtp://user:pass@smtp.example.com:587`) và `SMTP_FROM` để worker gửi email cho thông báo (giao case, case sắp trễ/trễ SLA, chiến dịch tự dừng). Tenant admin bật/tắt email trên trang **Hệ thống**. Không có SMTP thì chỉ có thông báo trong app.

## 5b. Kết nối Zalo Official Account

1. Đặt `CRM_DATA_KEY` trong `deploy/.env` (một lần, giữ cố định; mất khóa thì phải kết nối lại OA), rồi `docker compose up -d api worker`.
2. Trên developers.zalo.me: tạo ứng dụng, liên kết với OA, bật quyền gửi tin tư vấn và lấy thông tin người dùng.
3. Trong CRM, **Kênh nhắn tin → Thêm OA**: nhập OA ID, App ID, App secret key, OA secret key.
4. Mở dòng của OA, chép **Callback URL** vào cấu hình đăng nhập của ứng dụng Zalo và **Webhook URL** vào cấu hình Webhook (chọn sự kiện `user_send_*`, `oa_send_text`, `follow`, `unfollow`).
5. Bấm **Kết nối Zalo OA** và đồng ý cấp quyền. Trạng thái chuyển "Hoạt động"; worker tự làm mới token.
6. Nhắn thử từ một tài khoản Zalo tới OA: tin hiện trong menu **Zalo**.

## 5c. Kết nối Facebook Messenger

1. Ứng dụng Meta (developers.facebook.com) loại Business, thêm sản phẩm Messenger, liên kết trang, xin quyền `pages_messaging`; tạo **Page access token** dài hạn.
2. CRM → **Kênh nhắn tin → Facebook Messenger → Thêm trang**: Page ID, App ID, App secret, Page access token.
3. Mở dòng của trang, chép **Callback URL** và **Verify token** vào Webhooks của ứng dụng (đối tượng Page), đăng ký sự kiện `messages`, `message_echoes`; đăng ký ứng dụng cho trang.
4. Nhắn thử tới trang: tin hiện trong menu **Messenger**.

## 5d. Tuân thủ quảng cáo

- **Chiến dịch → DNC → Đồng ý quảng cáo**: bật "Chỉ gọi quảng cáo cho số đã đồng ý" nếu đơn vị áp dụng; nhập danh sách đồng ý đã thu thập.
- **DNC quốc gia**: tải tệp mới nhất định kỳ (ví dụ hằng tuần) và đồng bộ.

## 5e. Kiểm tra trước khi đưa vào sử dụng

1. Trang **Amazon Connect** → **Kiểm tra kết nối** cho từng instance: mọi mục phải *Đạt* (hoặc *Bỏ qua* với lý do hợp lý).
2. Trang **Hệ thống**: mọi thành phần xanh, có bản sao lưu đầu tiên.
3. Trang **Nhật ký kiểm toán** → **Kiểm tra toàn vẹn**: lưu mã đầu chuỗi ra ngoài định kỳ.
4. Gọi thử vào/ra, tạo Task, gửi SMS tới số nội bộ (những mục kiểm tra tự động không làm được).

## 6. Chạy thử trên máy dev (WSL2 + Docker)

```bash
cd deploy
cp .env.example .env
# CRM_PUBLIC_URL=http://localhost:8088  CRM_SITE_ADDRESS=:80  CRM_HTTP_PORT=8088  CRM_HTTPS_PORT=8443
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Sau đó mở `http://localhost:8088`.

Lưu ý: Amazon Connect CCP (P1) bắt buộc origin HTTPS. Khi phát triển P1 cần một domain thật có chứng chỉ, hoặc dùng `https://localhost` với chứng chỉ tin cậy, và thêm origin đó vào *Approved origins* của instance.
