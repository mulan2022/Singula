# 通过已配对电脑使用本地模型 API

Windows 上双击 Gateway 目录的 `start-singula.cmd`。已配置 `.local/cliproxy.json` 的电脑会同时启动本地 CLIProxyAPI 和多渠道管理窗口。重复启动会复用已有服务，管理窗口关闭后也可用同一入口重新打开。只想启动后台服务可把 `showPanel` 设成 `false`。CLIProxyAPI 独立运行，关闭 Gateway 不会停止它。只查看配对码不会启动这些服务。

此联动使用电脑上已有的多渠道控制台。升级时保留 Gateway 目录下的 `.local`，新目录需按 [Gateway 说明](../gateway/README.md) 配置控制台和 Python 路径。请勿把 API Key 或登录凭据写进启动配置。

手机进入「设置 → 模型与 API → 自定义 / OpenAI 兼容 → 使用已配对的 Gateway」。第一次使用时粘贴电脑生成的 `sgr1.` 配对码并点「连接」。从旧版升级会沿用主应用的加密配对。手动断开后再次点「连接」即可恢复。填写电脑控制台中的 sk-local- 密钥，获取模型，选择聊天模型并保存。配对的电脑会收到密钥和完整对话，请只连接受信任的电脑。

主应用独立建立与电脑的加密连接，无需运行 Singula Code。聊天连接不查询编程助手或代码会话，也不改动编程任务的超时时间。仅向本机 127.0.0.1:8317 转发模型列表、聊天和生图请求。常规 HTTPS 服务商不经此通道。

Chat 0.2.7 和 Code 0.1.12 配合新版 Gateway 可复用已有配对，通过 Wi-Fi 所在私有 IPv4 网段直接连接电脑。手机发出带随机数和认证标签的发现请求，电脑只向验证通过的来源开放短时连接。路由器隔离、VPN 或防火墙拦截 UDP 47877 或动态 TCP 端口时，自动模式改用原有加密中继并尝试 WebRTC 直连。设置页「Gateway 电脑」旁会显示实际线路。公网中继不可达时，本地连接仍可使用，在线模型仍需电脑能访问模型服务。

WebRTC 直连建立后，中继掉线不会主动取消正在生成的回复。若直连也失败，客户端重新连接，不会将未确认的请求自动发到新会话。电脑重启 Gateway 仍会断开现有连接。

如果旧 Gateway 仍在运行，更新磁盘上的代码不会自动启用原生局域网入口。WebRTC 的内网连接和原生 TCP 连接都可能显示「内网地址直连」。可以在电脑上检查 UDP 47877 的监听进程是否与手机 Wi-Fi 地址建立了 TCP 连接。

旧服务不方便重启时，可在 `gateway/` 下临时运行 `node src/lan-bridge.js`，仅适用于已配对、本机 Gateway 监听 127.0.0.1、UDP 47877 空闲的情况。手机在空闲时断开再连接即可使用。临时进程沿用加密配对和原有 Gateway 的身份校验，不重放请求。终端退出会中断临时直连，旧服务关闭时临时进程也会释放端口。正常启动新版 Gateway 已内置此功能，无需再运行临时进程。

排查中断时请区分提示语。「连接 Gateway 电脑后重试」表示连接未就绪、断开或发送失败。「Gateway 请求超时」对应 Gateway 模型请求的期限。Code Mode 的脚本执行和工具组合时限只用于单次工具执行。

## 断线续传

手机安装 `build/Singula-0.2.7-resume.apk` 并使用支持 `modelResume: 1` 的 Gateway。普通聊天由模型结束或用户停止，不再限制外层工具轮数。定时任务、Dream、单个工具的执行时限与单次 Code Mode 的子调用限制保持原样。多轮任务可能产生更多用量。

已配对的手机发起聊天或生图时为每次请求创建独立的随机续传凭据。Gateway 给响应头、数据和结束状态编号，最多连续发 16 帧，手机每收到 8 帧和结束状态时确认。已确认内容立即释放。临时掉线时，电脑继续请求上游，保留尚未确认的输出。手机连回同一台 Gateway 后，使用原请求 ID、凭据和已收到的序号请求补传。补传不重新提交模型请求或重做本地工具。工具在离线期间完成时，手机会等到重连再首次提交下一轮。离线点停止会在重连时尝试取消，断线超过保留期后电脑自行清理。

缓存只在 Gateway 进程内，单次掉线最多等待 120 秒，最多保留 24 项，响应帧总预算 64 MiB。已完成但未确认的回复也会过期。手机被系统终止、Gateway 重启、电脑到上游的请求失败、缓存超限、原请求到期，均可能无法接续。此功能不把请求排到另一台电脑，不自动重发结果未知的调用。连接旧版 Gateway 时沿用原有行为。

在项目根目录运行以下本地模拟测试。原生路线需要 JDK 21 和可用的私有 IPv4 网卡。两条路线各跑 12 轮工具调用，在生成后、工具执行期间、生成中各断开一次。另测掉线时手动停止。

