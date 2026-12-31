# Code 会话恢复与文件传输

## Singula Code 0.1.12 和 Chat 0.2.7

配对码沿用原值。手机在同一 Wi-Fi 的私有 IPv4 网段用 UDP 47877 发现已配对的电脑，双方用随机数和配对密钥验证发现消息。电脑只为通过验证的来源地址短暂开放一次性 TCP 端口。手机仍校验配对公钥，应用数据沿用加密通道。电脑的本地 WebSocket 继续只监听原来的地址。

自动模式在发现失败时尝试原来的加密中继和 WebRTC。仅中转跳过局域网发现。仅局域网仍可借助中继协商局域网 WebRTC，业务数据必须走内网。已完成切换的 WebRTC 直连可以独立收发，直连和中继都断开时需要重新建立连接，传输层不会跨连接重发未确认的命令。

以下联调在仓库根目录运行，需要构建好的前端、私有 IPv4 网卡、JDK 和浏览器。使用模拟模型和本地测试中继，不能代替真机 Wi-Fi 及手机省电策略测试。

```powershell
$env:SINGULA_TEST_MODELS = '1'
foreach ($route in 'native','fallback','detach','relay') {
  $env:SINGULA_TEST_ROUTE = $route
  node scripts/tests/gateway-apk-download-browser.mjs dist
  if ($LASTEXITCODE -ne 0) { throw $route }
}
Remove-Item Env:SINGULA_TEST_MODELS
$env:SINGULA_TEST_ROUTE = 'native'
node scripts/tests/gateway-apk-download-browser.mjs singula-code/dist
Remove-Item Env:SINGULA_TEST_ROUTE
```

## Singula Code 0.1.10 代理与线路显示

Gateway 仅给 DSH 进程的代理例外列表追加 `api.deepseek.com`，覆盖启动探测、授权查询、模型列表和会话。Codex 原有代理环境不变。启动后每 15 秒检测代理 TCP 端口，向已配对的新客户端同步可用性，不传输代理地址或凭据。

界面读取当前选中的 ICE 地址对。第一轮也可能走公网 IPv6，启用 STUN 后也可能使用私有地址。浏览器会隐藏手机侧地址，判断内网线路需要能识别电脑端为私有地址且无相反证据。私网地址也可能来自虚拟网络。固定模式双方都确认后才允许传送应用数据，未知线路保持等待。自动模式无法判断时仍允许直连。地址变化事件和定时复查会刷新标签。

## Singula Code 0.1.9 会话恢复

独立 Code 在协议 2 的配置中请求 `timeline: 1`。只有请求此能力的连接才收到含 ID 的快照和工具状态。旧协议仍返回角色和正文。Gateway 按会话记录最近 512 个确认输入 ID，重建会话时从最近 200 条记录重新建立去重集合。回执遗失后先核对输入 ID，手机不会自动重发。不能据此保证跨重启的所有命令只执行一次。

- `gateway/src/sessionLedger.js` 维护消息和工具标识。快照最多 200 条正文、200 张工具状态卡，工具原始输出和图片不会复制进同步帧。丢失详情时只能恢复名称和状态。
- `src/services/code/sessionRecovery.ts` 逐会话记录版本和缺口。旧快照不能倒退版本，已读事件不会再追加。断线不推断电脑任务结束。自动与仅中转切换沿用原有的加密连接，仅局域网仍使用独立握手。
- `src/services/code/sessionTimeline.ts` 按 ID 合并快照和本地记录。旧端退回连续尾部匹配，对完全相同又缺少标识的历史无法保证消歧。
- `gateway/src/conversationText.js` 在 `.local/continuity/conversation-text.sqlite` 按目录哈希、逻辑会话和顺序号保存清理后的可见文字。每次只追加成功轮次。项目 JSON 保留绑定和预览，原有数据在再次打开时沿用。跨助手只补对方未见过的消息，不改工具定义或系统提示。助手首次接续时请求可能增大，正常下一轮不重复注入。实际服务商缓存命中和超长输入是否接受需分别核验。
- 新增的库未加密且不自动过期，升级和备份应同时保留 JSON 和 SQLite。旧版已经丢失的内容、外部程序未提供的部分、隐含状态、附件原件及完整工具输出不在交接中。

