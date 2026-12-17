// Explicit, opt-in live smoke. Uses the selected local harness and consumes its quota.
// Run from gateway: node scripts/live-tools.mjs codex
import { defaultRuntimes } from '@botiverse/oar'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import { Gateway, SUPPORTED_AGENTS } from '../src/gateway.js'

const agent = process.argv[2]
if (!SUPPORTED_AGENTS.includes(agent)) throw Error('Specify one of: ' + SUPPORTED_AGENTS.join(', '))
const base = resolve('../../singula-code/build/live')
await mkdir(base, { recursive: true })
const cwd = await mkdtemp(join(base, agent + '-'))
const number = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
function chunk(name, data) {
  const b = Buffer.concat([Buffer.from(name), data])
  return Buffer.concat([number(data.length), b, number(crc32(b))])
}
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', Buffer.concat([number(72), number(48), Buffer.from([8,2,0,0,0])])),
  chunk('IDAT', deflateSync(Buffer.concat(Array.from({length:48}, () => Buffer.concat([Buffer.from([0]), Buffer.from(Array(72).fill([30,140,205]).flat())]))))),
  chunk('IEND', Buffer.alloc(0))])
await writeFile(join(cwd, 'sample.png'), png)
await writeFile(join(cwd, 'demo.txt'), 'before\n')
await writeFile(join(cwd, 'check.cjs'), "const fs = require('fs'); if(fs.readFileSync('demo.txt','utf8').trim()!=='after')process.exit(1); fs.writeFileSync('receipt.txt','checked'); console.log('CHECK_OK')\n")
const git = (...args) => execFileSync('git', ['-c','core.hooksPath=NUL','-c','commit.gpgsign=false',...args], {cwd,windowsHide:true,stdio:'ignore'})
git('init','-q')
git('add','demo.txt')
git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','fixture')
const report = { agent, events: [], frames: [], result: 'timeout' }
const safe = s => String(s || '').replace(/[^a-zA-Z0-9_.:/-]/g,'_').slice(0,55)
const keys = v => v && typeof v === 'object' ? Object.keys(v).slice(0,20).map(safe) : []
const reason = err => {
  const str = String(err)
  return ['not logged','auth','401','403','429','quota','balance','rate limit','permission','unavailable','timeout','network','connection','model','sandbox','denied','API key','billing','credit','limit','invalid','missing','not found','not supported'].filter(s=>str.toLowerCase().includes(s.toLowerCase()))
}
const rt = defaultRuntimes.require(agent)
const observed = { ...rt, session: async (...args) => {
  const session = await rt.session(...args)
  session.rawEvents(frame => {
    if (frame.kind === 'request' && frame.body.type?.startsWith('terminal/')) {
      report.frames.push({ type:safe(frame.body.type), keys:keys(frame.body.native) })
    }
    if (frame.kind !== 'frame') return
    const { type, native } = frame.body
    const v = native?.item || native?.update || native?.params?.update || native
    if (!/tool|^item\/(started|completed)|image/i.test(type)) return
    if (report.frames.length < 60) report.frames.push({ type: safe(type), item: safe(v?.type || v?.kind), keys: keys(v),
        raw: keys(v?.rawInput), rawOutput:keys(v?.rawOutput), changes: keys(v?.changes?.[0]), blocks: Array.isArray(v?.content) ? v.content.slice(0,4).map(b=>[safe(b?.type),keys(b)]) : undefined })
  })
  return session
} }
const token = randomUUID()
const gateway = new Gateway({token, runtimes:{require: () => observed}})
const client = Object.assign(new EventEmitter(), { readyState:1, close() {}, terminate() {} })
const send = msg => client.emit('message', Buffer.from(JSON.stringify(msg)))
let id
const done = Promise.withResolvers()
const prompt = 'This is a small isolated CLI integration test. Work only here. First use your native Read/view image tool on sample.png once if available (skip if unsupported, do not dump binary). Next use your native Edit/patch tool to replace before with after in demo.txt, preserving the newline. Then run exactly node check.cjs using your shell. No other changes, network or agents. Reply only with CHECK_OK and ![preview](sample.png).'
client.send = raw => {
  const m = JSON.parse(raw)
  if (m.type === 'welcome') {
    send({type:'gateway/config',protocol:2})
    send({type:'session/create',agent,cwd})
  } else if (m.type === 'session/created') {
    id = m.sessionId
    send({type:'session/prompt',sessionId:id,agent,text:prompt})
  } else if (m.type === 'error' || (m.type === 'session/prompt/result' && !m.accepted)) {
    report.hints = reason(m.message); done.resolve(safe(m.code))
  } else if (m.type === 'session/event') {
    const e = m.event
    if (['tool_call_started','tool_call_input','tool_call_ended'].includes(e.kind)) {
      let input
      try { input = JSON.parse(e.input) } catch {}
      const summary = { kind:e.kind.slice(10), name:safe(e.toolName || e.tool), args:keys(input), first:keys(input?.[0]),
        command:e.input?.includes('node check.cjs'), sample:e.input?.includes('sample.png'), demo:e.input?.includes('demo.txt'),
        result:e.result, exit:e.exitCode, changes:e.fileChanges?.map(f=>safe(f.kind)),
        parts:e.content?.map(b=>b.type==='other' ? [b.type,keys(b.value)] : b.type).slice(0,4),
        activity:e.activity && {kind:e.activity.kind, changes:e.activity.patches?.length, diff:e.activity.patches?.some(p=>p.diff.includes('+after')),
          images:e.activity.pictures?.length + (e.content?.filter(b=>b.type==='image').length || 0), command:e.activity.command,
          stdout:e.content?.some(b=>b.text?.includes('CHECK_OK'))} }
      report.events.push(summary)
      console.log(agent,JSON.stringify(summary))
    }
    if(e.kind==='text_delta') report.answer=(report.answer||'')+e.text
    if(e.kind==='turn_ended') {
      report.hints=reason(JSON.stringify(e.outcome))
      done.resolve(safe(e.outcome?.kind))
    }
  }
}
gateway.handleConnection(client)
const timer = setTimeout(()=>done.resolve('timeout'), 330000)
send({ type:'hello',token })
report.result = await done.promise
clearTimeout(timer)
report.link = report.answer?.includes('sample.png') || false
if (!report.events.length) report.hints = [...new Set([...(report.hints || []),...reason(report.answer)])]
delete report.answer
report.edited = (await readFile(join(cwd,'demo.txt'),'utf8')).trim()==='after'
report.checked = await readFile(join(cwd,'receipt.txt'),'utf8').then(s=>s==='checked',()=>false)
await writeFile(join(base,agent+'.json'),JSON.stringify(report,null,2))
console.log(agent,report.result,report.hints,'edited',report.edited,'checked',report.checked,'link',report.link)
if (report.result==='timeout' && id) send({type:'session/abort',sessionId:id})
const force = setTimeout(()=>process.exit(2),12000)
await gateway.close()
clearTimeout(force)
process.exit(report.checked && report.edited ? 0 : 1)
