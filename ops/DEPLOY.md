# CloudCLI：部署与回滚

线上服务跑的是分支 **`beta`**，代码就是本仓库 `~/code/CloudCLI-MobileUI`，直接 clone 自朋友的仓库 [Aztech-Lab/CloudCLI-MobileUI](https://github.com/Aztech-Lab/CloudCLI-MobileUI)。

这个分支的来历：
- 以朋友仓库的 main 为底；
- 先升级到官方 1.37.11；
- 再把我们早先在官方代码上做的 14 个改动移植进来（旧分支已删除，内容都在这个分支里）。

BP Night 主题是代码里的默认皮肤（`src/themes/bp-night/`）。

设计说明都在仓库里：
- `README.md` 的 "On top of CloudCLI-MobileUI" 一节；
- `docs/fork/`：
  - `BACKGROUND_WORK.md`：后台任务、HeldClaudeProcess、项目目录检查；
  - `TRANSCRIPT.md`：阅读位置、思考行、卡片；
  - `THEMING.md`：night 皮肤、皮肤特性，以及 apply-theme.sh 各步骤被什么取代；
  - `background-tasks-strip.md`：可折叠的后台任务条；
- 手机外壳的说明在 `docs/architecture/05-scrolling.md`。

## 上线

```bash
bash ops/build.sh            # 构建 → 冒烟检查 → 备份 → 覆盖安装全局 cloudcli → 受检重启（失败自动回滚）
FORCE=1 bash ops/build.sh    # 有会话的 Claude 进程开着时也照样装
```

- **重启有守护（`ops/SUPERVISOR.md`）。** 新版本启动后要通过 `/health` 并稳定运行 20 秒；不过就自动退回上一个版本，并在 `~/.cloudcli/restart-reports/` 写报告。最近一次结果见 `~/.cloudcli/last-restart.json`，上线后先看它。
- **只重启网页服务。** start.sh 用 `KillMode=process` 启动，会话里跑的实验和 Claude 进程都不受影响。
- **冒烟检查（装之前）：** 打包后在隔离环境里用演示数据跑一遍新版：登录、打开会话、刷新、发消息，外屏和展开屏各一次，全程盯控制台报错。任何一步不过就停下，什么都不装（`docs/fork/SMOKE.md`）。
- **脚本的检查和备份：**
  - 构建前和安装前，各检查一次服务是否还持有 Claude 进程；
  - 只构建 `beta` 的干净工作区；
  - 安装前，把正在运行的整个包（连同 node_modules）复制一份，再备份 `auth.db`，都放在 `~/.cloudcli/rollback/`，只留最近一份。`auth.db` 用 `ops/backup-db.mjs` 在线备份（SQLite 的 backup API），服务开着也能拿到一致的快照；不能用 `cp`，见下面的"数据库"。
- **推迟重启：** `RESTART_IN=<秒>`。推迟期间，`systemctl --user stop cloudcli-restart.timer` 可以取消。
- **在 CloudCLI 的对话里让 Claude 执行也可以。** 重启由 `ops/restart.sh` 放在独立的 systemd unit 里跑。那条对话会断开，刷新页面后再发一条消息就能接上。
- **单独重启也只用 `bash ops/restart.sh`**，不要在一条命令里写 `stop.sh && start.sh`：在 CloudCLI 的对话里，停服务会连带结束这条命令，`start.sh` 根本跑不到，服务就一直停着（2026-12-03 出过一次）。`stop.sh` 发现自己在服务里面运行时会拒绝执行。

## 回滚

```bash
G="$(npm root -g)/@cloudcli-ai/cloudcli"; rm -rf "$G" && cp -a ~/.cloudcli/rollback/cloudcli-before-<时间> "$G" && bash ops/restart.sh
```

数据库的迁移只会加列、加表，旧版本能直接读。真要退回旧库，先停服务，删掉旧库旁边的 `-wal`/`-shm`，再用备份覆盖：

```bash
bash ops/stop.sh
rm -f ~/.cloudcli/auth.db-wal ~/.cloudcli/auth.db-shm
cp ~/.cloudcli/rollback/auth-before-<时间>.db ~/.cloudcli/auth.db
bash ops/start.sh
```

`-wal`/`-shm` 属于被覆盖掉的那个库：留着的话，SQLite 会把旧日志里的页写进恢复回来的文件，把它写坏。

### 数据库

`auth.db` 用 WAL 模式（`synchronous = NORMAL`），服务打开数据库时设置，模式记在文件里。每次写入只追加到 `auth.db-wal`，不再走两次 fsync，写一条会话从约 40 ms 降到 1 ms 以下。断电最多丢最后几次提交，文件不会坏。

- 最近的提交可能还只在 `auth.db-wal` 里，所以服务开着时 `cp auth.db` 拷到的可能是旧的、甚至不完整的文件。要拷就用 `node ops/backup-db.mjs <源> <目标>`。
- `auth.db`、`auth.db-wal`、`auth.db-shm` 是一个整体。服务停了以后 `-wal` 里仍可能有已提交的数据（服务退出时不关数据库），所以手动搬库要停服务后三个文件一起搬；单删 `-wal` 只在它属于一个要被覆盖的库时才对（上面的回滚）。
- 回滚到 WAL 之前的旧版本也没问题：模式记在文件里，旧版本照样打开。

## 仓库

直接在朋友的仓库上开发（你是协作者）：`origin` = Aztech-Lab/CloudCLI-MobileUI（拉取 HTTPS，推送 SSH）。你自己的 fork xenosxiny/CloudCLI-MobileUI 不再使用；官方 siteboon/claudecodeui 也早已移除。

开发分支是 `beta`（2026-12-17 起；之前叫 `bp-night-theme`，更早叫 `bp-night-theme-v1.37.11`）。各种功能都先在它上面做，上线也从它构建，不另打稳定标签（上线脚本自己会在本地记 `live/<日期>-<时间>`）。`beta` 本身不提 PR，也不合并朋友的 `dev` / `main`。

做好的功能送回 `dev`：从 `origin/dev` 开一个小分支 `feat/<名字>`（或 `fix/…`、`perf/…`），把 `beta` 上的相关提交 `git cherry-pick -x` 过去，只带功能代码，不带 BP Night 主题和输入框的样式；跑完检查后推送这个小分支，PR 由你自己提、自己合。

朋友的 `main` 和他的其他分支不动。每次上线验证过之后推送：

```bash
git push
```

每个真正跑起来、通过启动检查的版本，都由 `ops/supervise.sh` 在本地打一个 `live/<日期>-<时间>` 标签，回滚时按标签找。
