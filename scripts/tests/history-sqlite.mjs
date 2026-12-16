// Run in the checkout with JDK 21, Edge and SQLite JDBC + slf4j-api in .local/vault-test.
// Production db.ts, real IndexedDB, production Java HistoryVault and real SQLite.
// Only the Android driver, WebView bridge transport, and synthetic fixture are test doubles.
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, writeFileSync, mkdtempSync, existsSync, renameSync, mkdirSync } from 'node:fs'
import { join, resolve, delimiter } from 'node:path'
import { createInterface } from 'node:readline'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { rspack } from '@rspack/core'

const lab = resolve('.local/vault-test')
const tmp = mkdtempSync(join(lab, 'test-'))
const files = join(tmp,'private')
const copies = files+'-recovery'
const jdir = resolve('android/src/local/deepseek/chat')
const java = ['HistoryFiles', 'HistoryDatabase', 'HistoryVault'].map(n=>join(jdir,n+'.java'))
execFileSync('javac', ['--release','8','-Xlint:-options','-encoding','UTF-8','-d',tmp,...java,'scripts/tests/HistorySqliteHost.java'])
const entry = join(tmp,'entry.js')
writeFileSync(entry, [
  "import * as api from '../../../src/services/chat/db.js'",
  "import * as settings from '../../../src/services/chat/folderStorage.js'",
  "import * as native from '../../../src/services/chat/historyNative.js'",
  "import * as chat from '../../../src/services/chat/store.js'",
  "import * as memory from '../../../src/services/chat/memory.js'",
  "import {setApiKey} from '../../../src/services/settings.js'",
  "window.setApiKey=setApiKey",
  "window.api=api;window.settings=settings;window.native=native;window.chat=chat;window.memory=memory",
].join('\n'))
const compiler = rspack({
  mode:'development',entry,devtool:false,target:['web','es2020'],
  plugins:[new rspack.DefinePlugin({__API_ORIGIN__:JSON.stringify('https://test.invalid'),__PROVIDER_DEV_PATHS__:'{}'})],
  resolve:{extensionAlias:{'.js':['.ts','.tsx','.js']}},
  module:{rules:[{test:/\.md$/,type:'asset/source'},{test:/\.ts$/,type:'javascript/auto',loader:'builtin:swc-loader',options:{
    jsc:{target:'es2020',parser:{syntax:'typescript'}},
  }}]},
  output:{filename:'test.js',path:tmp,publicPath:''},
})
await new Promise((ok,fail)=>compiler.run((e,s)=>compiler.close(()=>e||s.hasErrors()?fail(e||Error(s.toString({errors:true}))):ok())))

