# SSO: đăng nhập Amazon Connect CCP bằng tài khoản CRM (Keycloak SAML)

Mục tiêu là agent chỉ đăng nhập **một lần** vào CRM bằng Keycloak OIDC. Khi đó CCP nhúng trong CRM tự đăng nhập Amazon Connect qua SAML 2.0, với Keycloak đóng vai trò IdP.

> ⚠️ **Identity management** của instance Amazon Connect chỉ chọn được **lúc tạo instance**. Instance tạo với "Store users in Amazon Connect" thì **không đổi sang SAML được**, phải tạo instance mới.

> Tài liệu này mô tả cấu hình theo hướng dẫn SAML của Amazon Connect. Phần này **chưa được kiểm chứng với một instance thật** trong repo. Hãy thử trên instance dev trước.

## Luồng hoạt động

```
Agent ─OIDC─► Keycloak ─► CRM (đã đăng nhập)
CRM khởi tạo CCP ─► loginUrl = Keycloak IdP-initiated SAML
Keycloak (đã có phiên) ─SAML assertion─► AWS sign-in ─► Amazon Connect federate ─► CCP
```

## 1. Keycloak: tạo SAML client cho AWS

Vào Keycloak admin console (`https://<crm>/auth/admin`), chọn realm **crm**, mục **Clients**, rồi **Import client**. Có thể dán metadata `https://signin.aws.amazon.com/static/saml-metadata.xml`, hoặc tạo tay như sau:

| Trường | Giá trị |
|---|---|
| Client type | SAML |
| Client ID | `urn:amazon:webservices` |
| IDP-Initiated SSO URL name | `amazon-connect` |
| IDP-Initiated SSO Relay State | `https://<region>.console.aws.amazon.com/connect/federate/<instance-id>` |
| Valid redirect URIs / Master SAML URL | `https://signin.aws.amazon.com/saml` |
| Name ID format | persistent |
| Sign assertions | ON |

**Mappers** (tab *Client scopes*, mục *Dedicated scope*):

| Mapper | Loại | SAML Attribute Name | Giá trị |
|---|---|---|---|
| Role | Hardcoded attribute | `https://aws.amazon.com/SAML/Attributes/Role` | `arn:aws:iam::<acct>:role/ConnectFederation,arn:aws:iam::<acct>:saml-provider/CrmKeycloak` |
| RoleSessionName | User Property (`username`) | `https://aws.amazon.com/SAML/Attributes/RoleSessionName` | — |
| SessionDuration | Hardcoded attribute | `https://aws.amazon.com/SAML/Attributes/SessionDuration` | `43200` |

`RoleSessionName` **phải trùng với username của user trong Amazon Connect**.

URL đăng nhập dùng cho CRM sẽ có dạng:
```
https://<crm>/auth/realms/crm/protocol/saml/clients/amazon-connect
```

## 2. AWS IAM

1. Vào **IAM**, mục **Identity providers**, chọn **Add provider**, loại **SAML**, đặt tên `CrmKeycloak`. Metadata tải từ:
   `https://<crm>/auth/realms/crm/protocol/saml/descriptor`
2. Tạo **IAM role** `ConnectFederation`:
   - Trusted entity: *SAML 2.0 federation*, provider `CrmKeycloak`, cho phép *programmatic and AWS Management Console access*.
   - Inline policy:
     ```json
     {
       "Version": "2012-10-17",
       "Statement": [{
         "Effect": "Allow",
         "Action": "connect:GetFederationToken",
         "Resource": "arn:aws:connect:<region>:<acct>:instance/<instance-id>/user/${aws:userid}"
       }]
     }
     ```

## 3. Amazon Connect

1. Instance phải dùng **SAML 2.0-based authentication**.
2. **Users**: tạo user với **username trùng** `RoleSessionName` (username trong Keycloak), gán routing profile và security profile (Agent).
3. **Approved origins**: thêm `https://<crm>`.

## 4. CRM

Vào **Amazon Connect** (quản trị tenant), sửa instance:
- **CCP URL**: `https://<alias>.my.connect.aws/ccp-v2`
- **SSO login URL**: `https://<crm>/auth/realms/crm/protocol/saml/clients/amazon-connect`

Agent tải lại trang. CCP mở cửa sổ đăng nhập (`loginPopup`), Keycloak đã có phiên nên cửa sổ tự đóng, và CCP sẵn sàng.

## Xử lý sự cố

| Triệu chứng | Nguyên nhân thường gặp |
|---|---|
| CCP báo "Access denied" hoặc trang trắng | Origin CRM chưa có trong *Approved origins*, hoặc CRM không chạy HTTPS |
| AWS báo "RoleSessionName is invalid" | Mapper RoleSessionName thiếu, hoặc user không có username |
| Đăng nhập AWS console thay vì CCP | Relay State sai, hoặc thiếu `instance-id` |
| "User not found" trong Connect | Username trong Connect không trùng username trong Keycloak |
| Popup bị chặn | Cho phép popup với domain CRM |
