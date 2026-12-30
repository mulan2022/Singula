import assert from 'node:assert/strict'

export async function checkAndroidVoice({ send, evaluate, waitFor, click, hasText, setValue }) {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.removeItem('chat-demo:api-key')
    localStorage.removeItem('chat-demo:shared-credentials-v1')
    localStorage.removeItem('chat-demo:folder:default:chat-demo:api-key')
    if (sessionStorage.cloudVoice) {
      localStorage.setItem('chat-demo:folder:default:chat-demo:api-key','mock-voice-key')
    }
    if (sessionStorage.customVoice) {
      const custom = {provider:'custom',model:'fixture',base:'https://fixture.invalid/v1',apiKey:'mock-custom'}
      localStorage.setItem('chat-demo:folder:default:chat-demo:selected-model',JSON.stringify(custom))
      localStorage.setItem('chat-demo:folder:default:chat-demo:provider-profiles',JSON.stringify({custom}))
    }
    window.sent = []
    window.audioRequests = []
    window.token = '12345678-1234-1234-1234-123456789abc'
    window.AndroidProviderApi = {
      prepare(url,method,headers,body) { sent.push({url,body}); return 'mock' },
      cancel() {}
    }
    const originalFetch = window.fetch
    window.fetch = (url, options) => {
      if (/tools\\/asr|_voice_audio/.test(String(url))) {
        audioRequests.push(String(url))
        if (!sessionStorage.cloudVoice) throw Error('Unexpected recording transfer')
        if (String(url) === '/_voice_audio/' + token) {
          return Promise.resolve(new Response(new Blob(['RIFFtest'],{type:'audio/wav'})))
        }
        if (!String(url).endsWith('/v1/tools/asr') ||
            new Headers(options.headers).get('authorization') !== 'Bearer mock-voice-key' ||
            options.method !== 'POST' || options.body.get('file').type !== 'audio/wav' ||
            options.body.get('file').size !== 8) throw Error('Wrong ASR request')
        window.asrSignal = options.signal
        const result = () => new Response(JSON.stringify({text:'  云端转写  '}))
        if (window.delayVoice) return new Promise(resolve => { window.resolveVoice = () => resolve(result()) })
        if (window.failVoice) return Promise.resolve(new Response('',{status:401}))
        return Promise.resolve(result())
      }
      if (String(url).includes('/_provider_api/')) {
        return Promise.resolve(new Response('data: {"choices":[{"index":0,"delta":{"content":"文字已送达"},"finish_reason":"stop"}]}\\n\\ndata: [DONE]\\n\\n',
          {headers:{'content-type':'text/event-stream'}}))
      }
      return originalFetch(url, options)
    }
    window.voice = (source,id,action,text) => window.dispatchEvent(
      new CustomEvent('android-'+source+'-voice',{detail:{id,action,text}}))
    window.AndroidVoiceRecording = {
      start(id,cloud) { window.currentVoice = id; window.cloud = cloud; voice('composer',id,'recording') },
      finish(id) { voice('composer',id,'transcribing') },
      cancel(id) { window.cancelledVoice = id }
    }
    window.AndroidFloatingChat.voiceState = (id,state,cloud) => { window.voiceState = [id,state,cloud] }
  ` })
  await send('Page.reload')
  await waitFor(() => evaluate("!!window.voice && !!document.querySelector('[data-settings-page=data]')"))
  await click('关闭')
  const value = () => evaluate('document.querySelector("#chat-panel textarea").value')
  const listen = async () => {
    await waitFor(() => evaluate('!!document.querySelector("button[aria-label=语音输入]")'))
    await click('语音输入')
    await waitFor(() => evaluate('!!document.querySelector("button[aria-label=结束录音并转写]")'))
  }
  await setValue('#chat-panel textarea','前后')
  await evaluate('document.querySelector("#chat-panel textarea").setSelectionRange(1,1)')
  await listen()
  await click('结束录音并转写')
  await evaluate("voice('composer',currentVoice,'result','系统转写')")
  await waitFor(async () => await value() === '前系统转写后')
  await listen()
  await click('结束录音并转写')
  await click('正在转写，点击取消')
  await evaluate("voice('composer',cancelledVoice,'result','过期回调')")
  await listen()
  await evaluate("voice('composer',currentVoice,'unavailable')")
  await hasText('无法使用系统语音识别')
  await listen()
  assert.equal(await evaluate('cloud'),false)
  await evaluate("voice('composer',currentVoice,'missingKey')")
  await hasText('「设置 → 数据管理」中配置 DeepSeek API Key')
  assert.equal(await value(),'前系统转写后')
  const floating = async () => {
    await evaluate('window.setFloating(true)')
    await waitFor(() => evaluate('!document.querySelector("[data-testid=mobile-title]")'))
    await waitFor(() => evaluate("voice('floating','hold','start'); window.voiceState?.[1] === 'starting'"))
    await evaluate("voice('floating','hold','result','说给悬浮球'); voice('floating','hold','result','重复回调')")
  }
  await floating()
  await waitFor(async () => (await value()).endsWith('说给悬浮球'))
  assert.deepEqual(await evaluate('[sent,audioRequests]'), [[],[]])
  await evaluate("sessionStorage.customVoice='yes'")
  await send('Page.reload')
  await waitFor(() => evaluate("!!window.voice && !!document.querySelector('[data-testid=mobile-title]') && document.body.innerText.includes('fixture')"))
  await floating()
  await hasText('文字已送达')
  const requests = await evaluate('sent')
  assert.equal(requests.length,1)
  assert.match(requests[0].url,/fixture.invalid/)
  assert.match(requests[0].body,/说给悬浮球/)
  assert.doesNotMatch(requests[0].body,/重复回调|audio\/wav/)
  assert.deepEqual(await evaluate('audioRequests'),[])
  console.log('PASS Android system voice without DeepSeek key, cursor insertion, cancellation, service failure, floating draft and single custom chat message')
  await evaluate("sessionStorage.cloudVoice='yes'")
  await send('Page.reload')
  await waitFor(() => evaluate("!!window.voice && !!document.querySelector('[data-testid=mobile-title]') && document.body.innerText.includes('fixture')"))
  await setValue('#chat-panel textarea','')
  await listen()
  assert.equal(await evaluate('cloud'),true)
  await evaluate("voice('composer',currentVoice,'result','系统优先')")
  await waitFor(async () => await value() === '系统优先')
  assert.deepEqual(await evaluate('audioRequests'),[])
  const submitAudio = async () => {
    await listen()
    await click('结束录音并转写')
    await evaluate("voice('composer',currentVoice,'audio',token);voice('composer',currentVoice,'audio',token)")
  }
  await evaluate('window.delayVoice=true')
  await submitAudio()
  await waitFor(() => evaluate('!!window.resolveVoice'))
  await click('正在转写，点击取消')
  assert.equal(await evaluate('resolveVoice();asrSignal.aborted'),true)
  await evaluate('window.delayVoice=false;window.failVoice=true')
  await submitAudio()
  await hasText('DeepSeek 转写未获授权')
  assert.equal(await value(),'系统优先')
  await evaluate("window.failVoice=false;document.querySelector('#chat-panel textarea').setSelectionRange(2,2)")
  await submitAudio()
  await waitFor(async () => await value() === '系统云端转写优先')
  assert.deepEqual(await evaluate('[sent.length,audioRequests.length]'),[0,6])
  await evaluate('window.setFloating(true)')
  await waitFor(() => evaluate('!document.querySelector("[data-testid=mobile-title]")'))
  await waitFor(() => evaluate("voice('floating','cloud','start');window.voiceState?.[2] === true"))
  await evaluate("voice('floating','cloud','audio',token);voice('floating','cloud','audio',token)")
  await waitFor(() => evaluate("sent.length===1 && voiceState[1]==='idle'"))
  const [message,count] = await evaluate('[sent[0],audioRequests.length]')
  assert.equal(count,8)
  assert.match(message.url,/fixture.invalid/)
  assert.match(message.body,/云端转写/)
  assert.doesNotMatch(message.body,/mock-voice-key|audio\/wav|RIFFtest/)
  await evaluate("sessionStorage.removeItem('cloudVoice')")
  console.log('PASS Android DeepSeek fallback, system priority, cancellation, auth failure, cursor insertion and one text-only floating send')
}
