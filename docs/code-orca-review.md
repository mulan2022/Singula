# Singula Code 的对话恢复与线路切换

2026-12-17 对照 Singula `a8b12a9` 和 Orca 1.4.312（`9e391d93`）。此页记录改造前的复现和建议，使用模拟消息。已完成的部分和仍有的限制见 [0.1.9 会话恢复](code-gateway-reliability.md)。

## 先保证两次“继续”能还原成两轮

在手机只保留第一轮、电脑已完成第二轮的情况下，直接运行 [GatewayPanel 的同步合并回调](../src/components/code/GatewayPanel.tsx#L1394)。两组输入只改第二条用户消息，任务都已结束。

| 手机原有内容 | 电脑返回的消息顺序 | 手机合并结果 |
| --- | --- | --- |
| 继续 → 回答甲 | 继续 → 回答甲 → 下一步 → 回答乙 | 继续 → 回答甲 → 下一步 → 回答乙 |
| 继续 → 回答甲 | 继续 → 回答甲 → 继续 → 回答乙 | 继续 → 回答乙 |

合并时按角色和正文从后向前找相同消息，第一次“继续”匹配到了第二次。接着代码把同位置的助手回复更新成“回答乙”。这个实验复现了手机合并时丢失一轮显示内容的情况，没有证据表明电脑原始记录被删除。

**优先改消息标识。** 用户消息沿用发送时的 `inputId`，助手回复在首次写入时分配稳定 ID，流式增量、结束事件和同步快照都带同一个 ID。工具调用和结果也要能定位到对应轮次。每条对话单独保存已确认的事件序号。重连时补齐缺口，若序号已过期，重新取有明确起点的快照。保留快照之前的本地历史和未确认草稿。旧版缺少 ID 时，遇到多处匹配不要直接覆盖已有回答。

可参考 Orca 的[事件顺序与恢复游标](https://github.com/stablyai/orca/blob/9e391d93703592dabfb638e4a057bd48c2c52d3e/src/shared/agent-session/journal/agent-session-journal-types.ts#L348)。Singula 已有 [revision 和 lastInputId](../gateway/src/gateway.js#L681)，但当前同步窗口最多 200 条，普通消息仍主要靠角色和正文对齐。

## 换线路时保留电脑任务的最后已知状态

[手动切换线路](../src/services/code/gatewayClient.ts#L577)会关闭原连接并发送关闭事件。[面板收到关闭事件](../src/components/code/GatewayPanel.tsx#L1162)会清掉运行和中止状态，等重新连接后再同步。此时电脑可能仍在工作。自动直连已有交接和回退逻辑，应该保留。

| 场景 | 建议手机显示 | 恢复动作 |
| --- | --- | --- |
| 电脑正在执行，网络断开 | 正在重连，上次状态为执行中 | 保留对话、草稿和任务标识，恢复后查询任务 |
| 命令发出，确认丢失 | 正在核对是否送达 | 用原输入 ID 查回执，结果不明时不自动重发 |
| 用户切到仅局域网 | 等待局域网连接 | 立即停止通过中转传输业务数据，继续遵守用户选定线路 |
| A 会话的迟到回复到达，手机正看 B | 仅更新 A 的进度 | 按电脑、对话和请求标识定位，旧连接的回调不能覆盖新连接 |

Orca 把[当前线路、候选线路和订阅](https://github.com/stablyai/orca/blob/9e391d93703592dabfb638e4a057bd48c2c52d3e/mobile/src/transport/connection/stable-logical-rpc-client.ts#L205)放在连接层。在两条线路都允许时，先验证新连接，再迁移订阅并关闭旧连接。对[已经发出但没拿到回复的请求](https://github.com/stablyai/orca/blob/9e391d93703592dabfb638e4a057bd48c2c52d3e/mobile/src/transport/rpc/rpc-delivery-ambiguity.ts)单独标记。Singula 已有未确认保护，可以沿用。

## 切换 Harness 时区分界面历史和实际输入

Singula 已支持[在同一会话内换助手](../gateway/src/gateway.js#L903)。[每个助手有自己的原生会话绑定](../gateway/src/continuity.js#L82)。切回时尽可能恢复原绑定。当前[交接记录](../gateway/src/continuity.js#L6)保留最近 80 条、合计最多 64,000 字符，单条最多 8,000 字符。[发送时](../gateway/src/continuity.js#L119)最多补入约 32,000 字符的历史正文。

用内存中的 Continuity 模拟 50 轮，用户问题从 turn-000 到 turn-049，每次回答为 1,000 个 x。第一次换到 Claude 时，交接记录从 turn-010 开始，发给新助手的第一条完整问题是 turn-019。手机看得到更早的消息，并不能证明目标助手收到了它们。

Orca 的[切换实现](https://github.com/stablyai/orca/blob/9e391d93703592dabfb638e4a057bd48c2c52d3e/src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts)同样会[裁剪消息、图片和工具数据](https://github.com/stablyai/orca/blob/9e391d93703592dabfb638e4a057bd48c2c52d3e/src/shared/native-chat/transcript/agent-session-handoff-context.ts#L17)。可以借鉴其对话记录和各助手原生会话分开管理的方式。要满足完整上下文切换，还需单独保留可取得的原文、附件、工具调用与结果，核对各助手实际收到的内容，避免把同一段历史重复注入。若目标接口不支持某类输入或超出窗口，应在切换前明确提示具体缺口，保留原助手和原会话。

## 验收顺序

1. 两次相同提问、相同回答、流式中断、工具卡片交错、重复收到同一快照时，每轮恰好出现一次。
2. 任务执行中切线路、断网、切到另一条对话再回来，任务不重复运行，确认前不显示已结束，草稿不串线。
3. Codex → Claude → Codex，检查同一对话的第一轮、最后一轮、长工具结果和图片是否都能在目标端实际输入中找到，同时检查历史前缀和缓存复用。仅有完整界面记录不能通过此项。

本次在 `deepseek-local-android/` 运行 `node --test gateway/tests/continuity.test.js gateway/tests/direct-link.test.js`，现有 16 项通过。上面的重复提问与长历史是另外两组内存实验。未做安卓断网实测或真实厂商切换测试。
