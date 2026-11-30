import { generateChatImage, type ImageGenerationSettings } from '../api/imageGeneration.js'
import type { ClientTool, ToolUseBlock } from '../api/types.js'
import type { FileAttachment, Message, UserMessage } from './types.js'

const text = (description: string) => ({ type: 'string' as const, description })
const define = (name: string, description: string, properties: ClientTool['input_schema']['properties']): ClientTool => ({
  name, description,
  input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
})

const filename = text('Short filename without an extension, in the user’s language.')
const tableData = text('A JSON-encoded array of row arrays. Use strings, numbers, booleans or null for cells. Include the header row.')
const spreadsheet = define('create_spreadsheet', 'Create and attach a simple downloadable Excel workbook.', {
  filename, rows_json: tableData,
})
const documentFile = define('create_document', 'Create and attach a simple downloadable Word document.', {
  filename, title: text('Document title.'), body: text('Plain text, with each paragraph on a new line.'),
})
const chart = define('create_chart', 'Draw a bar or line chart from numeric data and attach it as a PNG image.', {
  filename, title: text('Chart title.'), kind: { type: 'string', enum: ['line', 'bar'] },
  rows_json: text('A JSON-encoded array of rows. First row is headers, first column is the category label; remaining columns contain numbers.'),
})
const image = define('generate_image', 'Generate an image from a text prompt and attach it. Call only when explicitly requested in the user’s current message. Use create_chart for numerical charts.', {
  filename, prompt: text('Describe the requested image, including any text that should appear in it.'),
})

export const chatArtifactTools = (imageEnabled: boolean, referenceLimit: number) => {
  const tools = [spreadsheet, documentFile, chart]
  if (imageEnabled) {
    tools.push(referenceLimit ? {
      ...image,
      input_schema: { ...image.input_schema, properties: { ...image.input_schema.properties,
        reference_ids: { type: 'array', items: { type: 'string' }, maxItems: referenceLimit,
          description: 'Use the exact available reference IDs in the order requested. Omit for text-only generation.' },
      } },
    } : image)
  }
  return tools
}
export const imageGenerationToolName = image.name

export const chatImageReferences = (history: Message[], question?: UserMessage) => {
  const references = new Map<string, { file: FileAttachment; source: string }>()
  const seen = new Set<string>()
  const messages = question ? [...history, question] : history.slice()
  for (const message of messages.reverse()) {
    if (message.role === 'assistant' && message.stopReason === 'refusal') { continue }
    for (const file of message.files ?? []) {
      if (!file.isImage || seen.has(file.id)) { continue }
      seen.add(file.id)
      const source = message === question ? 'current user message' : message.role === 'user' ? 'earlier user message' : 'earlier generated image'
      references.set(`image_${references.size + 1}`, { file, source })
      if (references.size === 20) { return references }
    }
  }
  return references
}

export const readChatImageReferences = async (
  call: ToolUseBlock,
  references: ReturnType<typeof chatImageReferences>,
  limit: number,
  loadFile: (id: string) => Promise<Blob | undefined>
): Promise<Blob[]> => {
  const ids = (call.input as { reference_ids?: unknown } | null)?.reference_ids
  if (ids === undefined) { return [] }
  if (!Array.isArray(ids) || ids.length > limit || ids.some((id) => typeof id !== 'string')) {
    throw new Error('Use only the available reference image IDs and respect the image channel’s limit.')
  }
  const files = [...new Set(ids as string[])].map((id) => references.get(id)?.file)
  const images = await Promise.all(files.map((file) => file ? loadFile(file.id) : undefined))
  if (!images.every((blob): blob is Blob => !!blob?.size)) {
    throw new Error('A selected reference image is unavailable in this chat. Ask the user to reattach it. Do not substitute text-only generation.')
  }
  return images
}

const field = (input: Record<string, unknown>, name: string, limit: number) => {
  const value = input[name]
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new Error(`Provide a non-empty ${name} of at most ${limit} characters.`)
  }
  return value.trim()
}

