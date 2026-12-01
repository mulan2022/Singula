import { BackupError, fail } from './history/errors.js'
import { ArchiveError, openArchive, readEntry } from './history/zipReader.js'
import { readMemory, saveChatMemory, type MemoryEntity, type MemorySection, type Observation } from './memory.js'
import { splitMemorySources } from './memorySources.js'

const sectionFiles = {
  personal: 'sections/personal_context.md',
  work: 'sections/work_context.md',
  thisMonth: 'sections/this_month.md',
  earlierMonths: 'sections/earlier_months.md',
  taste: 'sections/taste.md',
  tips: 'sections/memory_tips.md',
} as const satisfies Record<MemorySection, string>
const sectionPaths = Object.values(sectionFiles)
const archivedMonth = /^sections\/archived_month\/(\d{4}-\d{2})\/this_month\.md$/
const entityPath = /^entities\/([^/]+)\.md$/i
const pathIsSection = (path: string) => sectionPaths.some((file) => file === path)
const origin = (path: string) => 'kimi-memory-vault:' + path

const trimMemoryText = (text: string) => splitMemorySources(text).text.trim()
const appendText = (previous: string, incoming: string) =>
  !incoming || previous.includes(incoming) ? previous : [previous.trimEnd(), incoming].filter(Boolean).join('\n\n')

const splitMarkdown = (input: string) => {
  const text = input.replace(/\r\n/g, '\n')
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
  return { fields: header?.[1] ?? '', body: header ? text.slice(header[0].length) : text }
}

const unquote = (value: string) => value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2')

const parseEntity = (path: string, title: string, input: string): MemoryEntity | undefined => {
  const { fields, body } = splitMarkdown(input)
  const text = trimMemoryText(body)
  if (!text) { return undefined }
  const name = unquote(/^name:[ \t]*(.*)$/m.exec(fields)?.[1] ?? '') || title
  const aliasesField = /^aliases:[ \t]*([^\n]*)(\n(?:[ \t]*-[ \t]+[^\n]*(?:\n|$))*)?/m.exec(fields)
  const inline = aliasesField?.[1]?.trim()
  const aliases = inline?.startsWith('[') && inline.endsWith(']')
    ? inline.slice(1, -1).match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []
    : (aliasesField?.[2] ?? '').split('\n').flatMap((line) => /^[ \t]*-[ \t]+(.+)$/.exec(line)?.[1] ?? [])
  return { name, text, aliases: [...new Set(aliases.map(unquote).filter(Boolean))], source: origin(path) }
}

const readObservations = (input: string): Observation[] => {
  const observations: Observation[] = []
  let date: string | undefined
  let lines: string[] = []
  const flush = () => {
    const text = trimMemoryText(lines.join('\n'))
    if (text) {
      observations.push({ text, confidence: 'observed', source: origin('observations.md' + (date ? '#' + date : '')) })
    }
    lines = []
  }
  for (const line of splitMarkdown(input).body.split('\n')) {
    const bullet = /^[-*][ \t]+(.*)$/.exec(line)
    if (bullet) {
      flush()
      lines = [bullet[1]]
    } else if (/^#+[ \t]/.test(line)) {
      flush()
      date = /^#+[ \t]+(\d{4}-\d{2}-\d{2})\b/.exec(line)?.[1]
    } else if (lines.length) {
      lines.push(line)
    }
  }
  flush()
  return observations
}

const readVaultMarkdown = async (file: Blob) => {
  try {
    const entries = await openArchive(file)
    const roots: string[] = []
    for await (const entry of entries((path) => /(?:^|\/)sections\.yaml$/.test(path))) {
      const manifest = await (await readEntry(entry)).text()
      if (/^sections:[ \t]*$/m.test(manifest.replace(/\r\n/g, '\n')) &&
        sectionPaths.some((path) => manifest.includes(path))) {
        roots.push(entry.path.slice(0, -'sections.yaml'.length))
      }
    }
    if (roots.length !== 1) { return fail('memoryKimiImportInvalid') }
    const [root] = roots
    const markdown = new Map<string, string>()
    for await (const entry of entries((path) => {
      if (!path.startsWith(root)) { return false }
      const relative = path.slice(root.length)
      return pathIsSection(relative) || archivedMonth.test(relative) || entityPath.test(relative) ||
        relative === 'observations.md'
    })) {
      markdown.set(entry.path.slice(root.length), await (await readEntry(entry)).text())
    }
    return markdown
  } catch (error) {
    throw error instanceof ArchiveError ? new BackupError('memoryKimiImportInvalid') : error
  }
}

/** Read the entire vault before updating local memory. Existing user settings and pinned memory are kept. */
export const importKimiVault = async (file: Blob, folderId: string) => {
  const markdown = await readVaultMarkdown(file)
  const archives = [...markdown].flatMap(([path, value]) => {
    const month = archivedMonth.exec(path)?.[1]
    const body = trimMemoryText(value)
    return month && body ? [{ path, text: '## ' + month + '\n\n' + body }] : []
  }).sort((a, b) => a.path.localeCompare(b.path))
  const incomingObservations = readObservations(markdown.get('observations.md') ?? '')
  const incomingEntities = [...markdown].flatMap(([path, value]) => {
    const title = entityPath.exec(path)?.[1]
    const entity = title ? parseEntity(path, title, value) : undefined
    return entity ? [entity] : []
  })
  if (!incomingObservations.length && !incomingEntities.length &&
    !archives.length && !sectionPaths.some((path) => markdown.get(path)?.trim())) {
    return fail('memoryKimiImportInvalid')
  }

  const current = readMemory(folderId)
  const sections = { ...current.sections }
  const sectionSources = { ...current.sectionSources }
  const counts = { sections: 0, observations: 0, entities: 0 }
  for (const [key, path] of Object.entries(sectionFiles) as [MemorySection, string][]) {
    const text = trimMemoryText(markdown.get(path) ?? '')
    const values = [{ path, text }, ...(key === 'earlierMonths' ? archives : [])]
    const sources = new Set(sectionSources[key] ?? [])
    for (const item of values) {
      const next = appendText(sections[key], item.text)
      if (next !== sections[key]) {
        sections[key] = next
        sources.add(origin(item.path))
      }
    }
    if (sections[key] !== current.sections[key]) {
      counts.sections++
      sectionSources[key] = [...sources]
    }
  }
  const observations = [...current.observations]
  const observed = new Set(observations.map((item) => item.text.trim()))
  for (const item of incomingObservations) {
    if (!observed.has(item.text)) {
      observations.push(item)
      observed.add(item.text)
      counts.observations++
    }
  }
  const entities = [...current.entities]
  const indexByName = new Map(entities.map((item, index) => [item.name.trim().toLowerCase(), index]))
  for (const item of incomingEntities) {
    const key = item.name.toLowerCase()
    const index = indexByName.get(key)
    if (index === undefined) {
      indexByName.set(key, entities.length)
      entities.push(item)
      counts.entities++
    } else {
      const previous = entities[index]
      const aliases = [...new Set([...previous.aliases, ...item.aliases])]
      const text = appendText(previous.text, item.text)
      if (text !== previous.text || aliases.length !== previous.aliases.length) {
        entities[index] = { ...previous, text, aliases }
        counts.entities++
      }
    }
  }
  if (Object.values(counts).some(Boolean)) {
    saveChatMemory({ sections, sectionSources, observations, entities }, folderId)
  }
  return counts
}
