import assert from 'node:assert/strict'

export async function testReasoning({ evaluate, send, type, click, hasText, pageText, waitForButton }) {
  const load = async name => {
    await evaluate('localStorage.setItem("test-provider",' + JSON.stringify(name) + ')')
    await send('Page.reload')
    await type('确认推理参数 ' + name)
  }
  const submit = async name => {
    await click('发送')
    await hasText('用量测试 ' + name)
    return evaluate('window.mockBodies')
  }
  await load('openai-summary')
  await click('推理强度')
  await waitForButton('高')
  assert.equal(await evaluate('document.querySelector("[aria-label=推理强度] [role=switch]").ariaChecked'),'true')
  await click('高')
  const [before,after] = await submit('openai-summary')
  for (const body of [before,after]) {
    assert.deepEqual(body.reasoning,{summary:'auto',effort:'high'})
    assert.equal(body.reasoning_effort,undefined)
    assert.deepEqual(body.include,['reasoning.encrypted_content'])
  }
  assert.deepEqual(before.tools,after.tools)
  assert.deepEqual(before.instructions,after.instructions)
  assert.deepEqual(before.input,after.input.slice(0,before.input.length))
  assert.equal(after.input.at(-3).encrypted_content,'opaque-data')
  assert.equal(after.input.at(-1).call_id,'call_1')
  await hasText('末帧摘要')
  const rendered = await pageText()
  assert.equal(rendered.split('首轮摘要').length,2)
  assert.equal(rendered.split('末帧摘要').length,2)
  assert.equal(rendered.split('用量测试 openai-summary').length,2)
  assert(!rendered.includes('opaque-data'))
  await load('openai-hidden')
  const [hidden] = await submit('openai-hidden')
  assert.deepEqual(hidden.reasoning,{effort:'low'})
  assert(!(await pageText()).includes('末帧摘要'))
  await load('openai-reject')
  const [rejected,retried] = await submit('openai-reject')
  assert.deepEqual(rejected.reasoning,{summary:'auto',effort:'medium'})
  assert.deepEqual(retried,{...rejected,reasoning:{effort:'medium'}})
  await load('openai-legacy')
  assert.equal(await evaluate('!!document.querySelector("button[aria-label=推理强度]")'),false)
  assert.equal((await submit('openai-legacy'))[0].reasoning,undefined)
  console.log('PASS OpenAI effort, summary visibility, tool replay, final frames, de-duplication, unsupported option and legacy model')
  for (const [provider,label,expected] of [
    ['kimi','最高',{reasoning_effort:'max'}],
    ['glm','开启思考',{thinking:{type:'enabled'}}],
    ['qwen','开启思考',{enable_thinking:true}],
    ['hunyuan','高',{reasoning_effort:'high'}],
    ['gemini','低',{reasoning_effort:'low',extra_body:{google:{thinking_config:{include_thoughts:true}}}}],
    ['grok','超高',{reasoning:{effort:'xhigh'}}],
  ]) {
    await load(provider)
    await click('推理强度')
    await waitForButton(label)
    await click(label)
    const [body] = await submit(provider)
    for (const [field,value] of Object.entries(expected)) assert.deepEqual(body[field],value,provider)
    assert.equal(body.include_reasoning,undefined)
    assert.equal(body.reasoning?.summary,undefined)
  }
  console.log('PASS provider-specific effort controls and request fields for Kimi, GLM, Qwen, Hunyuan, Gemini and Grok')
  for (const provider of ['claude','custom-anthropic']) {
    await load(provider)
    if (!await evaluate('document.querySelector("button[aria-label=深度思考]").ariaPressed === "true"')) {
      await click('深度思考')
    }
    const [body] = await submit(provider)
    assert.deepEqual(body.thinking,{type:'adaptive',display:'summarized'})
    await hasText('Claude 思考摘要')
    assert(!(await pageText()).includes('mock-signature'))
    await click('深度思考')
  }
  console.log('PASS Claude and Anthropic-compatible summarized thinking with signature kept out of the UI')
}
