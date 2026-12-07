# 接口_网关 token 与门户 SSO（gotray 源码事实）

> 源码位置：`E:\分析数据\aTrust\gotray`。只记录当前源码里真实存在的接口与参数，
> 不掺入推测；凡来自网页 JS（非本仓库源码）的，单独标注来源。
> 探针数据采集于 2026-11-19。

---

## 一、三条互不相同的"登录/取 token"通道

| 通道 | 宿主 | 凭据形态 | 用途 | 源码位置 |
|---|---|---|---|---|
| **A. 门户网关** | `http://gateway.jxbw.com` | 账号密码 → `token` | 拿门户会话 token，供 SSO 与 APIKEY 管理 | `internal/trayapp/gateway.go` |
| **B. 本地接收器** | `http://127.0.0.1:57321` | `X-Hook-Token` | 给浏览器油猴脚本下发 SSO 链接 | `internal/trayapp/hook.go` |
| **C. aTrust VPN** | `https://vpn.jxbw.com` | 钉钉扫码 / 账号密码 + 验证码 | 建隧道访问内网（与 A/B 无耦合） | `internal/atrustvpn/tunnel.go`（基于 zju-connect 的 `client/atrust`） |

A 与 C 是两套独立认证：A 管门户门户会话，C 管内网隧道。B 只是 A 的本地代理出口。

---

## 二、通道 A：门户网关接口全表

配置默认值见 `internal/config/defaults.go` §`[gateway]`，基址 `http://gateway.jxbw.com`。

| 方法 | 路径 | 入参 | 返回 | 说明 |
|---|---|---|---|---|
| POST | `/login` | form: `username`/`password`/`vcode` | `{code:0,data:{token,user:{id,name}}}` | **取 token 的入口**（`gatewayLogin`） |
| GET | `/validToken` | 头 `Authorization-Token` + 签名头 | `{code:0,data:{id,name,username}}` | token 三态校验（`verifyToken`） |
| GET | `/getUserAuthData` | 同上 | `{code:0,data:{user,btnNamesMap,menuNamesMap,roleNames,mngDepts}}` | 取身份与权限，见 sso.html |
| GET | `/portal/siteShowController/activeList` | 无 | HTML/JSON | 健康探针，`activelist_path` |
| POST | `/logout` | form: `token` + `refreshToken`(固定 `default-value`) | JSON 或纯文本「退出成功」 | 注销服务端会话 |
| POST | `/portal/aiNewApiKey/queryUserApiKey` | form: `userId` | `{code:0,data:{token,ip}}` | 查 APIKEY 绑定 IP |
| POST | `/portal/aiNewApiKey/updateUserApiKeyIp` | form: `userId` | `{code:0,msg}` | 更新绑定 IP（IP 由服务端按来源取） |
| GET | `/portal/homePageController/validateUserDataFull` | — | — | 用户数据校验，`validate_path` |
| GET | `/heartbeat` | — | — | 心跳 |

### 2.1 鉴权头与签名（关键，缺一即被拒）

- 身份头：`Authorization-Token: <token>`（配置键 `token_header`）
- 签名头：`nonce`（8 位随机数字）、`timestamp`（毫秒）、`signature`
- 算法：`signature = md5(apiPath + nonce + timestamp)`

源码：`signHeaders()`（`gateway.go:44`）。注释明确：缺签名时 `/validToken` 返回 `code=2001「缺少签名参数」`，
若不加区分会被误判为 token 失效（记为缺陷 F4，已有回归测试 `gateway_verifytoken_test.go`）。

### 2.2 登录响应有两种形态（`gatewayLogin`，`gateway.go:151`）

1. 直接 `{code:0,data:{token,user}}`
2. 返回相对路径串（如 `geren\oa_login.json`），需再 GET 一次才拿到 JSON

判定规则：非 JSON、含 `.json` 或 `\/`、无空格 → 视为路径。
`code≠0` 时**必须报错**，不能把响应体当路径 GET。

### 2.3 token 复用策略（`ensureGatewayToken`，`gateway.go:459`）

