import type { ReactNode } from 'react'
import { readArchive, readEntry, type ArchiveSource } from '../../services/chat/history/zipReader.js'
import { readOfficeXml } from '../../services/chat/officeXml.js'
import { readWordBody } from '../../services/chat/textAttachments.js'

const attr = (element: Element, name: string) =>
  Array.from(element.attributes).find(item => item.localName === name)?.value ?? ''
const property = (node: Element, tag: string) => node.getElementsByTagNameNS('*', tag)[0]
const value = (node: Element, tag: string) => {
  const element = property(node, tag)
  return element ? attr(element, 'val') : ''
}

// Render a limited set of Word elements. Never inject XML, follow links or load external relationships.
export const wordView = async (source: ArchiveSource, signal: AbortSignal, url: (blob: Blob) => string) => {
  const root = await readWordBody(source, signal)
  const body = property(root, 'body')
  if (!body) { throw Error('Missing Word body') }
  const paths = new Map<string, string>()
  const images = new Map<string, string>()
  if (property(body, 'blip')) {
    for await (const entry of readArchive(source, path => path === 'word/_rels/document.xml.rels')) {
      const relations = await readOfficeXml(entry, signal)
      for (const item of relations.children) {
        const target = attr(item, 'Target')
        if (/^media\/[^/]+\.(?:png|jpe?g|gif|webp)$/i.test(target)) {
          paths.set('word/' + target, attr(item, 'Id'))
        }
      }
    }
    let remaining = 24 * 1024 * 1024
    for await (const entry of readArchive(source, path => paths.has(path))) {
      if (entry.size > remaining) { break }
      remaining -= entry.size
      const image = await readEntry(entry)
      signal.throwIfAborted()
      const id = paths.get(entry.path)
      if (id) { images.set(id, url(image)) }
    }
  }
  const render = (node: Element, key: number): ReactNode => {
    const children = () => Array.from(node.children, render)
    switch (node.localName) {
      case 'p': {
        const style = value(node, 'pStyle')
        const align = value(node, 'jc')
        const content = children()
        if (/^(title|heading1)$/i.test(style)) { return <h1 key={key}>{content}</h1> }
        if (/^heading/i.test(style)) { return <h2 key={key}>{content}</h2> }
        return <p key={key} style={{ textAlign: align === 'center' || align === 'right' ? align : 'start' }}>
          {property(node, 'numPr') ? '• ' : null}{content}
        </p>
      }
      case 'r': {
        const color = value(node, 'color')
        return <span key={key} style={{
          fontWeight: property(node, 'b') ? 'bold' : undefined,
          fontStyle: property(node, 'i') ? 'italic' : undefined,
          textDecoration: property(node, 'u') ? 'underline' : undefined,
          color: /^[0-9a-f]{6}$/i.test(color) ? '#' + color : undefined,
        }}>{children()}</span>
      }
      case 't': return node.textContent
      case 'tab': return '\t'
      case 'br': case 'cr': return <br key={key} />
      case 'tbl': return <table key={key}><tbody>{children()}</tbody></table>
      case 'tr': return <tr key={key}>{children()}</tr>
      case 'tc': return <td key={key}>{children()}</td>
      case 'drawing': {
        const ref = property(node, 'blip')
        const src = ref && images.get(attr(ref, 'embed'))
        return src ? <img key={key} alt="" src={src} /> : null
      }
      case 'hyperlink': case 'sdt': case 'sdtContent': case 'ins': return children()
      default: return null
    }
  }
  return Array.from(body.children, render)
}