type Cell = string | number | boolean | null
const isCell = (value: unknown): value is Cell => value === null || typeof value === 'string' ||
  typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))

const readRows = (value: string): Cell[][] => {
  let rows: unknown
  try {
    rows = JSON.parse(value)
  } catch {
    throw new Error('rows_json must be valid JSON.')
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 300 || !rows.every((row: unknown) =>
    Array.isArray(row) && row.length && row.length <= 24 && row.every(isCell))) {
    throw new Error('Provide up to 300 rows with up to 24 plain cells each.')
  }
  return rows as Cell[][]
}

const drawChart = async (args: Record<string, unknown>, signal: AbortSignal) => {
  const [header, ...rows] = readRows(field(args, 'rows_json', 10_000))
  const kind = args.kind
  if ((kind !== 'line' && kind !== 'bar') || header.length < 2 || header.length > 9 || !rows.length || rows.length > 100 ||
      rows.some((row) => row.length !== header.length || row.slice(1).some((value) => typeof value !== 'number'))) {
    throw new Error('A chart needs a header, 1–100 label rows and 1–8 numeric series.')
  }
  const title = field(args, 'title', 150)
  const { default: Chart } = await import('chart.js/auto')
  signal.throwIfAborted()
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 600
  const rendered = new Chart(canvas, {
    type: kind,
    data: {
      labels: rows.map(([label]) => String(label ?? '')),
      datasets: header.slice(1).map((label, index) => ({
        label: String(label ?? ''), data: rows.map((row) => row[index + 1] as number),
      })),
    },
    options: { responsive: false, animation: false, devicePixelRatio: 1, plugins: { title: { display: true, text: title } } },
    plugins: [{
      id: 'whiteBackground',
      beforeDraw: ({ ctx, width, height }) => {
        ctx.save()
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, width, height)
        ctx.restore()
      },
    }],
  })
  try {
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
      if (blob) { resolve(blob) } else { reject(new Error('Could not render the chart.')) }
    }, 'image/png'))
  } finally {
    rendered.destroy()
  }
}

const makeSpreadsheet = async (input: Record<string, unknown>) => {
  const rows = readRows(field(input, 'rows_json', 10_000))
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Data')
  sheet.addRows(rows)
  sheet.getRow(1).font = { bold: true }
  sheet.columns.forEach((column) => { column.width = 20 })
  return new Blob([await workbook.xlsx.writeBuffer() as unknown as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

const makeDocument = async (input: Record<string, unknown>) => {
  const title = field(input, 'title', 160)
  const body = field(input, 'body', 8_000)
  const { Document, HeadingLevel, Packer, Paragraph } = await import('docx')
  return Packer.toBlob(new Document({ sections: [{ children: [
    new Paragraph({ text: title, heading: HeadingLevel.TITLE }),
    ...body.split(/\r?\n/).map((line) => new Paragraph(line)),
  ] }] }))
}

export const makeChatArtifact = async (
  call: ToolUseBlock, settings: ImageGenerationSettings | null, signal: AbortSignal, references: Blob[]
) => {
  const input = call.input && typeof call.input === 'object' ? call.input as Record<string, unknown> : {}
  const cleaned = Array.from(field(input, 'filename', 100), (char) => char.charCodeAt(0) < 32 ? '_' : char).join('')
  const name = cleaned.replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+|[ .]+$/g, '') || 'attachment'
  const output = call.name === spreadsheet.name ? { blob: await makeSpreadsheet(input), extension: 'xlsx' }
    : call.name === documentFile.name ? { blob: await makeDocument(input), extension: 'docx' }
      : call.name === chart.name ? { blob: await drawChart(input, signal), extension: 'png' }
        : settings ? await generateChatImage(settings, field(input, 'prompt', 4_000), signal, references) : null
  signal.throwIfAborted()
  if (!output) {
    throw new Error('Configure an image provider in Model Settings first.')
  }
  const suffix = `.${output.extension}`
  return { name: name.toLowerCase().endsWith(suffix) ? name : name + suffix, blob: output.blob }
}
