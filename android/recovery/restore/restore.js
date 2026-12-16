import { openDB } from 'idb'
import { checkArchiveFormat, importArchive } from '../../../src/services/chat/history/importArchive.js'
import { copyFolderStorage, readActiveFolderId, setActiveFolderId, scopedStorageKey } from '../../../src/services/chat/folderStorage.js'
import { commitStaging, clearStaging } from '../../../src/services/chat/db.js'

// The plan contains only counts, fingerprints and a fresh destination. It never contains chat text.
const plan = __USB_PLAN__
const host = window.UsbRestore
const id = plan.folderId
const range = IDBKeyRange.bound([id], [id, []], false, true)
const result = {}
let phase = 'guard'
const report = (s, n=0) => {
  phase = s
  host.report(JSON.stringify({ phase:s, n, ...result }))
}
const ensure = (condition, reason) => {
  if (!condition) throw new Error(reason)
}
const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('')
const fingerprint = list => digest(new TextEncoder().encode(list.sort().join('\n')))
const sourceFile = async () => {
  const pieces = []
  for (;;) {
    const data = host.next()
    if (!data) break
    const bytes = atob(data)
    const part = new Uint8Array(bytes.length)
    for (let j=0; j<bytes.length; j++) part[j]=bytes.charCodeAt(j)
    pieces.push(part)
  }
  return new File(pieces,['backup','.zip'].join(''),{type:'application/zip'})
}
const inspect = async (db,stage) => {
  const primary=stage?'sessionsStaging':'sessions'
  const media=stage?'filesStaging':'files'
  const keys=await db.getAllKeys(primary,range)
  ensure(keys.length===plan.count,'count')
  const rows=[]
  let count=0
  for (const key of keys) {
    const s=await db.get(primary,key)
    ensure(s.folderId===id && s.id===key[1] && Array.isArray(s.messages),'row')
    rows.push(s.id+':'+s.messages.length)
    count+=s.messages.length
  }
  ensure(count===plan.messages && await fingerprint(rows)===plan.rowsSha,'messages')
  if (!stage) {
    const summaries=await db.getAllKeys('sessionSummaries',range)
    ensure(JSON.stringify(summaries)===JSON.stringify(keys),'summaries')
  }
  const hashes=[]
  let size=0
  for (const key of await db.getAllKeys(media,range)) {
    const f=await db.get(media,key)
    ensure(f.folderId===id && f.blob instanceof Blob,'blob')
    hashes.push(await digest(await f.blob.arrayBuffer()))
    size+=f.blob.size
  }
  ensure(hashes.length===plan.files && size===plan.imagesSize && await fingerprint(hashes)===plan.filesSha,'attachments')
  Object.assign(result,{sessions:keys.length,messages:count,images:hashes.length,bytes:size})
}
async function restore() {
  report('guard')
  const db=await openDB('chat-demo',undefined,{upgrade(_,oldVersion,v,tx){tx.abort()}})
  try {
    ensure(db.version===15 && await db.get('folders','default'),'schema')
    const entries=Object.entries(localStorage)
    const memoryIds=new Set()
    const orphans=[]
    let memoryItems=0
    for(const [k,value] of entries) {
      const folder=k.match(/^chat-demo:folder:([0-9a-f-]{36}|default):chat-demo:chat-memory$/i)
      if(!folder && k!=='chat-demo:chat-memory') continue
      const memory=JSON.parse(value)
      memoryItems++
      const ids=Object.keys(memory.checkpoints||{})
      ids.forEach(k=>memoryIds.add(k))
      if(folder && folder[1]!==id && !await db.get('folders',folder[1])) orphans.push({key:folder[1],count:ids.length})
    }
    result.memories=memoryItems
    result.references=memoryIds.size
    ensure(memoryItems>=plan.memoryItems && memoryIds.size>=plan.memoryRefs,'memory')
    const stats = await navigator.storage?.estimate?.()
    result.quotaMiB=Math.floor((stats?.quota||0)/1048576)
    const before=await db.get('folders',id)
    if(before || host.verifyOnly()) {
      ensure(before && before.name===plan.label,'noFolder')
      report('readback')
      await inspect(db,false)
      result.active=readActiveFolderId()===id
      result.folders=await db.count('folders')
      result.linked=orphans.length===0
      report('verified')
      return
    }
    ensure(!entries.some(([k])=>k.startsWith(scopedStorageKey(id,''))),'occupied')
    for (const name of ['sessions','sessionSummaries','files','sessionsStaging','filesStaging']) {
      ensure(await db.count(name,range)===0,'occupied')
    }
    report('source')
    const archive=await sourceFile()
    await checkArchiveFormat(archive)
    try {
      report('import')
      await importArchive(archive,id,n=>{if(n%100===0)report('import',n)})
      report('checkStage')
      await inspect(db,true)
      report('commit')
      const inserted=await commitStaging(id,'append')
      ensure(inserted.length===plan.count,'incomplete')
    } catch (e) {
      // Only this run's freshly allocated staging keys can be removed.
      await clearStaging(id)
      throw e
    }
    report('readback')
    await inspect(db,false)
    const now=Date.now()
    const tx=db.transaction('folders','readwrite')
    await tx.store.add({id,name:plan.label,createdAt:now,updatedAt:now})
    let n=0
    for (const item of orphans.sort((a,b)=>b.count-a.count)) {
      n++
      await tx.store.add({id:item.key,name:'原文件夹 '+n+'（'+item.count+' 条摘要）',createdAt:now+n,updatedAt:now+n})
    }
    await tx.done
    result.folders=await db.count('folders')
    result.remapped=n
    copyFolderStorage('default',id)
    ensure(entries.every(([key,value])=>localStorage.getItem(key)===value),'changed')
    setActiveFolderId(id)
    result.active=readActiveFolderId()===id
    report('complete')
  } finally {
    db.close()
  }
}
restore().catch(e=>{
  const allowed=['count','row','messages','summaries','blob','attachments','schema','memory','occupied','noFolder','incomplete','changed']
  result.reason=allowed.includes(e.message)?e.message:String(e.name||'Error').replace(/[^a-zA-Z]/g,'').slice(0,35)
  result.at=phase
  report('error')
})
