import type { ClientTool, ToolResultBlock, ToolUseBlock } from '../api/types.js'

// Frequently used tools and those needed to understand the current input stay on the first request.
const direct = new Set([
  'mem_search', 'mem_fetch', 'chat_files_list', 'chat_file_read', 'pdf_read_page',
  'phone_capture', 'phone_screen_observe', 'screen_get_images', 'phone_heartbeat',
  'web_search', 'web_fetch', 'linux_run', 'generate_image', 'code_mode',
])

const keywords: Record<string, string> = {
  linux_run: '沙箱 手机沙箱 工作区 沙盒 执行代码 运行脚本 终端 命令行 文件处理 联网 请求头 HTTP GET POST headers websocket python shell bash nodejs sandbox mika code interpreter execute_python',
  code_mode: '代码模式 编程调用 工具组合 工具编排 批量调用 并发请求 javascript orchestration batch parallel chain',
  mem_search: '搜索记忆 历史对话 过去聊天 记忆检索',
  mem_fetch: '聊天记录 对话原文 记忆原文',
  chat_files_list: '文件列表 查看附件 查找文件',
  chat_file_read: '工作区 打开文件 阅读附件 查看图片 视频 抽帧 大文件 分页 分段 workspace video frame PDF bytes',
  pdf_read_page: '阅读文档 查看页面',
  web_search: '联网搜索 网络搜索 搜索引擎',
  web_fetch: '网页阅读 读取链接 网页正文',
  generate_image: '生成图片 画图 生图 绘画',
  phone_capture: '截图 截屏 屏幕画面',
  phone_heartbeat: '唤醒 心跳 定时任务',
  phone_screen_observe: '屏幕观察 持续观察',
  screen_get_images: '屏幕缓存 历史截图',
  phone_alarm: '闹钟 设闹铃 叫醒 起床 手机定时提醒 alarm clock wake',
  phone_calendar: '日历 日程 会议 预约 行程 添加事件 calendar schedule meeting appointment',
  phone_camera_photo: '拍照 照相 相机 摄像头 自拍 前置 后置 camera photo selfie',
  phone_dial: '拨号 打电话 呼叫 联系 电话号码 phone call dial',
  phone_email: '发邮件 电子邮件 邮箱 写信 email mail',
  phone_sms: '发短信 短消息 手机短信 sms text message',
  phone_share: '打开分享 发送到 转发 系统分享 share',
  phone_map: '地图 导航 路线 位置 地址 maps directions navigate',
  phone_open_url: '浏览器 打开网页 打开网址 打开链接 访问网站 open link browser',
  create_spreadsheet: '表格 电子表格 工作簿 数据表 制作表格 excel xlsx workbook spreadsheet',
  create_document: '文档 生成文档 报告 文章 简历 word docx report document',
  create_chart: '图表 绘图 画图 可视化 柱状图 条形图 折线图 趋势图 chart plot graph',
  diary_search: '日记 日志 查日记 diary journal',
  mem_entity: '查询实体 人物档案 关系 别名 实体记忆 entity lookup person',
  mem_entity_upsert: '更新实体 新增实体 编辑人物 修改关系 实体记忆 保存人物 edit entity',
  mem_remember: '记住 保存记忆 固定记忆 置顶记忆 长期记忆 remember pin memory',
  mem_section: '用户画像 修改档案 个人资料 喜好 偏好 记忆分区 profile preferences',
  mem_observe: '行为观察 观察记录 纠正习惯 行为记忆 observation habit',
  mem_forget: '遗忘 忘记 删除记忆 清除记忆 移除记忆 forget delete memory',
  mem_dream: '做梦 梦境 整理记忆 梦状态 跳过对话 dream consolidate',
}

export const searchTool: ClientTool = {
  name: 'tool_search',
  description: 'Search all enabled tools, including already visible ones, by task or exact name. Missing definitions are added to the next model request. Search does not execute them.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['query'],
    properties: { query: { type: 'string', description: 'Short keywords in Chinese or English, or a tool name.' } },
  },
}

