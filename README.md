# PilotDeck 懒猫微服适配器

PilotDeck 是一个以WorkSpace（工作舱）为核心设计的开源智能体操作系统，面向通用场景、适用于多任务，是 Agent 时代一个真正的生产力工具。

此仓库为独立应用 `cloud.lazycat.app.pilotdeck1` 构建 Linux amd64 安装包。安装后从应用首页创建个人账号，按上游引导配置模型。首次建号或登录时，表单默认勾选记住账号和密码。成功后，懒猫会在当前微服用户的应用内保存凭据，下次打开首页时自动登录。取消勾选即可仅登录本次会话。[PilotDeck 上游](https://github.com/OpenBMB/PilotDeck)

## 数据和网盘

账号数据库、会话和配置存储于应用自己的 `/lzcapp/var/state`，工作舱文件存储于 `/lzcapp/var/workspaces`。备份和恢复应涵盖两个目录，恢复前请停止服务。

应用入口、API 和个人网盘桥均要求先登录微服。浏览器文件选择器支持从本机或网盘选取文件，也支持将 Blob 下载保存到网盘。在聊天框点「＋ → 文件夹」可选择网盘或本机目录。导入时保留目录名和子目录层级，空目录不会生成附件。文件桥向当前微服的个人网盘转发 GET、HEAD、PUT，同时允许用 Depth 为 1 的 PROPFIND 列出选中目录的直接子项。[微服文件选择器文档](https://developer.lazycat.cloud/lazycat-file-picker-auto-intercept.html)

## 构建和更新

共享工作流跟踪已发布的上游日期标签，检出固定提交，采用上游 Dockerfile 构建网关和 Web 界面，并在编译时启用原生账号登录。构建后用 Chrome 检查真实的注册和密码登录表单。通过测试的镜像先暂存，再通过开发者接口复制到懒猫镜像仓库。打包时核对源摘要和目标镜像。[更新工作流](https://github.com/lazycat-adapter/lazycat-action)

推送适配代码只检查版本。每天北京时间 11:43 的定时任务会检查上游，发现更新后可自动送审。仓库变量 `LAZYCAT_AUTO_PUBLISH=false` 可切换为仅检查。也可在 Actions 手动运行，默认只检查，取消勾选 dry-run 后执行正式流程。新应用使用独立锁文件 `.lazycat-action.pilotdeck1.lock.yml`。

用 `python3 image/check-login.py IMAGE` 复验本地候选镜像；需要 Docker 和 Chrome。浏览器注入与网盘交互测试可用 `PLAYWRIGHT_CORE=/path/to/playwright-core CHROME=/path/to/chrome node scripts/check-browser.cjs` 运行。
