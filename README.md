# PilotDeck 懒猫微服适配器

本仓库为已有应用 `cloud.lazycat.app.pilotdeck` 构建 Linux amd64 安装包。上游是 [OpenBMB/PilotDeck](https://github.com/OpenBMB/PilotDeck)。通过共享的 [lazycat-action v1](https://github.com/lazycat-adapter/lazycat-action) 监控上游日期标签，检出对应提交，构建其网关和 Web 界面，并加入旧账户兼容模块。

## 从商店 0.1.0 升级

在原应用上安装更新。请先用微服备份应用数据，保留 `/lzcapp/var/PilotDeck` 整个目录（包括 SQLite 的关联文件、工作区和配置）。恢复备份时应停止服务。旧版和新版使用相同的多实例设置、服务名、域名、数据挂载和会话签名密钥。新版将数据库和运行配置移到同一持久卷的 `.pilotdeck-state/` 子目录，以便上游继续保护私有配置，同时允许文件 API 访问原路径下的用户工作区。

- **已有本地账号**可用原用户名、密码登录。
- **旧懒猫 OIDC 账号**可在原实例的登录表单下选择「使用原懒猫 OIDC 账户登录」。验证成功后可跳过设置密码继续使用原工作区，也可为同一账户创建密码。在新设备上仍可使用旧 OIDC 入口。
- **新实例**首次创建个人账号。使用「记住并创建账号」或「记住并登录」时，微服会按当前懒猫用户保存这组凭据，之后从应用首页重新打开可自动登录。在登录界面选择「清除已记住的账号」可取消。普通登录保留手动选择。主动退出后，当前标签页保留在登录界面。
- 数据库使用原来的用户 ID。仅匹配原签发方和主体标识均一致的活跃账户，用户名或邮箱相同无法触发合并。[身份模块说明](image/identity/README.md) · [数据迁移与备份恢复](image/layout/README.md)

## 网盘和路由

服务使用 `application.upstreams` 转发到 `pilotdeck:3001`。个人工作区、终端、文件桥和 API 都要求微服登录，因此清单未开放匿名路径。文件选择器支持保留本地选择、选择网盘文件、保存 Blob 下载。网盘桥按当前微服域名转发个人文件空间的 GET、HEAD、PUT。浏览器自身接管的 HTTP 下载和目录选择遵循上游原行为。[路由文档](https://developer.lazycat.cloud/getting-started/http-route-backend.html#step-configure-public-path) · [文件选择器文档](https://developer.lazycat.cloud/lazycat-file-picker-auto-intercept.html)

## 更新和验收

仓库继承组织的 `LZC_API_TOKEN`。推送适配代码会先检查版本。默认每天北京时间 11:43 检查更新并在发现新版本后送审。可在 **Actions → Update application for LazyCat → Run workflow** 手动运行，取消勾选 **dry-run** 即正式执行。将仓库变量 `LAZYCAT_AUTO_PUBLISH` 设置为 `false` 可让定时运行只检查。

正式流程用商店 0.1.0 的原始包和固定镜像摘要创建隔离测试环境，先以旧账号创建并写入工作区，再换成候选镜像，在同一个卷中验证本地和 OIDC 登录、设置密码、工作区内容以及重启后的数据。另用空卷测试首次注册。GitHub 托管 Runner 如果收到旧镜像仓库的鉴权拒绝，则改为回放从该商店版本实际生成、已脱敏的小型测试数据，测试中重新生成独立凭据。运行日志标明使用了哪种方式。成功后才将候选镜像暂存并转存到懒猫官方镜像仓库，打包时再次核对镜像摘要和版本。提交后由共享工作流记录状态和发布版本化 LPK。

本机复验已构建镜像可运行 `bash scripts/test-upgrade.sh <镜像名或ID>`。该脚本需要 Docker、curl 和 OpenSSL，自动清理专用测试容器和卷。浏览器回归使用 `playwright-core` 和 Chrome，可运行 `PLAYWRIGHT_CORE=/path/to/playwright-core CHROME=/path/to/chrome node scripts/check-browser.cjs`。测试中只使用临时测试账号和文件。
