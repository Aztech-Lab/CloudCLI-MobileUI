# 服务守护：重启失败自动回滚、停了自动拉起

目标：手机是唯一入口时，服务也不能停着没人管。不管是部署、重启，还是进程崩溃、被误停，都要自动恢复。每一次失败都要留下报告。

原则：稳定第一。守护只在服务确实不在时出手，绝不因为"看起来慢"就去重启一个还活着的进程，那样会打断正在进行的对话。

## 三层防护

| 故障 | 谁处理 | 多久恢复 |
|---|---|---|
| 进程崩溃退出 | systemd：服务 unit 带 `Restart=always` | 约 3 秒 |
| 服务被停了却没再启动（2026-12-03 那次），或开机 | 看门狗：`cloudcli-watchdog.timer` 每分钟跑一次 `supervise.sh ensure` | 1 分钟内 |
| 新版本起不来或起来就崩 | `supervise.sh` 的启动检查失败，自动回滚到上一个版本 | 一次检查周期，约 1 分钟 |

## 组成

- `ops/supervise.sh restart`：停服务，再走"受检启动"。只由 `ops/restart.sh` 调用，放在独立的 unit `cloudcli-restart` 里跑，不会被 CloudCLI 的对话带走。
- `ops/supervise.sh ensure`：看门狗模式。服务的 unit 还活着就什么都不做；不在了，才走"受检启动"。以下情况跳过：
  - 有人用 `stop.sh` 主动停了服务，"暂停"标记还没过期；
  - 还没有网络。
- `ops/start.sh` / `ops/stop.sh`：只负责启动和停止本身，不做检查。
- 所有入口共用一把锁 `~/.cloudcli/supervise.lock`，重启和看门狗不会同时动手。

## 受检启动

依次检查，任何一项不过就算启动失败：

1. `start.sh` 正常退出；
2. 60 秒内 `GET /health` 返回 `status: ok`，地址和端口从服务 unit 自己的环境变量里读；
3. 再等 20 秒，进程没有被 systemd 重启过（`NRestarts` 没变），`/health` 仍然正常。用来抓"起来就崩"。

另外，用服务自己的 PATH 跑一次 `claude --version`，单独报告。这是环境问题，不是版本问题：失败时记成"降级"，但不回滚，因为换哪个版本都一样。

## 回滚

只有新装的版本才回滚，判断依据是版本标记：

- `build.sh` 安装后，在包目录里写入 `.cloudcli-build`，内容是 commit 和安装时间；
- 受检启动通过后，这个标记会记进 `~/.cloudcli/good-build`。

启动失败时：

- **当前版本从没通过过检查**，而且 `~/.cloudcli/rollback/` 里有一份不同的旧版本：
  1. 先把旧版本复制成 `<包目录>.new`，再停掉失败的服务；
  2. 用两次 `mv` 把预先复制好的旧版本换进去，失败的版本随即删除，它的 commit 在 git 里还有；
  3. 再走一次受检启动。
- **当前版本以前通过过检查**（比如端口被占、网络问题）：不回滚，以免悄悄降级，只写报告，下一分钟看门狗会再试。
- **每次运行最多回滚一次**，不会来回折腾。
- **旧版本先复制好**（`<包目录>.new`），再停服务、用两次 `mv` 换进去。复制失败（比如磁盘满）就不回滚，照常写报告。
- **回滚副本一定是能用的版本：**`build.sh` 只在当前装着的版本通过过受检启动时才会上线，因为上线时它会被复制成回滚副本。

数据库不回滚。迁移只会加列、加表，旧版本能直接读（见 DEPLOY.md 的"回滚"）。

## 报告

- `~/.cloudcli/last-restart.json`：最近一次结果，可能是以下四种之一，同时记录时间、版本和报告路径：
  - `ok`：启动成功；
  - `degraded`：启动成功，但 `claude` 找不到；
  - `rolled_back`：新版本失败，已回滚，服务在跑旧版本；
  - `failed`：服务没起来。
- `~/.cloudcli/restart-reports/<时间>.md`：每次失败一份，写明以下内容。只保留最近 30 份。
  - 哪一项检查没过，以及它的输出；
  - `start.sh` 的输出；
  - 这次启动之后新增的 server.log；
  - 最后的处理结果。
- 看门狗连续失败、原因也一样时，只给原报告加计数，不会每分钟写一份新的。
- 新版本第一次通过检查时，在仓库里打 `live/<时间>` 标签。现在由 supervise.sh 打，不再由 build.sh 打，所以标签只会打在真的跑起来的版本上。

Claude 在每个 CloudCLI 任务开始时，先看 `last-restart.json`。不是 `ok` 就先汇报。

## 主动停服务

`bash ops/stop.sh` 会写一个"暂停"标记 `~/.cloudcli/hold`，默认 20 分钟后过期（可以用 `HOLD_MIN=<分钟>` 改）。在这期间看门狗不会把服务拉起来，方便恢复数据库之类的维护。`start.sh` 启动时会清掉这个标记。`supervise.sh` 自己停服务时不写这个标记。

`stop.sh` 在 CloudCLI 对话内部运行时会直接拒绝执行，重启一律用 `bash ops/restart.sh`。

## 安装（一次）

```bash
systemctl --user link ~/code/CloudCLI-MobileUI/ops/cloudcli-watchdog.service
systemctl --user enable --now ~/code/CloudCLI-MobileUI/ops/cloudcli-watchdog.timer
```

看门狗取代了原来的 `cloudcli-boot.service`（开机后 20 秒第一次运行）。账号开了 linger，所以不用登录也会运行。

## 测试

```bash
bash ops/tests/supervise.sh
```

测试在一个假的家目录里，用假的 `cloudcli`、假的 npm 全局目录和临时 git 仓库，把下面这些情况都跑一遍，不碰线上服务：

- 正常重启；
- 新版本起不来；
- 新版本 8 秒后崩溃；
- 找不到 `claude`；
- 已验证过的版本起不来；
- 服务被停后看门狗拉起；
- "暂停"标记生效；
- 进程被杀后 systemd 自动重启。
