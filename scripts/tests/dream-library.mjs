// Run with Node 24+. Exercise the real memory, Dream, storage and tool code, without network or device access.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'

const entries = new Map()
globalThis.localStorage = {
  getItem: key => entries.get(key) ?? null,
  setItem: (key, value) => entries.set(key, value),
  removeItem: key => entries.delete(key),
}
const history = []
const requests = []
let respond
const wire = []
const calls = (...inputs) => ({ calls: inputs })
const lastResult = body => body.messages.at(-1).content
globalThis.fixtures = {
  history,
  async *stream(key, body) {
    const input = JSON.parse(body.messages[0].content)
    assert.deepEqual(body.tools.map(tool => tool.name), ['mem_entity'])
    assert(input.entityCatalog.every(card => Object.keys(card).sort().join(',') === 'aliases,name'))
    requests.push(input)
    wire.push(structuredClone(body))
    const result = respond(input, body)
    if (result.calls) {
      yield {type:'content_block_start', index:0, content_block:{type:'text', text:''}}
      yield {type:'content_block_delta', index:0, delta:{type:'text_delta', text:'reading cards'}}
      for (const [i, item] of result.calls.entries()) {
        const index = i + 1
        const name = item.tool ?? 'mem_entity'
        const id = 'lookup-' + wire.length + '-' + index
        yield {type:'content_block_start',index,content_block:{type:'tool_use',name,id,input:{}}}
        const payload = JSON.stringify(item)
        for (const partial_json of [payload.slice(0,3),payload.slice(3)]) {
          yield {type:'content_block_delta',index,delta:{type:'input_json_delta',partial_json}}
        }
        yield {type:'content_block_stop',index}
      }
      yield {type:'message_delta',delta:{stop_reason:'tool_use'}}
    } else {
      yield {type:'content_block_start',index:0,content_block:{type:'text',text:''}}
      yield {type:'content_block_delta',index:0,delta:{type:'text_delta',text:JSON.stringify(result)}}
      yield {type:'message_delta',delta:{stop_reason:'end_turn'}}
    }
    yield {type:'message_stop'}
  },
}
const flash = {provider:'deepseek',model:'deepseek-flash',base:'https://api.deepseek.com'}
const config = {apiKey:'mock',providerProfiles:{}, selectedModel:flash, dreamModel:flash}
globalThis.fixtures.config = config
const mocks = {
  '../api/providerClient.js': 'export const streamProviderMessage = (...args) => globalThis.fixtures.provider(...args)',
  './store.js': "export const useChatStore = {getState:()=>({ready:true,streaming:{},sessions:[],activeFolderId:'test'}),subscribe:()=>()=>{}}",
  '../api/client.js': 'export class ApiError extends Error {} export const streamMessage = globalThis.fixtures.stream',
  '../api/errors.js': 'export const isRetryableApiError = () => false',
  '../settings.js': "export const useSettings = {getState: () => globalThis.fixtures.config}, getProviderKey = (s,p) => p === 'deepseek' ? s.apiKey ?? '' : s.providerProfiles[p]?.apiKey ?? ''",
  './db.js': "export const loadSessionSummaries = () => [{id:'chat'}], loadSession = () => ({id:'chat',title:'demo',updatedAt:Date.now()})",
  './branches.js': 'export const getVisibleMessages = () => globalThis.fixtures.history',
  './reply.js': 'export const getReplyText = () => ""',
  './semanticRecall.js': 'export const semanticSearch = async () => undefined',
  './memoryTranscript.js': 'export const MAX_CONTEXT_MESSAGES=10, fetchTranscript=()=>{}, transcriptSearchDocuments=async()=>[]',
}
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes('/src/services/chat/')) {
      const code = mocks[specifier] ?? (specifier.endsWith('.md')
        ? 'export default ' + JSON.stringify(readFileSync(new URL(specifier,context.parentURL),'utf8')) : null)
      if (code) { return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) } }
      if (specifier.startsWith('.') && specifier.endsWith('.js')) {
        return next(specifier.slice(0,-3)+'.ts', context)
      }
    }
    return next(specifier, context)
  },
})
const { readMemory, saveChatMemory, buildChatMemoryFrame, isObservationActive } =
  await import('../../src/services/chat/memory.ts')