在仓库根目录使用 Node 24 验证。

```powershell
node --test scripts/tests/code-session-recovery.mjs
Push-Location gateway
node --test --test-concurrency=2
Pop-Location
node singula-code/build-web.mjs
$env:SINGULA_TEST_CONTINUITY='1'
$env:SINGULA_TEST_TIMELINE='1'
node scripts/tests/gateway-apk-download-browser.mjs singula-code/dist
```

浏览器场景连续发送两次“继续”，拦住第二轮事件，模拟连接断开和恢复，在同步快照之后重新投递旧事件。测试检查任务状态、两轮正文和助手响应数。连接与厂商使用本机模拟，真实手机网络和厂商配额不参与。

## 0.2.5 多会话切换

2026-12-16。Code 以当前 Gateway 连接中的会话 ID 隔离输入文字、待发附件、上传进度和发送确认。同一目录、同一编程代理下开的两条会话也各有自己的草稿。

- 发送后可以切换会话。先前的附件会继续传到原工作目录，提示词只发给原会话。侧栏标注上传中、草稿和需要检查的会话。点击取消会保留文字和附件，已经写入电脑的文件不会被删除。
- 只切换会话会保留草稿。关闭会话会取消尚未完成的上传并释放该会话的草稿。草稿和附件保存在内存中，应用进程退出后不会保留。共用同一工作目录的代理仍然可以访问该目录中的文件。
- 新版 Gateway 在创建会话、历史同步和旧式文件写入的响应中返回请求 ID。客户端同时检查会话 ID。旧 Gateway 按顺序返回创建结果，对无法判断归属的上传错误会停止相关上传，保留附件供检查。
- 在项目根目录的 PowerShell 执行以下命令。浏览器测试运行本地 Gateway 和模拟编程代理，不向真实模型发送文件。

```powershell
pnpm build
$env:SINGULA_TEST_SWITCH='1'
$env:SINGULA_TEST_ROUTE='relay'
node scripts/tests/gateway-apk-download-browser.mjs singula-code/dist
$env:SINGULA_TEST_LEGACY='1'
node scripts/tests/gateway-apk-download-browser.mjs singula-code/dist
Remove-Item Env:SINGULA_TEST_LEGACY
$env:SINGULA_TEST_ROUTE='lan'
node scripts/tests/gateway-apk-download-browser.mjs singula-code/dist
Remove-Item Env:SINGULA_TEST_ROUTE,Env:SINGULA_TEST_SWITCH
```

测试用两组不同的文件内容和同名 `photo.png`，交换到达顺序后逐字节核对两个目录。覆盖旧协议模拟、取消和重试、延迟的文件选择和会话创建结果、未确认消息和关闭后台会话。

## 0.2.4 直连

保留原配对，电脑端用 `gateway/start-singula.cmd` 更新依赖并启动，手机覆盖安装新版。Code 顶栏显示当前线路。建立连接时先走加密中转，在后台尝试局域网直连和 P2P。新旧版本混用时保留原中转，SSH 不变。

