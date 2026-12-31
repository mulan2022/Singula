import assert from 'node:assert/strict'
import { createToolSearch } from '../../src/services/chat/toolSearch.ts'

const available = [
  'linux_run', 'mem_search', 'chat_files_list', 'phone_alarm', 'phone_calendar', 'phone_dial',
  'phone_sms', 'phone_map', 'mem_remember', 'mem_entity', 'mem_forget', 'mem_dream',
  'diary_search', 'create_spreadsheet', 'create_document', 'create_chart', 'phone_email',
].map(name => ({ name, description: name.replaceAll('_', ' '), input_schema: {} }))
const session = createToolSearch(available)
const first = ['tool_search', 'linux_run', 'mem_search', 'chat_files_list']
const visible = () => session.tools.map(tool => tool.name)
const search = query => session.search({ id: 'test', input: { query } })
const names = query => JSON.parse(search(query).content).tools
assert.deepEqual(visible(), first)
for (const query of ['沙箱', '手机沙箱操作接口', 'linux_run', 'Python', 'shell', 'sandbox', 'Mika', 'execute_python', 'execute_shell']) {
  assert.equal(JSON.parse(search(query).content).ready[0], 'linux_run', query)
}
session.beforeRequest()
assert.deepEqual(visible(), first)
const disabled = createToolSearch(available.slice(1))
assert.deepEqual(JSON.parse(disabled.search({id:'x', input:{query:'linux_run'}}).content).tools, [])
assert.equal(createToolSearch(available.slice(0, 3)), undefined)
for (const bad of ['', 42, ' '.repeat(4), 'x'.repeat(161), {}]) assert(search(bad).is_error)
for (const bad of ['phone_camera_photo', 'phone_share', '外星飞船']) assert.deepEqual(names(bad), [])
assert.deepEqual(names('phone_alarm'), ['phone_alarm'])
assert.deepEqual(visible(), first)
session.beforeRequest()
assert.deepEqual(visible(), [...first, 'phone_alarm'])
names('PHONE_ALARM')
session.beforeRequest()
assert.deepEqual(visible(), [...first, 'phone_alarm'])
for (const [query, expected] of [
  ['手机 闹钟 定时提醒', 'phone_alarm'], ['添加日程', 'phone_calendar'],
  ['打电话', 'phone_dial'], ['发送短信', 'phone_sms'], ['帮我查日记', 'diary_search'],
  ['记住这件事', 'mem_remember'], ['删除记忆', 'mem_forget'], ['制作Ｅｘｃｅｌ表格', 'create_spreadsheet'],
  ['make a word document', 'create_document'], ['draw a bar chart', 'create_chart'],
]) {
  assert.equal(names(query)[0], expected, query)
  session.beforeRequest()
}
assert.equal(new Set(visible()).size, visible().length)
assert.deepEqual(createToolSearch(available).tools.map(t => t.name), first)
console.log('PASS ranking, exact lookup, permissions, batch boundary, per-turn reset')
