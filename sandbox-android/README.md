# Singula 手机沙箱

这是给 Singula 普通聊天用的可选 Android 工作区。移植自 Astra Offline Workspace 0.1.1，采用 Mika 的 [固定版本](https://github.com/wangzan101/Mika/tree/e128399ef411c67ed0a79c518dbc8e9e2469c94b) 和独立包名 `local.deepseek.sandbox`。不连接 Astra 服务，不读取 Astra 工作区。主应用继续使用 `local.deepseek.chat`。

## 安装与验收

1. 在 [GitHub Releases](https://github.com/mulan2022/Singula/releases/tag/v0.2.7) 下载 `Singula-0.2.7.apk` 安装或覆盖更新 Chat。仅当需要运行本地脚本时，才在 Android 11 或更新的 ARM64 手机上加装 `Singula-Sandbox-0.1.3.apk`。两者必须同签名。不要卸载已有的聊天应用。
2. 打开「Singula 手机沙箱」，点「打开 Singula」。在「设置 → 手机工具」开启「手机沙箱」，然后点「本机自检」。默认按文件夹关闭。若开关不可用，检查配套安装包和系统版本。部分手机限制后台启动，连接失败时重新打开沙箱再试。
3. 自检使用独立的临时目录，把固定文本送进 Python，导入 openpyxl、pypdf、reportlab，倒序写回并比较字节。自检不请求模型。首次使用和切换对话会解包约 245 MB 的系统镜像，请保留足够空间。
4. 在普通对话里用支持工具调用的模型试试「请用手机沙箱执行 Python，计算 1 到 100 的平方和，把结果保存在 total.txt 并发给我」。预期得到 338350 和附件。可继续请求读取该附件并重新计算。

## 启动与故障诊断

主应用先按需绑定服务。若前台绑定失败或一直未连接，且还没发送脚本，0.1.3 支持由同签名的主应用短暂打开启动页，再绑定一次。启动页仅回传任务标识，不能接收脚本。脚本发出后即使断线也不会自动重放。

ColorOS 可能询问是否允许 Singula 打开「Singula 手机沙箱」。确认应用名称后可选「仅本次允许」。主应用最多等 60 秒供用户完成确认，这段时间不计入脚本执行时限。排查时用 `adb logcat -s SingulaSandbox` 查看启动确认、命令发送和服务返回状态，日志不含脚本或聊天内容。

部分机型会在绑定后约 2 秒冻结沙箱进程。脚本发出且仍未返回时，主应用在工作线程每秒检查一次 Binder 连接。任务结束、取消或断开即停止检查，不会在空闲时保持沙箱运行。真机验收时应交替重复本机自检和组合自检，并检查每次任务只发送一次。

设置 → 手机工具 → 调用诊断会在本机查看当前文件夹最近五个会话中最新三轮沙箱调用。诊断核对已留存的请求，显示失败类别和工具调用之后新增的相同问题数。请求携带之前的上下文是正常行为。读不到工具结果时显示无法核对。服务不可用或收到与上次失败相同的调用时，本轮暂时撤下沙箱，其他工具保留。改过脚本或参数的调用可在首次脚本报错后继续。普通聊天没有固定工具轮数。

## 沙箱联网

在「设置 → 手机工具」开启手机沙箱后，可单独开启「沙箱联网」。按文件夹保存，默认关闭。主应用按运行时的设置传递联网状态，模型不能通过工具参数切换。旧客户端、无此开关和未启用的文件夹继续使用 Mika 离线模式。关闭联网会取消当前任务，已发出的请求无法撤回。

打开后可用 Python 的 `requests`、`httpx` 和 Node.js 22 的 `fetch` 发起 HTTP 请求并设置 headers。Node.js 内置 `WebSocket` 支持 ws 和 wss。脚本应在本次调用超时前关闭连接。每次执行按当前网络提供的 DNS 地址生成临时 resolv.conf。联网独立于聊天的搜索开关。脚本可以向局域网和外部服务发送它能读到的数据，包括脚本保存的副本。请只给可信任务开启。

## 聊天工作区与预览

回形针接受任意文件，单条消息最多 50 件。新选的受支持常用图片在 8 MiB 以内沿用原来的看图通路。其他附件标注「工作区」，发送时保存至聊天私有存储，首轮只提供名称、文件 ID、大小和 MIME。它们和脚本的 /workspace 分开存放。原件和手机上的自动备份都占用本地空间。聊天 ZIP 导出仍沿用原来的用户文档仅导出元数据规则，重要原件请单独保存。

模型用 `chat_files_list` 查看目录，用 `chat_file_read` 选择 PDF 页码、读取 Word / 表格、用 timestamp_ms 查看视频帧，或用 offset 和 length 取 UTF-8 文本和二进制片段。每段最多 32768 字节。读取结果会进入模型请求。视频格式依赖设备解码能力。向 `linux_run` 传入当前对话的 file_id 后，可通过 file_offset 与 file_bytes 指定最多 8 MiB 的区间。较大的文件需要明确指定区间。

点消息或聊天文件列表的文件卡可预览 PDF、DOCX、Markdown、HTML 及其他支持的格式。PDF 支持翻页、跳页与缩放。Word 展示常用排版。超长文本只预览开头，可点「保存原件」。新图片按生成时的位置排列，缺少位置的旧图片在最终正文前显示。

Android 可点草稿或聊天中的 HTML 文件，先看静态预览和源码，点「运行」进入独立 WebView 执行完整文件。支持触控、Canvas、全屏、重开和按附件隔离的网页本地存储。系统返回可退出全屏，再次返回关闭。请使用将脚本、样式和素材内嵌的单文件 HTML，外链和 CDN 不会加载。页面没有聊天的原生桥，不能调用沙箱。Android 9 及以上使用单独进程和 WebView 数据目录。网页版继续使用静态预览。示例小游戏在 `scripts/tests/fixtures/Singula-Orbit.html`。

## 按需加载工具

「设置 → 手机工具 → 按需加载工具」默认开启，按文件夹保存，从下一条消息生效。关闭后恢复该轮完整的可用工具列表。它和「手机沙箱」开关独立，可以单独使用。

普通聊天首轮保留常用的搜索、文件读取、屏幕观察、唤醒及已启用的沙箱、生图等工具。模型可以调用 `tool_search`，例如查询「制作 Excel 表格」或 `create_spreadsheet`。客户端仅在本轮已启用的候选工具中检索，使用英文单词、中文相邻双字和别名做 BM25 排序。搜索不执行目标工具。每次最多命中 3 项，整批调用结束后才加入下一次请求。新消息重新计算目录。普通聊天无固定工具轮数，由模型收尾或用户停止。断线恢复见[网关说明](../docs/gateway-model-api.md)。

工具定义变化可能降低部分服务商的前缀缓存命中率。支持内联工具变更的 Claude 走追加路径，其他接口保留原顺序并在列表末尾添加。实测缓存收益取决于服务商和对话。定时唤醒和 Dream 保留原路径。

工具检索也会返回首轮已加载的工具。例如搜「手机沙箱操作接口」「Python」或 `linux_run`，启用沙箱后都会在 `ready` 里看到 `linux_run`，可直接调用。手动重新生成也会重新检查沙箱开关。

## Code Mode

「设置 → 手机工具 → Code Mode · 工具组合」按文件夹默认开启，下一条普通聊天消息生效。使用支持工具调用的模型即可，单独运行 JavaScript 无需安装手机沙箱。两个开关都打开后，点「组合自检」可在临时目录测试 JavaScript 调用 Python 再处理返回值，预期结果为 43，不请求模型。

模型调用 `code_mode` 时传入异步 JavaScript 函数体。每次创建独立的 QuickJS Worker，仅暴露本轮已启用的客户端工具，包括按需加载的工具。用 `toolNames` 查看清单，`describeTool(name)` 查看参数，`await tools.NAME(args)` 调用。工具失败会抛出异常，JSON 结果自动解析。例如开启手机沙箱后可运行

```js
const r = await tools.linux_run({lang: 'python', code: 'print(sum(i*i for i in range(1,101)))'})
const total = Number(r.output)
await tools.create_spreadsheet({filename: '平方和', rows_json: JSON.stringify([['平方和'], [total]])})
return total
```

可用 `Promise.all` 并行搜索或读取网页，联网需打开搜索并配置 DeepSeek 密钥。写入、生成附件和手机动作排队执行。脚本不能直接访问 WebView、原生桥、网络或密钥。调用已启用工具仍可能读写数据或产生费用。每次限制 20 个子调用、约 5 秒 JavaScript 运算时间、24 MiB QuickJS 内存、16000 字符文本输出。工具等待单独计时，整次执行设 4 分钟超时，已交给外部工具的操作可能仍会完成。每次脚本独立，跨轮文件保留规则见下文。

## 验证记录

2026-12-31 在一加 PLQ110 上由 0.2.6 同签名覆盖更新到 0.2.7 工具检索版，再覆盖安装 0.2.7 Code Mode 版。沙箱独立自检通过。Code Mode 版在聊天设置里通过 Python 文件收发和 JavaScript 调 Python 的组合自检，结果为 43。浏览器回归使用真实 QuickJS 和 Excel 生成器、模拟模型和原生桥。尚未验证真实模型主动调用。

该机在 `StrictMode-3` 下出现后台冻结。对「Singula 手机沙箱」设置「完全允许后台行为」并重启沙箱后，`OplusHansManager` 仍在绑定服务约 2 秒后冻结进程。测试中出现等待和失败。任务运行时切到「Singula 手机沙箱」前台几秒，再返回聊天，两项自检都能完成。仅提前打开再切回仍可能冻结。真机记录见本地 `build/{code-mode-device-pass.png,sandbox-device-pass.png,sandbox-device-freeze.log}`。

工作区版在一加 PLQ110 通过聊天本机自检和组合自检，沙箱独立自检通过离线拦截、本机回环 HTTP GET、POST、自定义请求头、WebSocket 收发和 DNS 解析。合成 MP4 在手机上从独立 SQLite 测试库取出三帧。浏览器回归用模拟模型检查图文顺序、65 MiB PDF 第二页、文本与二进制片段、WebM 抽帧以及阅读器。没有向外部业务接口发送文件。

## 边界

- 每个文件夹和对话组合有独立的工作目录。每次调用重启解释器，`/workspace` 里的普通文件会保留。删除聊天、清理缓存或关闭开关不会删除沙箱内脚本保存的副本。清除沙箱应用数据将删除所有工作目录。
- 工具 `linux_run` 支持 python、node、sh。一次最多接收一个当前对话附件，使用 `chat_files_list` 的 current 范围取得 file_id。通过 `/workspace/inbox/input` 读取，写 `/workspace/result.bin` 并给出 filename 即可返回一个附件。输入和输出各限 8 MiB，脚本限 32 KiB，合并的标准输出及错误截取前 32 KiB，超时默认 20 秒，可选 1–60 秒。准备镜像时间另计。一次只能跑一个任务。
- 主应用与沙箱双向检查包名、签名、服务权限与消息 UID，输入和输出通过文件描述符传递。主应用只向聊天主页面提供操作令牌。沙箱有网络和网络状态权限，无共享存储权限。关闭联网时 mikarun 使用离线过滤器。模型推理、附件上传和工具输出仍按当前服务商设置传输，避免处理敏感文件。
- PRoot 与 Android 共享内核。同一沙箱应用内的目录划分不能隔离恶意代码。单文件 32 MiB、额外进程数 64，未设总磁盘或独立内存配额。请使用可信的模型与文件。
- 安装包保留 Mika 许可、依赖清单、原生启动器源码和来源记录，详见 [NOTICE](NOTICE)。[发布页](https://github.com/mulan2022/Singula/releases/tag/v0.2.7)的 `Singula-Sandbox-0.1.3-sources.tar.gz` 提供配套第三方源码、补丁和构建资料。普通用户无需下载源码。重新分发时请保留这些材料。

## 构建和回归

在主项目下运行。需要 Python 3.11+、Node 24、JDK 21、Android 35 SDK 及项目原签名。构建使用同级 deepseek-local-android-toolchain 工具链。已有缓存可用 --offline。缓存位于 build/sandbox。

```powershell
$tc = (Resolve-Path ../deepseek-local-android-toolchain).Path
$env:JAVA_HOME = (Get-ChildItem "$tc/jdk21-full" -Directory | Select-Object -First 1).FullName
./scripts/build-android.ps1 -Jdk $env:JAVA_HOME -BuildTools "$tc/android-15" -AndroidJar "$tc/android-35/android.jar" -OutputName Singula-0.2.7.apk
python -B -X utf8 sandbox-android/build.py
python -B -X utf8 sandbox-android/test.py
node scripts/tests/phone-sandbox.mjs
node scripts/tests/tool-search.mjs
node scripts/tests/request-capture-tools.mjs dist
node scripts/tests/request-capture-providers.mjs dist
```

主机测试覆盖镜像、命令、参数、取消与清理。聊天回归使用模拟模型和模拟原生桥。真机上的「本机自检」覆盖真实的签名服务、Python 与附件收发。另可通过 ADB 启动沙箱内置的独立测试，检查断网、Shell、Node、PDF 转表格、超时和取消。该测试不经过聊天端。

```powershell
adb shell am start -n local.deepseek.sandbox/.SelfTestActivity
adb shell content query --uri content://local.deepseek.sandbox.status/selftest
```
