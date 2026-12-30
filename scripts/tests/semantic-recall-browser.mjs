import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// Uses only the test browser, local relay and public fixture JPEGs. Chat completions are stubbed.
export async function checkRecall({ clickText, clickSelector, setValue, waitFor, evaluate, has, requests, commands, send }) {
  const fixtures = ['dog', 'bus'].map(name =>
    readFileSync(join(process.env.SINGULA_TEST_RECALL, name + '.jpg')).toString('base64'))
  await evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("chat-demo")
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(["sessions","sessionSummaries","files"],"readwrite")
      tx.oncomplete = () => { db.close(); resolve(true) }
      tx.onabort = () => reject(tx.error)
      const images = ${JSON.stringify(fixtures)}
      for (let i=0; i<3; i++) {
        const folderId = i === 2 ? 'other' : 'default'
        const id = 'fixture-' + i
        const blob = new Blob([Uint8Array.from(atob(images[i%2]), c=>c.charCodeAt(0))], {type:'image/jpeg'})
        const file = {id:'photo-'+i,isImage:true,name:'IMG_'+i+'.jpg',mimeType:blob.type,size:blob.size,serverId:null}
        const meta = {id,folderId,createdAt:1,updatedAt:1,title:'测试相册'+i}
        tx.objectStore("files").put({folderId,id:file.id,blob})
        tx.objectStore("sessionSummaries").put({...meta,fileIds:[file.id]})
        tx.objectStore("sessions").put({...meta,rootMessageId:'msg',messages:[
          {id:'msg',role:'user',content:'',files:[file],createdAt:1,selectedChildId:'caption'},
          {id:'caption',role:'user',content:i?'早晨坐巴士去公司':'我养了一只很可爱的小狗。'+'今天开心。'.repeat(13)+'orchid violet '+'带它散步。'.repeat(10),files:[],createdAt:2},
          {id:'hidden',role:'user',content:'hidden branch',files:[],createdAt:3},
        ]})
      }
    }
  })`)
  await clickText('返回上一级')
  await clickText('返回上一级')
  await clickSelector('[role=dialog] button[aria-label=聊天记忆]')
  await clickSelector('input[aria-label=启用跨会话记忆]')
  await clickText('原文召回')
  assert.equal(await evaluate('!!document.querySelector("input[name=recall-method]")'), false)
  await clickText('返回上一级')
  await clickText('语义召回')
  const bm25 = 'input[name=recall-method][value=bm25]'
  const rag = 'input[name=recall-method][value=rag]'
  assert.equal(await evaluate('document.querySelector("' + bm25 + '").checked'), true)
  await clickSelector(rag)
  await has('上传聊天记录并建立记忆库')
  const preview = async name => {
    if (!process.env.SINGULA_RECALL_PREVIEW) return
    await evaluate('document.querySelector("input[name=recall-method]").closest("[role=radiogroup]").parentElement.scrollIntoView({block:"end"})')
    await sleep(350)
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync('build/semantic-' + name + '.png', Buffer.from(data, 'base64'))
  }
  await preview('setup')
  assert.ok(!commands.includes('recall/request'))
  await clickText('上传聊天记录并建立记忆库')
  await waitFor(() => evaluate('!!document.querySelector("[role=dialog] progress")'), 'sync progress')
  const ready = '记忆库已就绪 · 2 个会话'
  for (let i=0; i<170; i++) {
    const body = await evaluate('document.body.innerText')
    if (body.includes(ready) || body.includes('同步失败')) break
    await sleep(1000)
  }
  await has(ready)
  await preview('ready')
  assert.equal(await evaluate('document.querySelector("[role=dialog] progress").value'), 100)
  assert.equal(commands.filter(x => x === 'recall/put').length, 4)
  await clickSelector(bm25)
  await has('清除电脑上的记忆库')
  await clickSelector(rag)
  await clickText('启用 RAG 并同步更新')
  await waitFor(() => commands.filter(x => x === 'recall/begin').length === 2, 'resume')
  await has(ready)
  assert.equal(commands.filter(x => x === 'recall/put').length, 4, 'reused all four indexed items')
  for (const width of [320, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 830, deviceScaleFactor: 2, mobile: true })
    assert.ok(await evaluate('document.querySelector("[role=radiogroup]").getBoundingClientRect().right <= innerWidth'))
  }
  await setValue('input[aria-label^=描述你记得]', '我家宠物的照片')
  await clickText('搜索图文')
  await has('IMG_0.jpg')
  await waitFor(() => evaluate('!!document.querySelector(\'[role=dialog] img[src^="blob:"]\')?.naturalWidth'), 'image')
  await clickText('关闭')
  await clickText('收起边栏')
  await setValue('textarea:not(#gateway-prompt)', '我家宠物的照片')
  await clickText('发送')
  await has('网关直通成功')
  assert.match(JSON.stringify(requests[0].messages), /photo-0/)
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /photo-1|photo-2|hidden branch/)
  await setValue('textarea:not(#gateway-prompt)', '一辆公交车')
  await clickText('发送')
  await has('网关增量成功')
  assert.match(JSON.stringify(requests[1].messages), /photo-1/)
  assert.deepEqual(requests[1].messages.slice(0,requests[0].messages.length), requests[0].messages)
  assert.deepEqual(requests[1].tools, requests[0].tools)
  await setValue('textarea:not(#gateway-prompt)', '看看那张照片')
  await clickText('发送')
  await has('网关零用量')
  assert.ok(JSON.stringify(requests[3].messages).includes(fixtures[1]), 'original JPEG passed to vision model')
  await clickText('打开边栏')
  await clickText('设置')
  await clickSelector('[role=dialog] button[aria-label=聊天记忆]')
  await clickText('语义召回')
  await clickSelector(bm25)
  await clickText('清除电脑上的记忆库')
  await clickText('确认清除')
  await waitFor(() => commands.includes('recall/drop'), 'clear')
  const sent = commands.filter(type => type === 'recall/request').length
  await clickText('关闭')
  await clickText('收起边栏')
  await setValue('textarea:not(#gateway-prompt)', 'orchid violet')
  await clickText('发送')
  await has('网关无用量')
  assert.ok(JSON.stringify(requests[4].messages.at(-1)).includes('relatedQuote'), 'BM25 resumes')
  assert.equal(commands.filter(type => type === 'recall/request').length, sent)
  console.log('PASS Gateway RAG, explicit upload, progress, incremental sync, paired recall, image-only turns, branch and folder isolation, thumbnail, cache prefix, original JPEG, clear, BM25 fallback')
}