const { executeMemoryTool } = await import('../../src/services/chat/memoryTools.ts')
const { runDream, dreamPendingCount, useDreamState } = await import('../../src/services/chat/dream.ts')
const folder = 'test'
const {setActiveFolderId} = await import('../../src/services/chat/folderStorage.ts')
setActiveFolderId(folder, false)
const load = () => readMemory(folder)
const add = content => history.push({ role: 'user', content, id: String(history.length), createdAt: Date.now() })
const run = () => runDream(folder, undefined, { sessionIds: ['chat'] })
const tool = (name, input) => executeMemoryTool(folder, { name, input }, {
  signal: new AbortController().signal, sessionId: 'chat', question: { content: '请记住并更新实体和观察', id:'manual' },
})
const old = Date.now() - 31 * 86400000
const observations = Array.from({ length: 130 }, (_, i) => ({
  text: 'item' + i, confidence: 'observed', weight: 2, source:'old:' + i, lastSeenAt: Date.now(),
}))
observations[0] = { ...observations[0], text:'prefers seasonal tea', lastSeenAt:old, weight:9 }
observations[1] = { ...observations[1], text:'dormant', lastSeenAt:old }
const entities = Array.from({ length: 130 }, (_, i) => ({
  name:'project'+i, text:'private'+i, aliases:[], source:'other:'+i,
}))
const detail = 'archive-'.repeat(200) + 'hidden-detail'
entities.push({ name:'B', aliases:['小乙'], text:detail, source:'old:b' })
saveChatMemory({enabled:true, observations, entities, sections:{ ...load().sections, thisMonth:'本月喜欢B' }}, folder)
assert.equal(load().entities.length,131)
assert.equal(load().entities.at(-1).text,detail)
assert.equal(readMemory('another').entities.length,0)
const longPinned = '手写常驻内容'.repeat(2400) + '\n\n' + '常驻条目\n'.repeat(55) + '最后一条'
saveChatMemory({pinned:longPinned},folder)
assert.equal(load().pinned,longPinned)
const pinnedFrame = await buildChatMemoryFrame(folder,'chat',null,[],'近况')
assert.equal(JSON.parse(pinnedFrame.payload).vault.pinned,longPinned)
const appended = '补充'.repeat(350)
assert((await tool('mem_remember',{text:appended})).ok)
assert.equal(load().pinned,longPinned+'\n'+appended)
assert((await tool('mem_remember',{text:'替换内容',replace:appended})).ok)
assert.equal(load().pinned,longPinned+'\n替换内容')
assert.equal(readMemory('another').pinned,'')
saveChatMemory({pinned:''},folder)
console.log('PASS long pinned memory storage, full chat injection, append and replacement beyond 50 lines')
const frame = await buildChatMemoryFrame(folder,'chat',null,[],'聊聊近况')
const payload = JSON.parse(frame.payload)
assert.deepEqual(payload.entities,[{ name:'B', tool:'mem_entity' }])
assert.equal(payload.vault.observations.length,12)
assert(!/hidden-detail|archive-|seasonal|dormant|private/.test(frame.payload))
assert.equal(await buildChatMemoryFrame(folder,'chat',null,[frame],'USB'),undefined)
const alias = await buildChatMemoryFrame(folder,'chat',null,[frame],'小乙呢')
assert.deepEqual(JSON.parse(alias.payload).entities,payload.entities)
assert(!alias.payload.includes('hidden-detail'))
const search = await tool('mem_search',{ query:'hidden-detail' })
assert(search.data.some(item => item.name === 'B'))
assert(!JSON.stringify(search).includes('hidden-detail'))
assert.equal((await tool('mem_entity',{name:'小乙'})).data[0].text,detail)
assert((await tool('mem_entity_upsert',{name:'new name',text:'new paragraph'})).ok)
assert((await tool('mem_observe',{text:'chooses notebooks',confidence:'observed'})).ok)
assert.equal(load().observations.length,131)
assert.equal(load().entities.length,132)
add('本月喜欢B。prefers seasonal tea')
saveChatMemory({entities:[{name:'another-folder',aliases:[],text:'hidden',source:'s'}]},'another')
respond = (input,body) => {
  assert.equal(input.entityCatalog.length,132)
  assert(!input.entityCatalog.some(card => card.name === 'another-folder'))
  assert(input.entityCatalog.some(card => card.name === 'project129'))
  assert(input.entityCatalog.some(card => card.name === 'B' && card.aliases.includes('小乙')))
  if (body.messages.length === 1) { return calls({name:'小乙'},{name:'another-folder'},{tool:'mem_forget',name:'B'}) }
  if (body.messages.length === 3) {
    const [card,missing,denied] = lastResult(body)
    assert.equal(card.tool_use_id,body.messages[1].content[1].id)
    assert.equal(JSON.parse(card.content).text,detail)
    assert(missing.is_error && denied.is_error)
    assert.equal(useDreamState.getState().progress.cards,1)
    return calls({name:'project128'})
  }
  assert.equal(body.messages.length,5)
  assert.equal(JSON.parse(lastResult(body)[0].content).text,'private128')
  if (input.turns) {
    assert(input.existingObservations.length <= 16)
    return { digest:'sample',findings:[
      {source:'chat:0',section:'entity',name:'B',text:'第二段'},
      {source:'chat:0',section:'observation',text:'prefers seasonal tea'},
    ] }
  }
  assert(input.oldVault.observations.length <= 16)
  const sleeping = input.oldVault.observations.find(item => item.text === 'prefers seasonal tea')
  assert(sleeping.dormant)
  return {
    sections:{},
    observations:[{ref:sleeping.ref,source:'chat:0',text:'prefers seasonal tea in winter'},
      {source:'chat:0',text:'independent habit'}],
    entities:[{source:'chat:0',name:'小乙',text:'第二段'},{source:'chat:0',name:'C',text:'fresh card'}],
  }
}
assert.equal(await run(),'saved',useDreamState.getState().detail)
assert.equal(wire.length,6)
for (let i of [1,2,4,5]) {
  const previous = wire[i-1], current = wire[i]
  assert.deepEqual(current.messages.slice(0,-2),previous.messages)
  assert.equal(current.system,previous.system)
  assert.deepEqual(current.tools,previous.tools)
}
const updated = load()
assert.equal(updated.entities.length,133)
assert.equal(updated.observations.length,132)
assert.equal(updated.entities.find(item=>item.name==='B').text,detail+'\n第二段')
assert.deepEqual(updated.entities.find(item=>item.name==='B').sources, ['chat:0','old:b'])
assert(!JSON.stringify(await tool('mem_entity',{name:'B'})).includes('old:b'))
assert.equal(updated.entities.find(item=>item.name==='project129').text,'private129')
const awake = updated.observations.find(item => item.text.includes('winter'))
assert.equal(awake.weight,10)
assert(isObservationActive(awake))
assert(!isObservationActive(updated.observations.find(item=>item.text==='dormant')))
assert(!/private129|archive-|hidden-detail/.test(JSON.stringify(requests)))
assert.equal(await dreamPendingCount(folder),0)
add('no new facts')
respond = () => ({digest:'none',findings:[]})
assert.equal(await run(),'unchanged')
assert.deepEqual(load().entities,updated.entities)
assert.deepEqual(load().observations,updated.observations)
// The agent can correct only a unique passage from a fully inspected card.
add('second detail was corrected')
const finding = {source:'chat:2',section:'entity',name:'B',text:'revised'}
const draft = {digest:'changed',findings:[finding]}
const correction = { sections:{}, observations:[], entities:[{ ...finding, replace:'第二段' }] }
const savedBefore = structuredClone(load())
respond = input => input.turns ? draft : correction
assert.equal(await run(),'failed')
assert.match(useDreamState.getState().detail,/did not read/)
assert.deepEqual(load(),savedBefore)
assert.equal(await dreamPendingCount(folder),1)
const inspect = (input, body, patch) => {
  if (body.messages.length === 1) { return calls({name:'小乙'}) }
  return input.turns ? draft : patch
}
respond = (input,body) => inspect(input,body,{...correction,entities:[{...finding,replace:'archive-'}]})
assert.equal(await run(),'failed')
assert.match(useDreamState.getState().detail,/unique exact/)
assert.deepEqual(load(),savedBefore)
respond = (input,body) => inspect(input,body,{...correction,entities:[{...finding,aliases:['project129']}]})
assert.equal(await run(),'failed')
assert.deepEqual(load(),savedBefore)
respond = (input,body) => inspect(input,body,correction)
assert.equal(await run(),'saved',useDreamState.getState().detail)
assert.equal(load().entities.find(item=>item.name==='B').text, detail+'\nrevised')
add('read another page')
const longCard = {name:'big',aliases:[],text:'A'.repeat(8000)+'last',source:'other:big'}
saveChatMemory({entities:[...load().entities,longCard]},folder)
const beforeFailure = structuredClone(load())
const paged = {digest:'long',findings:[{...finding,name:'big',source:'chat:3'}]}
respond = (input,body) => body.messages.length === 1 ? calls({name:'big'}) : paged
assert.equal(await run(),'failed')
assert.deepEqual(load(),beforeFailure)
respond = (input,body) => {
  if (body.messages.length === 1) { return calls({name:'big'}) }
  if (body.messages.length === 3) {
    const first = JSON.parse(lastResult(body)[0].content)
    assert.equal(first.next_offset,8000)
    return calls({name:'big',offset:first.next_offset})
  }
  assert.equal(JSON.parse(lastResult(body)[0].content).text,'last')
  return input.turns ? paged : {sections:{},observations:[],entities:[{...finding,name:'big',source:'chat:3'}]}
}
assert.equal(await run(),'saved',useDreamState.getState().detail)
assert.equal(load().entities.at(-1).text,longCard.text+'\nrevised')
add('new evidence')
const pending = structuredClone(load())
config.dreamModel = {provider:'custom',model:'removed',base:'https://removed.invalid/v1'}
const previousCalls = wire.length
assert.equal(await run(),'unconfigured')
assert.equal(wire.length,previousCalls)
config.dreamModel = flash
respond = () => { config.apiKey = 'rotated'; return calls({name:'B'}) }
assert.equal(await run(),'failed')
assert.equal(wire.length,previousCalls+1)
assert.deepEqual(load(),pending)
config.apiKey = 'mock'
respond = () => calls({name:'B'})
assert.equal(await run(),'failed')
assert.match(useDreamState.getState().detail,/round limit/)
assert.deepEqual(load(),pending)
let active = true
respond = () => { active = false; return calls({name:'B'}) }
assert.equal(await runDream(folder,()=>active,{sessionIds:['chat']}),'failed')
assert.deepEqual(load(),pending)
console.log('PASS directory, tool rounds, page checks, corrections, read-before-update, pause and round limit')
respond = () => ({findings:[{source:'unknown',section:'work',text:'not supported'}]})
assert.equal(await run(),'failed')
assert.equal(await dreamPendingCount(folder),1)
respond = () => ({digest:'none',findings:[]})
// Both non-UI paths must work with no DeepSeek credential, independent of the chat selection.
const { bindDreamScheduler } = await import('../../src/services/chat/dreamScheduler.ts')
const { dreamTarget } = await import('../../src/services/chat/dreamModel.ts')
const alternate = {provider:'custom',model:'other-model',base:'https://alternate.invalid/v1'}
config.apiKey = null
config.dreamModel = alternate
config.providerProfiles.custom = {model:alternate.model,base:alternate.base,apiKey:'configured-secret'}
assert.equal(dreamTarget('another'),undefined)
assert.equal(dreamTarget(folder).model,alternate.model)
config.providerProfiles.custom.base = 'https://different.invalid/v1'
assert.equal(dreamTarget(folder),undefined)
config.providerProfiles.custom.base = alternate.base
const callsByProvider = []
globalThis.fixtures.provider = async function* (selection,key,base,messages,signal,options) {
  options.rounds.beforeRequest()
  callsByProvider.push([selection.provider,selection.model,key,base])
  assert.equal(options.tools[0].name,'mem_entity')
  yield {type:'content_block_delta',index:0,delta:{type:'text_delta',text:JSON.stringify({findings:[],digest:'test'})}}
  yield {type:'message_delta',delta:{stop_reason:'end_turn'}}
}
const toolRun = await executeMemoryTool(folder,{name:'mem_dream',input:{action:'run'}},{
  signal:new AbortController().signal,sessionId:'chat',question:{id:'run',content:'请运行 Dream'},
})
assert(toolRun.ok,toolRun.message)
assert.equal(callsByProvider.length,1)
add('due at night')
saveChatMemory({autoDream:true,lastDream:0},folder)
let check
globalThis.window = {setInterval:fn=>{check=fn},addEventListener(){},removeEventListener(){}}
globalThis.document = {addEventListener(){},removeEventListener(){}}
Object.defineProperty(navigator,'onLine',{value:true,configurable:true})
const now = Date.now
Date.now = () => new Date(2026,11,21,4,15).getTime()
const unbind = bindDreamScheduler()
check()
for (let n=0; n<50 && useDreamState.getState().running; n++) await new Promise(resolve=>setTimeout(resolve,10))
unbind()
Date.now = now
assert.equal(await dreamPendingCount(folder),0)
assert.deepEqual(callsByProvider,Array(2).fill(['custom',alternate.model,'configured-secret',alternate.base]))
assert.equal(config.selectedModel,flash)
assert(!JSON.stringify(load()).includes('configured-secret'))
console.log('PASS scheduled and chat-triggered Dream without a DeepSeek key, model isolation and changed endpoint guard')
config.apiKey = 'mock'
config.dreamModel = flash
add('quota test')
globalThis.localStorage.setItem = () => { throw new Error('quota') }
assert.equal(await run(),'failed')
assert.equal(await dreamPendingCount(folder),1)
console.log('PASS incremental Dream, 133 entities and 132 observations, linked retrieval, decay and reinforcement, safe failures')