顺序：`cfg[tokens.<env>_token]` → `state.gateway.token` → 真正登录。
`env` 分 `intranet`/`extranet` 两槽位（是否连 VPN），校验时**跨槽位**依次试。

三态语义必须保留：`True` 有效 / `False` 确定失效 / `nil` 不确定（网络异常时**不登录**，
因为网关是单点登录，重登会踢掉用户浏览器里的会话）。

`token_ttl_seconds = 1800`，`gatewayLoginMaxAttempts = 1`（用户 2026-11-06 裁决：3→1，避免切网时卡 63s）。

---

## 三、通道 B：本地接收器（`hook.go`）

绑定 `127.0.0.1:57321`（`[proxy] hook_port`），三层防护：仅回环、`X-Hook-Token` 校验、body ≤16KB + 字段白名单。

| 方法 | 路径 | 头 | 返回 |
|---|---|---|---|
| GET | `/jxbw/token?redirect=<url>` | `X-Hook-Token` | `{ok:true,url:"<sso链接>",env,src}` |
| POST | `/ikuuu/cookie` | `X-Hook-Token` | 回传代理站点 Cookie |
| GET | `/ikuuu/ping` | 免校验 | `{ok:true,app,routes}`（探活） |

`handleToken`（`hook.go:415`）实际做的事：取网关 token → 拼
`http://www.jxbw.com/sso.html?token=<tok>&redirectUrl=<percent-encoded>`（`buildSSOURL`）。

安全约束（源码注释明确）：
- `redirectUrl` 只认 `jxbw.com` 及其子域，否则拒绝（防开放重定向）
- 日志里 token 打码（`truncate(tok,8)+"…"`）
- 无网关路径（未连 VPN、非内网）时直接拒绝，返回「当前无网关路径，请手动登录」

---

## 四、门户 SSO 页的真实机制（来源：`http://www.jxbw.com/sso.html` 的 JS，非本仓库源码）

这是理解"能否用 token 登进别的系统"的关键，**与直觉不同**：

1. 从 URL 读 `token` 与 `redirectUrl`，写入 `localStorage`
2. `GET gateway.jxbw.com/validToken`（带 `Authorization-Token` + 同上签名头）校验
3. `GET gateway.jxbw.com/getUserAuthData` 取 `user`/`btnNamesMap`/`menuNamesMap`/`roleNames`/`mngDepts`
4. **把 `userInfo.passwd` 覆盖为 `token`**，注释原文：
   > 单点登录改为通过用户的token去找到用户账户密码，从而登录进内部系统
5. 用 `window.top.postMessage(info, '<目标域>')` 把 `{token,refreshToken,authIds,routerAuth,userInfo,mngDepts}` 投递给父窗口
6. 若带 `redirectUrl`，再 `window.location.href = redirectUrl`

**三条硬结论**：

- **不种任何 Cookie**：跨域登录态靠目标系统自己接 `postMessage` 后用 token 去换账号；
- **目标域是硬编码白名单**，共 23 个：`wlog / pjconf / uc / we / map / cmmiweb / einvoice / dataservice /
  bwpm / salary / bwproject / bwsale / fms / ams / nsms / wehr / prodmng / activityms / contractmng /
  ecpassis / purchase`（+ `w.vpn`、`devmng.vpn`、`devmng` 三个）；
- **`bug.jxbw.com` 不在白名单内**，`zentao` 字样全文零命中。

> 注意：这只约束 **postMessage 路线**。禅道走的是另一条 "`cid` + `getUserPassword` 换账密" 的路，
> 不依赖此白名单——**它实际可以免登录**，见第六节（已实测）。

---

## 五、通道 C：aTrust VPN 侧接口

库：`github.com/mythologyli/zju-connect/client/atrust`（`go.mod` 以 replace 内置源码）。

| 接口 | 用途 | 位置 |
|---|---|---|
| `GET /passport/v1/public/authConfig` | 探测登录方式（`authServerInfoList`） | `loginmethods.go:24` |
| `auth.PasswordLogin{...}` | 密码登录，内部用服务端 RSA 公钥加密口令 | `tunnel.go:817` |
| `auth.DingTalkLogin{...}` | 钉钉扫码登录 | `tunnel.go:823` |
| `Session.GetAuthInfoList()` | 取 `(authType, loginDomain)` 二元组 | `loginmethods.go:86` |

