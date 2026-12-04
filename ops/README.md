# CloudCLI UI 使用说明

用手机（连 ASU VPN）在网页上管理这台机器上的 Claude Code session。

- 程序：分支 `bp-night-theme`（朋友的 CloudCLI-MobileUI + 我们的改动，基于官方 1.37.11，源码就是本仓库），装在 Node 22（nvm，`~/.nvm`）下，上线方法见 `ops/DEPLOY.md`
- 数据：账号库 `~/.cloudcli/auth.db`，日志 `~/.cloudcli/server.log`
- session 来源：`~/.claude/projects`

## 启动 / 停止

```bash
bash ops/start.sh          # 对 ASU 内网开放，手机连 VPN 后访问
bash ops/start.sh local    # 只允许本机访问（首次注册账号时用）
bash ops/stop.sh
bash ops/restart.sh        # 重启（在独立的 unit 里跑，CloudCLI 对话里也能用）；RESTART_IN=<秒> 推迟
```

`start.sh` 每次启动时会自动检测本机内网 IP，并打印访问地址（目前是 `http://10.218.108.45:3001`）。

**守护（开机自启、崩溃拉起、新版回滚）。** 详见 `ops/SUPERVISOR.md`。
- 进程崩溃，systemd 约 3 秒内拉起；
- 服务不在了（开机后、被停了却没人启动），看门狗 `cloudcli-watchdog.timer` 一分钟内拉起；
- 新装的版本启动检查不过，自动退回上一个版本，并在 `~/.cloudcli/restart-reports/` 写一份报告，最近一次结果见 `~/.cloudcli/last-restart.json`。

`stop.sh` 是主动停服务：看门狗会让服务停 20 分钟（`HOLD_MIN=<分钟>` 可改），然后自动拉起。换了仓库位置要重新安装看门狗：

```bash
systemctl --user link ~/code/CloudCLI-MobileUI/ops/cloudcli-watchdog.service
systemctl --user enable --now ~/code/CloudCLI-MobileUI/ops/cloudcli-watchdog.timer
```

重启 CloudCLI（`restart.sh`）只结束网页服务本身：在会话里用 `nohup` / `setsid` /
`systemd-run` 放到后台的实验会继续跑完（服务以 `KillMode=process` 运行，每次启动用新的服务名 `cloudcli-<时间戳>`，
记在 `~/.cloudcli/server.unit`）。正在进行的对话会断开，刷新页面后继续。

## 首次设置

1. `bash ops/start.sh local`，在本机浏览器打开 `http://127.0.0.1:3001` 注册账号（单用户系统，注册后不能再注册）
2. `bash ops/restart.sh`
3. 放行防火墙端口（只允许 ASU 内网 10.x 段）：
   `sudo ufw allow from 10.0.0.0/8 to any port 3001 proto tcp`
4. 手机连 VPN（Duo 验证）→ Safari 打开上面的地址 → 登录
5. 可选：Safari 分享 → "添加到主屏幕"，像 App 一样全屏打开

## 主题

主题写在代码里：BP Night 是默认皮肤（`src/themes/bp-night/`，设置 › 皮肤 里可换成 原版 / OTSR / Aztecan），只有深色，黑底配柔和的霓虹粉 #EDAAC1。