let host, pending
function start() {
  host = spawn('java',['-Djava.io.tmpdir='+tmp,'-Dorg.sqlite.tmpdir='+tmp,'-cp',tmp+delimiter+join(lab,'*'),
    'local.deepseek.chat.HistorySqliteHost',files], {windowsHide:true,stdio:['pipe','pipe','inherit']})
  createInterface({input:host.stdout}).on('line',line=>pending?.(Buffer.from(line,'base64').toString()))
  host.once('exit',()=>pending?.('!exit'))
}
const send = data => new Promise(done=>{
  assert(!pending)
  pending = x=>{pending=null;done(x)}
  host.stdin.write(data+'\n')
})
const invoke = (op,table='',key='',arg='',part=0)=>send([op,table,key,arg].map(s=>Buffer.from(s).toString('base64')).join(' ')+' '+part)
const nonce = '/'+randomUUID()
const server=createServer(async (req,res)=>{
  res.setHeader('Cache-Control','no-store')
  if(req.url===nonce+'/app') {
    res.setHeader('Content-Type','text/html; charset=utf-8')
    return res.end(readFileSync('dist/index.html','utf8').replace('<head>','<head><script>('+connect+')()</script>'))
  }
  if(req.url.startsWith(nonce+'/static/') && /^static\/[a-z]+\/[\w.-]+$/.test(req.url.slice(nonce.length+1))){
    res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':'text/css')
    return res.end(readFileSync('dist'+req.url.slice(nonce.length)))
  }
  if(req.url===nonce+'/test.js') {
    res.setHeader('Content-Type','text/javascript')
    return res.end(readFileSync(join(tmp,'test.js')))
  }
  if(req.url===nonce+'/') {
    res.setHeader('Content-Type','text/html; charset=utf-8')
    return res.end('<script>window.onerror=(m,f,l)=>window.testError=m+" @"+l</script><script src="test.js"></script>')
  }
  if(req.url!==nonce+'/sql' || req.method!=='POST' || req.headers['x-test']!=='vault') {
    res.writeHead(404);return res.end()
  }
  const body=[]
  for await (const part of req) body.push(part)
  res.end(await invoke(...JSON.parse(Buffer.concat(body).toString())))
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const url='http://127.0.0.1:'+server.address().port+nonce+'/'
const profile=join(tmp,'profile')
const browser=spawn(process.env.BROWSER_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless=new','--disable-gpu','--disable-background-networking','--no-first-run',
  '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'
],{stdio:'ignore',windowsHide:true})
let ws
const poll=async fn=>{for(let i=0;i<160;i++){if(await fn())return;await delay(75)}throw Error('Timeout')}
function connect() {
  window.__singulaHistory='test'
  window.AndroidHistory={call(token,op,...params){
    if(token!=='test')throw Error('token')
    if(window.diskFull && op==='chunk')return '!test'
    if(window.rejectOp===op){window.rejectOp=null;return '!test'}
    const req=new XMLHttpRequest()
    req.open('POST','sql',false)
    req.setRequestHeader('X-Test','vault')
    req.send(JSON.stringify([op,...params]))
    return req.responseText
  }}
}
async function seed(){
  const folderId='default'
  const data=new Uint8Array(2200001)
  for(let i=0;i<data.length;i++)data[i]=i%239
  const blob=new Blob([data],{type:'image/png'})
  const session={id:'a',folderId,title:'测试😀\n汉字',createdAt:1,updatedAt:2,rootMessageId:'u',
    messages:[{id:'u',role:'user',content:'你好',files:[{id:'img'}],selectedChildId:'r'},
      {id:'r',role:'assistant',parentId:'u',blocks:[],requestCapture:{runId:'run',state:'complete'}},
      {id:'r2',role:'assistant',parentId:'u',blocks:[]}]}
  await api.inspectHistory()
  await api.saveSession(session,[{id:'img',blob}])
  await api.saveFolder({id:'extra',name:'另一组',createdAt:3,updatedAt:3})
  settings.setActiveFolderId('extra')
  await api.saveDiary({folderId,sessionId:'a',day:'2026-12-14',text:'diary',anchorMessageId:'r'})
  const journalId=JSON.stringify(['a','r'])
  await api.saveCapturedRequest(folderId,{id:journalId,sessionId:'a',messageId:'r',runId:'run',state:'complete',
    requests:[{id:'payload',payloadAvailable:true}]},{id:'payload',journalId,sessionId:'a',body:new Blob(['sample'])})
  const summary={id:'fav',sourceFolderId:folderId,sessionId:'a',messageId:'r'}
  await api.saveFavorite(summary,{id:'fav',session,messageId:'r'})
  settings.writeFolderValue(folderId,settings.CHAT_MEMORY_STORAGE_KEY,'{"pinned":"remember"}')
  localStorage.setItem('chat-demo:api-key','DUMMY-NEVER-COPY')
}
async function check(){
  const s=await api.loadSession('default','a')
  const photo=await api.loadFile('default','img')
  const fav=await api.loadFavoriteSnapshot('fav')
  const bytes=new Uint8Array(await photo.arrayBuffer())
  return [s.title,s.messages.length,s.messages[0].selectedChildId,photo.type,bytes.length,
    bytes.every((b,i)=>b===i%239),fav.files[0].blob.size,await fav.requestCapture.requests[0].payload.body.text(),
    (await api.loadDiaries('default','a'))[0].text,(await api.loadFavorites()).length,
    settings.readFolderValue('default',settings.CHAT_MEMORY_STORAGE_KEY)]
}
const expected=['测试😀\n汉字',3,'r','image/png',2200001,true,2200001,'sample','diary',1,'{"pinned":"remember"}']
try {
  start()
  const portFile=join(profile,'DevToolsActivePort')
  await poll(()=>existsSync(portFile))
  const port=readFileSync(portFile,'utf8').split('\n')[0]
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json')).json()
  ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl)
  const calls=new Map();let seq=0
  ws.onmessage=({data})=>{const r=JSON.parse(data);if(r.id){calls.get(r.id)?.(r.result);calls.delete(r.id)}}
  await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no})
  const cdp=(method,params)=>new Promise(done=>{const id=++seq;calls.set(id,done);ws.send(JSON.stringify({method,params,id}))})
  const ev=async code=>{
    const r=await cdp('Runtime.evaluate',{expression:typeof code==='function'?'('+code+')()':code,returnByValue:true,awaitPromise:true})
    if (r?.exceptionDetails) throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text)
    return r?.result?.value
  }
  const page=async(android=true)=>{
    await cdp('Page.navigate',{url:'about:blank'})
    await poll(()=>ev("location.href==='about:blank'"))
    await cdp('Page.navigate',{url})
    await poll(()=>ev("if(window.testError)throw Error(window.testError);document.readyState==='complete'&&!!window.api"))
    if(android)await ev(connect)
  }
  await page(false);await ev(seed)
  await page()
  await ev("Object.defineProperty(indexedDB,'databases',{value: async()=>[]});true")
  assert.equal(await ev("window.rejectOp='chunk';api.inspectHistory().then(()=>false,()=>true)"),true)
  assert(!existsSync(join(files,'history.db')))
  await page(false)
  assert.deepEqual(await ev(check),expected)
  console.log('PASS interrupted migration left the v15 source intact, no SQLite activation')
  await page()
  await ev("Object.defineProperty(indexedDB,'databases',{value: async()=>[]});true")
  assert.equal(await ev('api.inspectHistory().then(x=>x.inconsistent)'),false)
  assert.deepEqual(await ev(check),expected)
  assert.equal(await invoke('backup'),'+')
  assert(!readFileSync(join(files,'history.db')).includes('DUMMY-NEVER-COPY'))
  console.log('PASS SQLite migration, branches, >2MiB original, favorite snapshot, request blob, diary, memory')
  await page(false)
  await ev("localStorage.clear();new Promise((resolve,reject)=>{const r=indexedDB.deleteDatabase('chat-demo');r.onsuccess=()=>resolve(true);r.onerror=reject})")
  assert.equal(await send('reopen'),'+')
  await page()
  await ev("Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError')}});true")
  assert.deepEqual(await ev(check),expected)
  assert.equal(await ev('indexedDB.databases().then(rows=>rows.length)'),0)
  assert.equal(await ev('settings.readActiveFolderId()'),'extra')
  await ev("settings.setActiveFolderId('default')")
  mkdirSync(join(copies,'backup.tmp'))
  writeFileSync(join(copies,'backup.tmp','blocked'),'full')
  assert(await ev("api.deleteSession('default','a').then(()=>false,()=>true)"))
  assert.deepEqual(await ev(check),expected)
  renameSync(join(copies,'backup.tmp'),join(copies,'simulated-full-disk'))
  console.log('PASS failed safety snapshot blocked delete, retained chat, active folder and memory with localStorage blocked')
  assert.equal(await ev("window.rejectOp='chunk';api.renameSession('default','a','bad').then(()=>false,()=>true)"),true)
  assert.deepEqual(await ev(check),expected)
  assert.equal(await invoke('begin','','','write'),'+')
  assert.equal(await invoke('delete','sessions','["default","a"]'),'+')
  const exit=once(host,'exit')
  host.kill();await exit;start()
  await page()
  assert.deepEqual(await ev(check),expected)
  console.log('PASS cleared WebView, rejected partial save, killed process mid-delete, cold start')
  const dirty=await ev(async()=>{
    await chat.initChat()
    const state=chat.useChatStore.getState
    const row=await api.loadSession('default','a')
    chat.useChatStore.setState({sessionCache:{a:row},activeId:'a'})
    window.diskFull=true
    chat.renameSession('a','unsaved')
    await api.inspectHistory()
    const blocked=!(await chat.switchFolder('extra'))
    let called=false
    const refused=await chat.replaceHistory(async()=>{called=true}).then(()=>false,()=>true)
    const retained=state().sessionCache.a?.title==='unsaved' && state().sessionSaveErrors.a
    window.diskFull=false
    const switched=await chat.switchFolder('extra')
    const title=(await api.loadSession('default','a'))?.title
    await api.renameSession('default','a',row.title)
    await chat.switchFolder('default')
    return [blocked,refused,!called,!!retained,switched,title]
  })
  assert.deepEqual(dirty,[true,true,true,true,true,'unsaved'])
  console.log('PASS dirty session survives failed save, switch and replace until successful retry')
  assert.equal(await invoke('begin','','','write'),'+')
  assert.equal(await invoke('put','sessions','["default","a"]','"default"\n""\n""',2),'+')
  assert.equal(await invoke('chunk','sessions','["default","a"]','AQ==',0),'+')
  assert.equal(await invoke('commit'),'!storage')
  assert.deepEqual(await ev(check),expected)
  console.log('PASS native transaction refuses a truncated replacement, old content intact')
  await ev("delete window.AndroidHistory;localStorage.clear()")
  assert.equal(await ev("api.inspectHistory().then(()=>false,()=>native.historyState.stage==='protected')"),true)
  assert.equal(await ev('indexedDB.databases().then(rows=>rows.length)'),0)
  await page()
  assert.deepEqual(await ev(check),expected)
  console.log('PASS missing native bridge and lost WebView marker cannot silently create a web database')
  assert.equal(await invoke('backup'),'+')
  assert.equal(await send('damage-session'),'+')
  assert.equal(await ev("api.loadSession('default','a').then(()=>false,()=>native.historyState.stage==='protected')"),true)
  assert.equal(await send('reopen'),'+')
  assert.equal(await invoke('state'),'+protected')
  assert.equal(await invoke('begin','','','write'),'!protected')
  assert.equal(await invoke('restore'),'+')
  await page()
  assert.deepEqual(await ev(check),expected)
  console.log('PASS runtime checksum damage survives restart in protected mode and restores verified snapshot')
  await ev(async()=>{
    await api.saveFolder({id:'other',name:'collision',createdAt:20,updatedAt:20})
    await api.saveFiles('other',[{id:'img',blob:new Blob(['other'])}])
    const failed=await api.moveSession('default','other','a','fallback').then(()=>false,()=>true)
    if(!failed || await (await api.loadFile('other','img')).text()!=='other'||await api.loadSession('other','a'))throw Error('collision')
  })
  assert.deepEqual(await ev(check),expected)
  console.log('PASS attachment ID collision cannot overwrite target original or delete source')
  await ev(async()=>{
    await api.moveSession('default','extra','a','fallback')
    if((await api.loadDiaries('extra')).length!==1 || !(await api.loadFile('extra','img')))throw Error('move')
    await api.addStagingSession({id:'b',folderId:'extra',messages:[],title:'new'})
    await api.commitStaging('extra','append')
    if((await api.loadSessionSummaries('extra')).length!==2)throw Error('append')
    await api.deleteFolder('extra')
    if((await api.loadFavorites()).length!==1 || await api.loadFolder('extra'))throw Error('delete')
  })
  assert(existsSync(join(copies,'before-delete.db')))
  assert.equal(await send('reopen'),'+')
  renameSync(join(files,'history.db'),join(files,'removed.db'))
  writeFileSync(join(copies,'before-delete.db'),'invalid')
  await page()
  assert(await ev("api.inspectHistory().then(()=>false,()=>native.historyState.stage==='protected')"))
  assert(!existsSync(join(files,'history.db')))
  assert.equal(await invoke('restore'),'+')
  await page()
  assert.deepEqual(await ev(check),expected)
  console.log('PASS move, append, protected delete, missing primary, corrupt newest backup, verified fallback')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1512,height:867,deviceScaleFactor:1,mobile:false})
  await cdp('Page.navigate',{url:url+'app'})
  await poll(()=>ev("!!document.body?.textContent.includes('汉字')"))
  assert.equal(await ev("indexedDB.databases().then(rows=>rows.length)"),0)
  console.log('PASS production UI reads restored chat list with no IndexedDB')
  assert.equal(await send('reopen'),'+')
  await page(false)
  await ev("localStorage.clear()")
  renameSync(files,files+'-lost')
  await page()
  assert(await ev("api.inspectHistory().then(()=>false,()=>native.historyState.stage==='protected')"))
  assert(!existsSync(join(files,'history.db')))
  assert.equal(await invoke('restore'),'+')
  await page()
  assert.deepEqual(await ev(check),expected)
  console.log('PASS loss of entire primary directory and WebView data, recovered DB and memory from sibling directory')
  assert.equal(await send('reopen'),'+')
  await page(false)
  await ev("localStorage.clear()")
  renameSync(files,files+'-previous')
  renameSync(copies,copies+'-previous')
  await page()
  assert.deepEqual(await ev("api.inspectHistory().then(x=>[x.folders[0].id,x.empty])"),['default',true])
  assert.equal(await ev('indexedDB.databases().then(rows=>rows.length)'),0)
  console.log('PASS clean installation creates SQLite without creating IndexedDB')
  assert.equal(await invoke('backup'),'+')
  await ev("api.saveFolder({id:'empty',name:'folder only',createdAt:2,updatedAt:2})")
  assert.equal(await invoke('backup'),'+')
  assert(existsSync(join(copies,'automatic-b.db')), 'folder-only updates must be backed up')
  assert.equal(await send('reopen'),'+')
  for (const name of ['automatic-a.db','automatic-b.db']) renameSync(join(copies,name),join(files,name))
  renameSync(copies,copies+'-before-upgrade')
  renameSync(join(files,'history.db'),join(files,'empty-main.db'))
  assert.equal(await invoke('state'),'+protected')
  assert(existsSync(join(copies,'automatic-b.db')))
  assert.equal(await invoke('restore'),'+')
  await page()
  assert.equal(await ev("api.loadFolder('empty').then(row=>row?.name)"),'folder only')
  console.log('PASS two folder-only snapshots and restore after main file loss')
  const sent=await ev(async()=>{
    await chat.initChat()
    setApiKey('synthetic')
    window.requests=0
    window.fetch=async()=>{
      window.requests++
      const stream=new ReadableStream({start(controller){
        const parts=[
          {type:'message_start',message:{}},
          {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
          {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'partial stream'}},
        ]
        for(const item of parts) controller.enqueue(new TextEncoder().encode('event: '+item.type+'\ndata: '+JSON.stringify(item)+'\n\n'))
        // Never close the synthetic response. The tab will disappear mid-generation.
      }})
      return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream'}})
    }
    window.diskFull=true
    if(!chat.sendMessage(null,'failed send')) throw Error('send refused')
    const state=chat.useChatStore.getState
    const id=state().activeId
    for(let n=0;n<100 && state().streaming[id];n++) await new Promise(r=>setTimeout(r,40))
    await api.inspectHistory()
    const before=[window.requests,!!state().sessionSaveErrors[id],!!await api.loadSession('default',id)]
    window.diskFull=false
    chat.retrySaveSessions()
    const row=await api.loadSession('default',id)
    const refused=await api.commitStaging('default','replace').then(()=>false,()=>true)
    if(!chat.sendMessage(null,'persist me'))throw Error('stream start')
    return [...before,row?.messages[0].content,refused,state().activeId]
  })
  assert.deepEqual(sent.slice(0,5),[0,true,false,'failed send',true])
  const streamId=JSON.stringify(sent[5])
  await poll(()=>ev("api.loadSession('default',"+streamId+").then(x=>x?.messages.at(-1).blocks.some(b=>b.text==='partial stream'))"))
  assert.equal(await ev('window.requests'),1)
  await page()
  assert.equal(await ev("api.loadSession('default',"+streamId+").then(x=>x?.messages.at(-1).blocks[0].text)"),'partial stream')
  console.log('PASS send waits for local save, retry retains question, empty replace refused, interrupted stream checkpoint survives reload')
  assert.equal(await invoke('backup'),'+')
  await ev("api.commitStaging('default','clear').then(()=>true)")
  for(let i=0;i<3;i++){
    await ev("api.renameFolder('empty','name-"+i+"')")
    assert.equal(await invoke('backup'),'+')
  }
  assert([join(copies,'automatic-a.db'),join(copies,'automatic-b.db')].some(file=>readFileSync(file).includes('partial stream')))
  console.log('PASS repeated empty snapshots retain a populated automatic copy after explicit clear')
  assert.equal(await send('reopen'),'+')
  await page(false)
  renameSync(files,files+'-clean')
  renameSync(copies,copies+'-clean')
  await ev(()=>{
    localStorage.clear()
    localStorage.setItem('chat-demo:history-created-at','1001')
    localStorage.setItem('chat-demo:chat-memory','{"pinned":"from-legacy"}')
    settings.writeFolderValue('default',settings.CHAT_MEMORY_STORAGE_KEY,'{"pinned":"current"}')
    settings.writeFolderValue('other',settings.CHAT_MEMORY_STORAGE_KEY,'{"pinned":"separate"}')
    settings.writeFolderValue('other','chat-demo:api-key','DUMMY-NEVER-COPY')
    settings.writeFolderValue('third','chat-demo:selected-model','placeholder')
    settings.setActiveFolderId('third')
  })
  await cdp('Page.navigate',{url:url+'app'})
  const press = async pattern => {
    await poll(()=>ev("Array.from(document.querySelectorAll('button')).some(b=>{if(!"+pattern+".test(b.textContent))return false;b.click();return true})"))
  }
  await press(/保留记忆和设置，开始新聊天|Keep memory and settings/)
  assert(!existsSync(join(files,'history.db')))
  await press(/确认启用新库|Confirm new database/)
  await poll(()=>existsSync(join(copies,'automatic-a.db')))
  await delay(1000)
  await page()
  const restored=await ev(async()=>{
    const z=await api.inspectHistory()
    return [z.folders.map(f=>f.id).sort(),z.empty,z.inconsistent,settings.readActiveFolderId(),
      settings.readFolderValue('other','chat-demo:api-key'),settings.readFolderValue('third','chat-demo:selected-model'),
      settings.readFolderValue('default',settings.CHAT_MEMORY_STORAGE_KEY),settings.readFolderValue('other',settings.CHAT_MEMORY_STORAGE_KEY),
      (await indexedDB.databases()).length,settings.historyStoreChanged(z.folders,z.empty)]
  })
  assert.deepEqual(restored,[['default','other','third'],true,false,'default','DUMMY-NEVER-COPY','placeholder',
    '{"pinned":"current"}','{"pinned":"separate"}',0,false])
  assert(!readFileSync(join(files,'history.db')).includes('DUMMY-NEVER-COPY'))
  console.log('PASS confirmed start without importing chats, preserved settings, memory and folder associations, saved snapshot')
  const key='chat-demo:folder:other:chat-demo:chat-memory'
  const hash=createHash('sha256').update(key).digest('base64url')
  const primary=join(files,'memory-'+hash),mirror=join(copies,'mirror-'+hash)
  const original=readFileSync(primary)
  assert.deepEqual(readFileSync(mirror),original)
  writeFileSync(primary,'truncated')
  await page()
  await ev("localStorage.clear();api.inspectHistory().then(()=>true)")
  assert.equal(await ev("settings.readFolderValue('other',settings.CHAT_MEMORY_STORAGE_KEY)"),'{"pinned":"separate"}')
  assert.deepEqual(readFileSync(primary),original)
  writeFileSync(primary,'broken')
  writeFileSync(mirror,'bad')
  await page()
  await ev("api.inspectHistory().then(()=>true)")
  assert.equal(await ev("(()=>{try{memory.saveChatMemory({enabled:true},'other');return false}catch{return true}})()"),true)
  assert.equal(readFileSync(primary,'utf8'),'broken')
  assert.equal(readFileSync(mirror,'utf8'),'bad')
  console.log('PASS memory heals from a verified mirror, two broken copies reject edits instead of saving defaults')
} finally {
  ws?.close();browser.kill();host?.stdin.end();server.close()
}
