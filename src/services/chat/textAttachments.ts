import { DOCX_MIME, PYTHON_MIME, XLSX_MIME, type LocalTextMime } from '../attachments.js'
import { readArchive, type ArchiveSource } from './history/zipReader.js'
import { decodeText, readOfficeXml } from './officeXml.js'
import { readSpreadsheetText } from './spreadsheetAttachments.js'

const DOCX_BODY = 'word/document.xml'
const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
])

const PYTHON_ENCODING_COMMENT = /^[ \t\f]*#.*?coding[=:][ \t]*([-\w.]+)/
const PYTHON_ENCODING_LABELS: Readonly<Record<string, string>> = {
  'utf-8-sig': 'utf-8',
  cp932: 'shift_jis',
  cp936: 'gbk',
  cp949: 'euc-kr',
  cp950: 'big5',
}

const decodePythonText = (bytes: Uint8Array, partial: boolean): string => {
  const hasBom = (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    || (bytes[0] === 0xff && bytes[1] === 0xfe)
    || (bytes[0] === 0xfe && bytes[1] === 0xff)
  if (hasBom) {
    return decodeText(bytes, partial)
  }

  // The declaration itself is ASCII. Read it before strictly decoding the source.
  const [first = '', second = ''] = new TextDecoder().decode(bytes).split(/\r\n|\r|\n/, 2)
  const declaration = PYTHON_ENCODING_COMMENT.exec(first)
    ?? (/^[ \t\f]*(?:#|$)/.test(first) ? PYTHON_ENCODING_COMMENT.exec(second) : null)
  const decode = (label: string) => new TextDecoder(label, { fatal: true }).decode(bytes, { stream: partial })
  if (!declaration) {
    try {
      return decodeText(bytes, partial)
    } catch {
      return decode('gb18030')
    }
  }

  const encoding = declaration[1].toLowerCase().replaceAll('_', '-')
  if (/^(?:latin-?1|iso-?8859-1|l1|cp819|iso8859)$/.test(encoding)) {
    // TextDecoder treats ISO-8859-1 as Windows-1252.
    return Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')
  }
  if (/^(?:ascii|us-ascii)$/.test(encoding)) {
    if (bytes.some((byte) => byte > 0x7f)) {
      throw new Error('Invalid ASCII Python source')
    }
    return decode('utf-8')
  }
  const label = encoding.replace(/^cp(125[0-8])$/, 'windows-$1')
  return decode(PYTHON_ENCODING_LABELS[label] ?? label)
}

const excerpt = (text: string, limit: number, partial = false) => ({
  text: text.length > limit ? text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') : text,
  truncated: partial || text.length > limit,
})

export const readWordBody = async (file: ArchiveSource, signal: AbortSignal) => {
  for await (const entry of readArchive(file, (path) => path === DOCX_BODY)) {
    return readOfficeXml(entry, signal)
  }
  throw new Error('Word document body is missing')
}

const readWordText = async (file: ArchiveSource, limit: number, signal: AbortSignal) => {
  const root = await readWordBody(file, signal)
  const namespace = root.namespaceURI ?? ''
  const body = root.getElementsByTagNameNS(namespace, 'body')[0]
  if (root.localName !== 'document' || !WORD_NAMESPACES.has(namespace) || !body) {
    throw new Error('Invalid Word document body')
  }

  const walker = root.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_ELEMENT)
  const parts: string[] = []
  let length = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node as Element
    if (element.namespaceURI !== namespace) {
      continue
    }
    const tag = element.localName
    const text = tag === 't' ? element.textContent ?? ''
      : tag === 'tab' ? '\t'
      : tag === 'br' || tag === 'cr' || (tag === 'p' && length > 0) ? '\n' : ''
    if (text) {
      // Keep one extra code unit to detect truncation and protect surrogate pairs.
      parts.push(text.slice(0, limit + 1 - length))
      length += text.length
      if (length > limit) {
        break
      }
    }
  }
  return excerpt(parts.join(''), limit)
}

export const readTextAttachment = async (file: ArchiveSource, mime: LocalTextMime, limit: number, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (limit <= 0) {
    return { text: '', truncated: file.size > 0 }
  }
  if (mime === DOCX_MIME) {
    return readWordText(file, limit, signal)
  }
  if (mime === XLSX_MIME) {
    return readSpreadsheetText(file, limit, signal)
  }
  const end = Math.min(file.size, limit * 4 + 4)
  const bytes = file instanceof Blob ? new Uint8Array(await file.slice(0, end).arrayBuffer()) : await file.read(0, end)
  signal.throwIfAborted()
  const partial = bytes.length < file.size
  const text = mime === PYTHON_MIME ? decodePythonText(bytes, partial) : decodeText(bytes, partial)
  return excerpt(text, limit, partial)
}