登录入口是 `(authType, loginDomain)` **二元组**，本单位公布 `dingtalk` / `booway`(AD 域) / `local`；
填错直接报 `auth type/login domain combination not found`。验证码有五类：
`click`/`text`/`sms`/`totp`/`radius`（`captcha.go`）。

---

## 六、对"禅道免登录"的判定（**2026-11-19 17:40 实测修正**）

> ⚠️ **本节推翻了本文件初版（17:20）的错误结论**。初版据"PowerShell 抓到 203 字节跳转壳"判定
> 「禅道未接入统一认证」，属**观测层缺失**：`user-login.html` 自身带 JS 强制跳门户，
> 不执行 JS 的客户端永远看不到真实去向。以浏览器实测为准。

### 6.1 真实链路（四条接口，已跑通）

```
① GET  http://127.0.0.1:57321/jxbw/token?redirect=<禅道URL>   (头 X-Hook-Token)
   → {ok:true, url:"http://www.jxbw.com/sso.html?token=<网关token>&redirectUrl=..."}
   （等价做法：POST gateway.jxbw.com/login 直接换 token）

② 浏览器/会话访问该 sso 链接 → 落到 bug.jxbw.com → 无 session → user-login.html
   user-login.html 的 JS：无 `cid` 参数时 window.location.replace 到
   www.jxbw.com/portal/#/login/intologin?redirect=<禅道user-login>&logintype=unified

③ 关键接口（禅道登录页 JS 调用，无需签名头）：
   POST http://gateway.jxbw.com/getUserPassword
   form: token=<网关token>, appName=禅道缺陷
   → {"code":0,"data":"<DES-ECB-PKCS7 base64 密文>"}

④ 解密：key 为硬编码字符串 "abc4a18c-31C3-4729-9A30-4104abe8536a"，
   CryptoJS.DES 实际只取前 8 字节 "abc4a18c"；明文形如
   `<前缀>------<账号>&&&&&&<密码>`

⑤ POST http://bug.jxbw.com/zentao/user-login.html
   form: account/password/keepLogin/referer → 得 zentaosid → 全部页面可读
```

### 6.2 实测结果（纯 HTTP，零浏览器）

| 步骤 | 结果 |
|---|---|
| `/jxbw/token` | `ok=true src=config`，token 长 50 |
| `getUserPassword` | `code=0`，返回 48 字节密文 |
| DES 解密 | 成功，账号 `L***UE`，密码长度 10 |
| 禅道登录 | HTTP 200，会话建立 |
| 缺陷列表（productID=1048） | HTTP 200，**1,013,618 字节**，页面内 **28 个 bug id** |
| 缺陷详情 `bug-view-999769` | HTTP 200，标题「11月13日版本，工程信息提取完成后不能正常创建工程」 |

复现脚本：`E:\分析数据\aTrust\gotray\temp\zentao_nologin.ps1`（纯 ASCII，PS5 兼容）。

### 6.3 两条 SSO 路线必须分清

| 路线 | 判定目标域 | 目标系统要做什么 | 覆盖 |
|---|---|---|---|
| **postMessage 投递** | 硬编码白名单 23 域 | 自己收 message、用 token 换身份 | 禅道**不在**名单 |
| **cid + getUserPassword** | 任意系统的登录页 | 登录页带 `cid` 参数并调网关换账密 | **禅道走这条** |

初版只看了第一条路线，漏掉了第二条。

### 6.4 安全提示（重要）

`getUserPassword` 把用户的**明文业务密码**下发到前端，DES 密钥硬编码在公开 JS 里——
加密等同混淆，**任何拿到网关 token 的人都能换取该用户在禅道等系统的账号密码**。
这是网关侧的设计缺陷，建议向统一认证管理员反馈：改为一次性票据 + 服务端校验，
不要下发可逆的长期口令。