// Index only tool metadata. Han bigrams also match phrases without spaces.
const terms = (text: string) => (text.normalize('NFKC').toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? [])
  .flatMap((word) => {
    if (/^[a-z0-9]/.test(word)) { return [word] }
    return Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))
  })

function indexTools(tools: ClientTool[]) {
  const frequency = new Map<string, number>()
  const docs = tools.map((tool) => {
    const tokens = terms([tool.name, keywords[tool.name] ?? '', tool.description].join(' '))
    const counts = new Map<string, number>()
    for (const token of tokens) { counts.set(token, (counts.get(token) ?? 0) + 1) }
    for (const token of counts.keys()) { frequency.set(token, (frequency.get(token) ?? 0) + 1) }
    return { tool, counts, length: tokens.length }
  })
  const avg = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1
  return (query: string) => {
    // Never turn an unavailable exact identifier into an unrelated, similarly named tool.
    if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(query)) {
      const target = /^execute_(python|shell|command)$/i.test(query) ? 'linux_run' : query.toLowerCase()
      return tools.filter(({ name }) => name === target)
    }
    const tokens = new Set(terms(query))
    const ranked = docs.map(({ tool, counts, length }) => {
      let score = 0
      for (const token of tokens) {
        const tf = counts.get(token)
        if (!tf) { continue }
        const df = frequency.get(token) ?? 0
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))
        score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * length / avg))
      }
      return { tool, score }
    }).sort((a, b) => b.score - a.score)
    return ranked.filter(({ score }) => score > 0 && score >= ranked[0].score * 0.45)
      .slice(0, 3).map(({ tool }) => tool)
  }
}

export function createToolSearch(available: ClientTool[], insideCodeMode = false) {
  const deferred = available.filter((tool) => !direct.has(tool.name))
  if (!deferred.length) { return undefined }
  const tools = [searchTool, ...available.filter((tool) => insideCodeMode || direct.has(tool.name))]
  const find = indexTools(available)
  const pending = new Set<string>()
  const categories = [
    [ 'create_', 'Word, Excel and charts' ], [ 'diary_', 'diaries' ],
    [ 'mem_', 'memory entities, editing and Dream' ], [ 'phone_', 'phone actions' ],
  ].filter(([prefix]) => deferred.some(({ name }) => name.startsWith(prefix))).map(([, label]) => label)
  const instructions = 'Before using a missing capability, call tool_search for it. For top-level calls use only definitions in this request. On demand: ' + categories.join(', ') + '.'
  function beforeRequest() {
    if (!pending.size) { return }
    // Publish after a whole batch, never between calls in the same model response.
    tools.push(...deferred.filter(({ name }) => pending.has(name)))
    pending.clear()
  }
  function search(call: ToolUseBlock): ToolResultBlock {
    const args = call.input as { query?: unknown } | null
    const query = typeof args?.query === 'string' ? args.query.trim() : ''
    const reply = (content: string, is_error = false): ToolResultBlock => ({
      type: 'tool_result', tool_use_id: call.id, content, is_error,
    })
    if (!query || query.length > 160) { return reply('Use 1–160 characters for query.', true) }
    const matches = find(query).filter(tool => tools.includes(tool) || deferred.includes(tool))
    for (const match of matches) {
      if (!tools.includes(match)) { pending.add(match.name) }
    }
    const visible = matches.filter((tool) => tools.includes(tool))
    return reply(JSON.stringify({
      tools: matches.map(({ name }) => name),
      ready: visible.map(({ name }) => name),
      message: matches.length ? 'Ready tools are already available. Use newly added definitions on the next request.' : 'No matching enabled tool. Try other keywords.',
    }))
  }
  return { tools, beforeRequest, search, instructions }
}