1. Relay 完成身份验证后才交换 WebRTC 信令。第一轮只用主机候选地址，最多等待 5 秒。失败后第二轮使用 [Cloudflare STUN](https://developers.cloudflare.com/realtime/turn/) 探测外部地址，最多等待 12 秒。配对双方会得知对方的候选地址，STUN 服务可见网络地址和端口。局域网模式可禁用外部探测。
2. 直连成功后，消息和文件通过有序的 WebRTC 数据通道传输。两端先确认中转队列中的旧消息已经送达。新文件数据可以直接发送二进制，直连期间每批最多八块。
3. 直连异常或 8 秒未收到传输确认时，双方在同一条受保护的中转连接内补传未确认的包，按序号去重。更换配对、进程重启或整条中转连接重建后不会自动重发指令。初次配对和重连仍依赖 Relay，当前不支持完全离线发现。
4. Gateway 使用独立子进程运行可选的 WebRTC 组件，加载失败时保留中转。启动前可设置 `SINGULA_P2P=lan` 只允许主机候选地址，或 `SINGULA_P2P=off` 强制中转。默认值为 `auto`。

浏览器联测可通过 `SINGULA_TEST_ROUTE` 选择场景。默认 `relay` 仅中转，`lan` 使用真实 WebRTC，`break` 上传中关闭直连，`wan` 模拟第一轮失败并进入带 STUN 的第二轮，`unsupported` 模拟不支持 WebRTC 的 WebView。第二轮在同一台电脑验证，未覆盖真实跨网 NAT。

## 0.2.4 验收结果

使用 Edge 移动视口、真实 WebRTC、Windows x64 Gateway、模拟编程后端和模拟 Android 文件接口。两端位于同一台电脑。下载测试包含一次丢包和一次写入中断，上传测试包含一次确认丢失。两端文件均为 31,457,293 字节。中继统计从点击下载到上传后的任务结束，只计算 WebSocket 消息负载。

| 线路与条件 | 下载秒数 | 上传秒数 | 中继字节数 |
| --- | ---: | ---: | ---: |
| 局域网直连 | 11.42 | 6.36 | 0 |
| 第一轮失败后启用 STUN | 11.47 | 6.09 | 0 |
| 上传期间关闭直连 | 10.15 | 7.59 | 48,781,888 |
| 禁用 WebRTC | 13.90 | 10.16 | 114,849,444 |
| 电脑端强制中转 | 16.61 | 7.98 | 114,849,484 |

每种场景的下载 SHA-256 和上传逐字节对比都通过。单轮时间随系统负载浮动，仅用于说明测试过程。实际外网穿透和手机速度仍待实测。Gateway 83 项测试、独立目录安装、解压后测试、APK v2 和 v3 签名验证均通过。此次打包的 98 份 JavaScript 资源都与联测版本相同。

| 文件 | SHA-256 |
| --- | --- |
| `build/Singula-0.2.4.apk` | `4B6711DD278442B2864910C695C6E33B05B99C223C434A4A27E2A5DDD3F4C1F9` |
| `build/Singula-Gateway-for-0.2.4.zip` | `DEDFF33153C6B94DA8B1365D8E443C4B0DC2892B26B0913120F5B18147C68A86` |

## 启用

电脑端任务结束后，从更新后的 `gateway/` 重启 `npm start`，保留原配置、配对身份和工作目录。手机用同一签名覆盖安装。只重连手机无法让旧 Node 进程加载新代码。两端经 `gateway/config` 协商协议 2，旧 Gateway 仍有原传输限制。

## 已知原因和修复范围

旧版把项目说明放在首条提问前面，原生预览在正文前截断后，多个标题就会雷同。现在先显示提问，过滤历史预览里的项目说明。正文缺失时使用项目名和短编号。侧栏铅笔可改名，留空后恢复自动标题。别名按后端、目录、会话保存在本机，电脑端原始历史保持不变。

旧版后端列表探测会阻塞同一连接上的其他请求。部分运行时还可能先发结束事件，随后才确认接收。测试可以重现这些顺序，昨天的具体触发条件缺少现场日志。

- 每个后端的探测最多等待 15 秒，探测期间可继续发送、同步和取消。电脑端绑定端口后才扫描。只请求配对码时跳过扫描。
- 前台会话定期查询状态。事件序号有缺口或运行状态不符时同步会话。连接失去响应时重建连接，重新鉴权并拉取状态。正常生成慢不会触发自动重发。
- 手机为新指令分配唯一编号，服务器记录最近确认的编号。未确认送达时保留草稿供核对。编号和最近 200 条文本的同步窗口属于当前 Gateway 进程，无法跨进程重启去重。持久历史由各后端维护。
- 单文件上传上限从 16 MiB 提升到 128 MiB。每块 192 KiB，每批最多三块，核对偏移和 SHA-256。临时文件同步后通过硬链接发布，目标冲突时不覆盖原件。工作区文件系统需要支持硬链接。单会话同时只接收一份上传。断线后在原进程和会话内重试，未完成文件空闲三分钟后清理。进程异常退出可能留下隐藏的临时文件。
- 下载按文件版本和偏移读取。Relay 从 64 KiB 试传，稳定时使用 192 KiB、每批最多四块，超时后退回 32 KiB。手机保存进度后可续传。单块超时 30 秒，最多重试三次。

## 与上游的区别（0.2.3 基线）

[DSH Go 1.9.2](https://github.com/ccch1mneyyy/dsh-Go/releases/tag/v1.9.2) 支持切换网络后自动重连和恢复同步。[下载实现](https://github.com/ccch1mneyyy/dsh-Go/blob/v1.9.2/packages/dsh_remote/lib/src/carrier/workspace_download.dart) 按能力启用大块，逐块接收。

[DS Harness Remote](https://github.com/liguobao/ds-harness-remote) 将 Codex App Server 与 ACP 工作区分开处理，优先尝试 P2P，再使用 TURN 或服务端中继。[0.6.9](https://github.com/liguobao/ds-harness-remote/releases/tag/v0.6.9) 增加 Kimi Code，Codex 回前台或重连后会补齐回复，ACP 会话名保存在主机。Singula 使用 Node 和 OAR 统一调用 Codex、Claude、Kimi、Antigravity 和 DSH，各自读取原生历史。这次继续走 SSH 或加密 Relay，引入能力协商和状态同步。

[Remote 0.6.11](https://github.com/liguobao/ds-harness-remote/releases/tag/v0.6.11) 进一步处理了 Codex 实时消息与历史重叠、ACP 分页顺序、多会话加载列表时掉线的问题。对 Singula 来说，下一步可优先为历史记录和实时流统一持久消息标识，减少按文本匹配的歧义。引入直连前还需单独评估移动端网络切换、身份管理和中继回退。

## 回归方法

项目根目录执行 `pnpm type`、`pnpm lint`、`pnpm build`，在 `gateway/` 执行 `node --test`。回到项目根目录执行 `node scripts/tests/gateway-apk-download-browser.mjs singula-code/dist`。默认生成 30 MiB 加 13 字节的文件，可在 dist 后追加真实 APK 路径作为下载样本。

浏览器测试用本机 Edge、加密中继、真实 Gateway、模拟的编程后端和 Android 文件接口。覆盖会话写锁、别名、上传确认丢失、下载中断续传、结束事件丢失和心跳无响应。真机验收仍需切换无线网和移动网络，检查任务只执行一次，双向传输后比对原始文件。

## 0.2.3 本机验证

- 类型检查、lint、Web 与 Android 构建通过。Gateway 测试 78 项全通过。
- 最终一轮双向文件均为 31,457,293 字节。上传 13.502 秒，内容逐字节一致。下载 13.621 秒，SHA-256 一致。测试缩短了故意丢弃的首次响应等待，数字只描述本机故障模拟，不代表公网速度。
- 丢失最终事件后自动同步，心跳超时后重连，原指令只执行一次。完整丢弃下一条加密指令后，内容回到草稿并显示未确认提示，手动发送新消息成功。
- `build/Singula-0.2.3.apk` 的 v2 和 v3 验签通过，与 0.2.1 保留版同证书。包内 98 个 JavaScript 文件与联测产物一致。APK SHA-256 为 `AA08AA9E6602725CBF35949190DF1FDE0EC041CBBF14362374A6D30A2377A9EE`。