```powershell
node --test gateway/tests/model-streams.test.js
$env:SINGULA_TEST_MODELS = '1'
$env:SINGULA_TEST_RESUME = '1'
foreach ($route in 'native','relay') {
    $env:SINGULA_TEST_ROUTE = $route
    node scripts/tests/gateway-apk-download-browser.mjs dist package.json
}
$env:SINGULA_TEST_STOP_OFFLINE = '1'
node scripts/tests/gateway-apk-download-browser.mjs dist package.json
Remove-Item Env:SINGULA_TEST_STOP_OFFLINE, Env:SINGULA_TEST_RESUME, Env:SINGULA_TEST_ROUTE, Env:SINGULA_TEST_MODELS
```

## 通过已配对的 Gateway 生图

1. 在当前文件夹里先保存「自定义 / OpenAI 兼容」的 Gateway 密钥和聊天模型。点「获取模型列表」后可以按渠道选择模型，选择「自动路由」仍使用原模型名。
2. 同页下方的「生图服务商」选「已配对的 Gateway」。选择带渠道前缀的生图模型，例如 codex/gpt-image-2 或 antigravity/gemini-3.1-flash-image，点「保存并启用此通道」。生图模型按需单独刷新。该通道复用已保存的 Gateway 密钥，不另存密钥。
3. 回到聊天，明确要求生成一张图片。支持工具调用的聊天模型可发起一次文生图，生成结果作为图片附件显示。暂不支持参考图。新增或停用电脑账号后，可点「刷新生图模型」。模型列表反映电脑公布的模型，实际可用性还取决于账号权限和额度。

已配对的连接使用独立的 image 操作，电脑仅转发模型名和文字提示词。通常请求本机 /v1/images/generations，使用 antigravity/gemini-nano-banana-3 时请求本机 /v1/chat/completions 并读取内嵌图片。每次只发一个请求，遇到限额、断线或超时不会切换渠道或自动重试。图片不会写入对话的增量传输缓存。

## Codex 思考摘要与推理强度

使用「自定义 / OpenAI 兼容」的 Gateway 或直连模式时，点聊天框下方模型名旁的思考图标，选择强度或切换「显示思考过程」。选项即时保存，从下一次请求起生效。同一文件夹内切换同一接口的模型或渠道会保留这两个选项。

- Gateway 下选择低、中、高或超高，默认同时请求摘要。手动关闭后，切换强度仍保持关闭。没有指定强度和显示偏好时，请求与旧版一致。
- 请求了摘要却只收到用量时，聊天页会标出接口报告的推理 Token 数。推理用量已包含在输出里，不会重复计入会话总量。旧回复不会补充摘要。
- 显示选项控制 `include_reasoning`。开启后，模型返回的摘要会显示在正文上方。关闭后，即使中转仍然返回摘要，界面也会隐藏它。关闭显示不影响模型的推理强度。
- 推理强度对应 `reasoning_effort`，可选低、中、高、超高。具体档位和摘要支持取决于模型与中转。部分中转在指定强度时会自动请求摘要，想隐藏时请选择「关闭」。
- 若兼容接口明确拒绝新字段，客户端会移除被拒绝的字段再试。此时对应的请求设置可能无法生效。

## 增量传输

Gateway 在协议 2 的配置回复中声明 `modelDelta: 1`。手机对最终序列化的聊天请求分块，保留消息边界、独立图片和长文本。每个请求携带有序的 SHA-256 摘要和需要补充的文本块。电脑重新拼接并核对完整请求摘要，再把原文交给本机 API。小于 2 KiB 的请求、无 Web Crypto 或未协商增量能力时沿用完整发送。

首轮仍需发送未缓存内容。每批数据块的 JSON 长度约限 1.5 Mi 个 UTF-16 码元，另有摘要清单和信封。只在调用模型前允许补块。请求已经发给模型后，断线不会自动重发。换图、裁剪、重新编码或修改提示词可能需要重传受影响的块。

电脑端按已认证连接和本地密钥隔离，在内存里保留最多 40 MiB 的块内容，每条连接最多 16384 个块。15 分钟无增量请求、断开连接、重启或淘汰都可能使块失效。手机的传输缓存只记录块摘要。聊天历史仍按原有方式在手机存储。

此功能节省手机到电脑的上传量。电脑到上游的请求、提示词顺序、工具、图片及缓存参数保持原样。实际模型端缓存命中率和计费用量由上游决定。

## 复现

在项目根目录运行以下 PowerShell 命令。浏览器测试使用本地测试中继与模拟模型，不需要真实密钥。

```powershell
node --test gateway/tests/model-api.test.js gateway/tests/model-delta.test.js
pnpm build
$env:SINGULA_TEST_MODELS = '1'
foreach ($route in 'relay','lan','wan') {
    $env:SINGULA_TEST_ROUTE = $route
    node scripts/tests/gateway-apk-download-browser.mjs dist package.json
}
```

测试统计模型请求消息在加密封装前的 UTF-8 字节数，未计入连接握手、分帧、回执及响应。模拟 WAN 测试在同一台电脑上禁用首次局域网连接尝试，无法验证手机蜂窝网络的穿透率或延迟。
