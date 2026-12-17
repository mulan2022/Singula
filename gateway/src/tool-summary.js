export const workspaceRelativePath = (reference, cwd) => {
  const raw = reference.trim().replace(/^file:\/\//iu, '').replace(/\\/g, '/')
  if (!raw || /^[a-z][a-z\d+.-]*:\/\//iu.test(raw)) { return '' }
  const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  let relative = raw
  if (/^(?:[A-Za-z]:\/|\/)/u.test(raw)) {
    const windows = /^[A-Za-z]:\//u.test(raw) || /^[A-Za-z]:\//u.test(normalizedCwd)
    const left = windows ? raw.toLowerCase() : raw
    const root = windows ? normalizedCwd.toLowerCase() : normalizedCwd
    const prefix = root.endsWith('/') ? root : `${root}/`
    if (!root || !left.startsWith(prefix)) { return '' }
    relative = raw.slice(prefix.length)
  }
  relative = relative.replace(/^(?:\.\/)+/u, '')
  if (!relative || /[:\u0000-\u001f]/u.test(relative) || relative.split('/').some((part) => !part || part === '..')) { return '' }
  return relative
}

// Opening titles are runtime-specific, especially for ACP. Never classify an
// MCP tool as a local edit merely because its arguments include a path.
const profiles = {
  codex: { imageview: 'view_image', imagegeneration: 'view_image' },
  claude: { notebookedit: 'Edit', read: 'Read', multiedit: 'MultiEdit' },
  kimi: { readmediafile: 'view_image', readfile: 'Read', strreplacefile: 'Edit', writefile: 'Write', shell: 'shell' },
  antigravity: { read_file: 'Read', view_file: 'Read', view_file_outline: 'Read', run_command: 'shell', run_terminal_command: 'shell',
    replace_file_content: 'Edit', multi_replace_file_content: 'MultiEdit', write_to_file: 'Write', generate_image: 'view_image' },
  dsh: { pwsh: 'shell', powershell: 'shell', read_image: 'view_image', read: 'Read', edit: 'Edit' },
}
function canonical(agent, name, category) {
  const key = name.toLowerCase()
  const profile = profiles[agent]
  if (profile && Object.hasOwn(profile, key)) return profile[key]
  if (agent === 'kimi' || agent === 'antigravity') {
    if (category === 'execute' || key === 'execute') return 'shell'
    if (category === 'edit') return 'Edit'
    if (category === 'read') return 'Read'
  }
  return name
}

const asObject = (value) =>
  value && typeof value === 'object' ? value : {}
const str = (value) => typeof value === 'string' ? value : ''
const lines = (value, sign) => value ? value.replace(/\r?\n$/u, '').split(/\r?\n/u).map(line => sign + line) : []
const imagePath = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/iu

export function describeTool(detail, cwd, agent = '') {
  const { input, output } = detail
  const name = canonical(agent, detail.name, detail.category)
  let parsed
  try { parsed = JSON.parse(input) } catch { /* Plain commands and partial arguments. */ }
  const args = asObject(parsed)
  const path = str(args.file_path || args.path || args.filePath || args.image_path || args.AbsolutePath || args.Path || args.TargetFile || args.target_file || args.FilePath || args.file || args.filepath)
  const command = /^(?:commandExecution|bash|shell|execute_command|exec_command|run_shell_command|terminal)$/iu.test(name)
  const label = (command ? str(args.command || args.cmd || args.CommandLine || args.command_line) || input : path || str(args.query || args.pattern)).trim()
  const patches = new Map()
  const pictures = detail.images.map(src => ({ src }))
  const addImage = (raw) => {
    const path = workspaceRelativePath(raw, cwd)
    if (path && imagePath.test(path) && !pictures.some(pic => pic.path === path)) { pictures.push({ path }) }
  }
  const addPatch = (raw, kind, diff) => {
    const path = workspaceRelativePath(raw, cwd)
    if (!path) { return }
    if (imagePath.test(path) && kind !== 'deleted' && !detail.images.length) { addImage(path) }
    patches.set(path, { path, kind, diff: diff || patches.get(path)?.diff || '' })
  }
  if (name === 'fileChange' && Array.isArray(parsed)) {
    for (const entry of parsed) {
      const file = asObject(entry)
      const kind = str(asObject(file.kind).type || file.kind)
      const diff = str(file.diff)
      const added = kind === 'add' || kind === 'added'
      const deleted = kind === 'delete' || kind === 'deleted'
      addPatch(str(file.path), added ? 'added' : deleted ? 'deleted' : 'modified',
        (added || deleted) && !/^(@@ |diff --git |--- )/mu.test(diff) ? lines(diff, added ? '+' : '-').join('\n') : diff)
    }
  } else if (/^apply_patch$/iu.test(name)) {
    const raw = (str(args.patch || args.input) || input).replace(/\r\n/gu, '\n')
    if (raw.trimEnd().endsWith('*** End Patch')) {
      for (const m of raw.matchAll(/^\*\*\* (Add|Delete|Update) File: ([^\n]+)\n([\s\S]*?)(?=^\*\*\* (?:Add File|Delete File|Update File|End Patch))/gmu)) {
        addPatch(m[2], m[1] === 'Add' ? 'added' : m[1] === 'Delete' ? 'deleted' : 'modified', m[3].replace(/\n$/u, ''))
      }
    }
  } else if (path && /^(?:edit|multiedit|write|write_file|edit_file|replace|str_replace_editor)$/iu.test(name)) {
    const chunks = args.edits ?? args.ReplacementChunks ?? args.Replacements
    const edits = Array.isArray(chunks) ? chunks.map(asObject) : [args]
    const diff = edits.flatMap(edit => [
      ...lines(str(edit.old_string ?? edit.oldString ?? edit.TargetContent ?? edit.Target ?? edit.old_text), '-'),
      ...lines(str(edit.new_string ?? edit.newString ?? edit.ReplacementContent ?? edit.Replacement ?? edit.new_text), '+'),
    ]).join('\n')
    addPatch(path, 'modified', edits.some(edit => edit.replace_all || edit.replaceAll || edit.AllowMultiple) ? '' : diff)
  }
  if (command && detail.ok && /Success\. Updated the following files:/u.test(output)) {
    for (const m of output.matchAll(/^([AMD]) (.+)$/gmu)) {
      addPatch(m[2].trim(), { A: 'added', M: 'modified', D: 'deleted' }[m[1]], '')
    }
  }
  for (const change of detail.changes ?? []) {
    addPatch(change.path, change.kind, '')
  }
  if (!detail.images.length) {
    if (/image|^read$/iu.test(name)) { addImage(path || input) }
    // Only accept explicit image references, never scan commands for arbitrary files.
    for (const match of output.matchAll(/!\[[^\]\n]*\]\(<?([^)\n>]+)>?\)|^(?:[^\r\n:]+:\s+)?((?:[a-z]:[\\/]|\.?\/)?[^\n\r<>|"]+\.(?:png|jpe?g|webp|gif|avif|svg))\r?$/gimu)) {
      if (pictures.length >= 12) { break }
      addImage(match[1] || match[2])
    }
  }
  const kind = command ? 'command' : patches.size ? 'edit' : pictures.length ? 'image'
    : /^read$/iu.test(name) ? 'read' : 'tool'
  return { command, kind, label: label.slice(0, 256), pictures, patches: [...patches.values()] }
}
