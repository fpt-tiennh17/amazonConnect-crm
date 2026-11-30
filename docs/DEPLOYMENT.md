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

## 3. Thêm người dùng vào tenant

Vào Keycloak admin console, chọn realm **crm**, mục **Users**, rồi:
1. Tạo user, đặt mật khẩu tạm.
2. **Groups**: thêm vào `/tenants/<slug>`.
3. **Role mapping**: gán `agent`, `supervisor`, `qa` hoặc `tenant_admin`.

Tenant mới cần có bản ghi trong bảng `tenants` và group cùng tên trong Keycloak. API quản lý tenant sẽ có ở bản sau.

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

```bash
docker compose exec -T postgres pg_dumpall -U postgres | gzip > backup-$(date +%F).sql.gz
```

Cần backup cả database `crm` và `keycloak` (lệnh trên đã gồm cả hai), cùng file `deploy/.env`.

## 6. Chạy thử trên máy dev (WSL2 + Docker)

```bash
cd deploy
cp .env.example .env
# CRM_PUBLIC_URL=http://localhost:8088  CRM_SITE_ADDRESS=:80  CRM_HTTP_PORT=8088  CRM_HTTPS_PORT=8443
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Sau đó mở `http://localhost:8088`.

Lưu ý: Amazon Connect CCP (P1) bắt buộc origin HTTPS. Khi phát triển P1 cần một domain thật có chứng chỉ, hoặc dùng `https://localhost` với chứng chỉ tin cậy, và thêm origin đó vào *Approved origins* của instance.
