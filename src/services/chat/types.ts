import type { TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorKind } from '../api/client.js'
import type { ProviderId } from '../api/providers.js'
import type {
  ChatModel,
  ClaudeToolContext,
  MessageUsage,
  ServerToolBlock,
  StopDetails,
  StopReason,
  TextCitation,
} from '../api/types.js'

/**
 * 消息附件。id 是本地标识（IndexedDB files 表以 [folderId, id] 为主键，同一文件夹内共用原件），
 * 导入的附件沿用导出产物里的文件 ID；本地没有原件的附件只展示文件名，不进入请求。
 * serverId 是 Files API 返回的 file_id，导入的数据或尚未上传成功的文件为 null，发送前补传。
 */
export type FileAttachment = {
  /** Stored locally. Only the directory entry and explicitly requested excerpts go to the model. */
  workspace?: boolean
  /** Number of reply blocks already received when an image was attached. */
  afterBlock?: number
  id: string
  serverId: string | null
  name: string
  size: number
  /** 附件类别；导入时沿用归档的 is_image，不由 MIME 识别结果决定。 */
  isImage: boolean
  /** 具体 MIME；导入时没有原件或无法识别的为空字符串，不影响图片身份。 */
  mimeType: string
}

/** 本地消息的分支关系；字段缺省时按线性消息列表处理。 */
type MessageBranch = {
  parentId?: string | null
  /** 当前选中的下一条消息；切换版本时保留每条分支原有的选择。 */
  selectedChildId?: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  createdAt: number
  /** 由本机调度产生，content 仍只保存用户实际输入。 */
  heartbeat?: {
    at: number
    localTime: string
    task: string
    schedule?: { localTime: string; count: number; mode: string; value: string }
  }
}

/** 思考块：thinking_delta 累积，签名随 signature_delta 到达；历史轮次的思考服务端会丢弃，不回传 */
export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  /** content_block_start 的时间；没有事件时间的历史块缺省 */
  startedAt?: number
  /** content_block_stop（或回复结束）的时间 */
  endedAt?: number
  /** 仅有耗时、没有事件时间时保存秒数。 */
  elapsedSeconds?: number
}

/** 文本块：text_delta 累积，citations_delta 追加引用 */
export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  /** 服务端提示文案，仅用于展示，不作为模型回答参与上下文或续写。 */
  isTemplate?: boolean
}

/** 服务端工具调用与结果块按协议原样保存；历史请求只回传 read_link 调用与结果 */
export type ReplyBlock = ThinkingPart | TextPart | ServerToolBlock

/**
 * pending：已发出请求，还没收到事件；streaming：正在接收；
 * done：收到 message_stop；stopped：用户停止或页面关闭；error：请求或流出错
 */
export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

export type RccSnapshot = {
  capturedAt: number
  recent: { id: string; date: string; title: string; quotes: string[] }[]
}

export type ChatMemoryFrame = {
  payload: string
  /** 旧记录保存过注入说明。回放使用当前模板，保留原有记忆资料。 */
  instructions?: string
  hasGuide?: true
  hasRcc?: true
  vaultSnapshot?: string
  relatedQuote?: string
}

/** 客户端工具调用展示记录（仅用于 UI 展示与折叠，不参与上下文回放） */
export type ToolActivityItem = {
  id: string
  name: string
  detail?: string
  status: 'running' | 'done' | 'failed'
}

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  files?: FileAttachment[]
  manualEdit?: true
  createdAt: number
  /** 未记录模型时为 null，续写使用当前默认模型。 */
  model: ChatModel | null
  /** 旧会话未记录时沿用 DeepSeek。 */
  provider?: ProviderId
  /** 请求时是否开启深度思考 */
  thinking?: boolean
  /** 请求时是否启用联网搜索。 */
  search?: boolean
  /** 本轮请求的系统信息快照；各回答版本独立保存，续写沿用。历史消息中缺省的快照保持为空。 */
  latestReminder?: string
  /** Claude 官方工具与系统说明在本轮的快照，后续按原顺序回放。 */
  claudeToolContext?: ClaudeToolContext
  /** 本次发送的记忆资料，按回答版本回放。 */
  memoryFrame?: ChatMemoryFrame
  /** 记录该轮启用过联网说明，续写和历史回放使用当前模板。 */
  webSearchHint?: string
  /** Reference IDs that were available to the image tool on this turn. */
  imageReferenceContext?: string
  /** 旧版预搜索回复的资料快照，仅供原回复续写。 */
  webSearchContext?: string
  /** 手机工具执行回执或截图描述；截图字节不会进入历史。 */
  phoneContext?: string
  /** 本轮配置 Heartbeat 的回执，后续请求按原文回放。 */
  heartbeatContext?: string
  /** 是否允许作为续写前缀；仍需满足回复状态与内容限制。 */
  prefix: boolean
  status: ReplyStatus
  /** 可识别的内容块按接收顺序排列；续写产生的块追加在已有块之后 */
  blocks: ReplyBlock[]
  /** 客户端工具调用活动记录（仅展示，不回传模型） */
  toolActivities?: ToolActivityItem[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  /** 最近一次请求的用量，续写后更新 */
  usage?: MessageUsage
  totalUsage?: MessageUsage
  compact?: { summary: string; createdAt: number }
  /** Local request recording identity only; never included in model messages. */
  requestCapture?: { runId: string; state: 'recording' | 'complete' | 'partial' }
  error?: {
    /** upload：发送前补传附件失败，请求没有发出 */
    kind: ApiErrorKind | 'upload'
    message: string
    status?: number
    localMessage?: TranslationMessage
    /** 仅 upload：重新上传是否可能成功（网络、限流、服务端繁忙）；过大、格式不支持为 false */
    retryable?: boolean
  }
}

export type Message = UserMessage | AssistantMessage

export const DEFAULT_FOLDER_ID = 'default'
export const DEFAULT_FOLDER_NAME = '默认文件夹'

export type ChatFolder = {
  id: string
  name: string
  createdAt: number
  updatedAt: number
}

export type Session = {
  id: string
  folderId: string
  title: string
  createdAt: number
  updatedAt: number
  /** 包含所有分支的消息，按创建顺序存储。 */
  messages: Message[]
  /** undefined 表示线性消息列表；null 表示空会话。 */
  rootMessageId?: string | null
  /** 新会话首轮固定的 RCC；历史数据和关闭记忆时创建的会话可以没有快照。 */
  rccSnapshot?: RccSnapshot | null
}

/** 会话列表元数据；消息只在打开会话时加载。 */
export type SessionSummary = Pick<Session, 'id' | 'folderId' | 'title' | 'createdAt' | 'updatedAt'>

/** 显式提取字段，避免将完整会话的消息带进列表。 */
export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  folderId: session.folderId,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
})