- Night · Macaron：纯黑 OLED 底 + 中性灰表面 + 马卡龙粉彩点缀（玫瑰粉＝主操作/你的气泡，薄荷＝运行中，薰衣草＝链接/行内代码，蜜桃＝警示），粉彩填充上用深色字，全部文字对比度 ≥ 6:1，Apple 风格表面（纯色顶栏/输入栏，不用毛玻璃；Retina 0.5px 发丝线、内侧高光），字号 13–14.5px。适配 iPhone Duo 外屏（单栏）和展开内屏（侧栏 + 聊天分栏）。动效都是事件触发、只走 transform/opacity：按压回弹（只用在顶栏和输入栏的小按钮上，列表行只高亮不缩放，避免滑动时抖动）、发送按钮"上膛"、侧栏弹性滑入、菜单弹出、箭头弹性旋转；图标 1.6 细描边，选中态和粉色元素带柔光；运行状态点有呼吸灯（后台任务是薰衣草色、更慢）；在网页里发起的回复进行中时，输入框顶边有一道玫瑰色光扫过，CLI 里跑的会话和后台任务不会触发；侧栏以透视铰链翻入。输入框工具栏仿 CLI 状态栏，马卡龙淡底胶囊，只有文字：模型（薰衣草）、权限模式（薄荷）、token（蜜桃），外屏放得下 "Opus 5.5 · High"；effort 始终显示这一轮实际用的档位，选 Default 时显示模型的默认档位，后台任务挂着时切换模型、effort、权限模式，下一条消息就生效；发送/停止键是唯一实心的玫瑰马卡龙，40px 大小，和三个胶囊之间留出间距防误触。字体全部用 Apple 系统字体，不下载任何网络字体：正文 SF Pro（中文苹方）；名字、思考过程、状态、工具调用、时间等"机器信息"用 SF Mono（终端字体），大写加宽字距。系统开启"减弱动态效果"时全部动画自动关闭。改色只需调文件顶部的 `--n-rose*`、`--n-mint`、`--n-lavender`、`--n-peach` 几个变量。
- 品牌：名字"996血汗工厂"；图标是玫瑰马卡龙底上的锯齿屋顶工厂（源文件 `public/icons/brand-icon.svg`，改完运行 `scripts/render-brand-icons.sh` 重新生成 PNG）。会话和顶部标题前的 Claude 标志换成终端提示符 `›_`（普通会话薰衣草色，当前会话玫瑰色）。
- 滑动：iPhone 上加载更早消息时阅读位置乱跳，根源在 CloudCLI 先按估算高度排版、再依赖浏览器的滚动锚定去修正，而 Safari 没有滚动锚定。已在源码里修掉（每条消息先按真实内容排版、锚点在插入那一刻记录），主题只负责把顶部"加载更多 / 正在加载"提示、"Load all"提示条、回复里的图片固定成不变的高度。
- 插话：Claude 正在回复时，轻点发送按钮（电脑上也可以按回车）会把消息直接插进当前这一轮（Steer，Claude 在下一次工具调用时读到），和命令行一致；长按或右键发送按钮打开完整菜单（发送 / 立即发送 / 排队 / 旁问 / 停止）。
- 手机细节：折叠/展开、横竖屏切换后阅读位置不变；横屏时内容避开灵动岛、输入框避开 Home 条；可点区域不小于 44pt（外观不变）；手机上点按不会留下"粘住"的悬停底色；锁屏回来立刻重连；传输经过压缩（代码包约 1MB）。左右滑动切换 聊天 / 文件 / Git / 终端，在第一个标签上右滑打开侧栏；表格、代码块、diff 上横滑只滚动内容。
- 子代理：对话里每个子代理一张卡片（收起时一行摘要，展开看任务、模型和它调用的每个工具），运行中卡片右侧有个玫瑰色小方块，点一下只停这个子代理（工作流同样），主对话继续。
- 后台任务：和命令行一致，任务挂在后台时照常发消息，消息写进同一个 Claude 进程，后台任务不停；接不进去时（例如编辑旧消息）先问你，不会悄悄杀掉任务。输入框的停止键只停这一轮；正在跑的后台任务显示在对话顶部的薰衣草色胶囊里：一个任务时点 ✕ 停它；多个时只显示最新的一个和"N running ⌄"，点开是竖排列表，每行一个 ✕，底部"Stop all background work"（点两次）全部停掉。
- 项目目录不在（例如外接硬盘没挂载）时，发消息会直接提示是哪个目录不存在。

## 注意

- 内网里谁都能打开登录页，密码要强；不用时 `bash ops/stop.sh`
- 工具默认全部关闭，在设置（齿轮图标）里按需开启；开启后会以你的身份在这台机器上执行
- 走的是 HTTP（VPN 隧道本身加密）；PWA 的推送通知、离线缓存这类功能需要 HTTPS，所以用不了
