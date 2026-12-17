import test from 'node:test';
import assert from 'node:assert/strict';
import { toolActivities } from '../src/tool-activity.js';

function fixture(agent) {
  const { adapt, observe } = toolActivities(agent, 'D:/demo');
  const events = [];
  const emit = event => events.push(adapt(event));
  const frame = (type, native, events = []) => observe({ kind:'frame', body:{type, native, events} }, emit);
  const begin = (tool, args, callId='t') => emit({kind:'tool_call_started', callId, tool,
    input: typeof args === 'string' ? args : JSON.stringify(args)});
  const end = (data = {}, callId='t') => adapt({kind:'tool_call_ended', callId, result:'ok', ...data});
  return { events, frame, begin, end, emit, observe };
}

test('Codex native image and completed patch, no duplicate, no external path', () => {
  const { events, frame, begin, end } = fixture('codex');
  const item = { id:'pic', type:'imageView', path:'d:/demo/图.png' };
  frame('item/completed',{ item, secret: 'private' });
  assert.equal(events.length, 2);
  assert.deepEqual(events[1].activity.pictures, [{path:'图.png'}]);
  frame('item/completed',{item},[{kind:'tool_call_ended'}]);
  frame('item/completed',{item:{...item,path:'D:/demo2/pic.png'}});
  assert.equal(events.length, 2);
  assert.doesNotMatch(JSON.stringify(events), /private/);
  begin('fileChange', []);
  frame('item/completed', { item:{id:'t', type:'fileChange', status:'completed',
    changes:[{path:'D:/demo/main.ts',kind:{type:'update'},diff:'-before\n+after'}]} });
  assert.equal(end({fileChanges:[{path:'main.ts',kind:'modified'}]}).activity.patches[0].diff, '-before\n+after');
  begin('commandExecution','apply_patch ...');
  assert.equal(end({content:[{type:'text',text:'Success. Updated the following files:\nM app.js'}]}).activity.patches[0].path,'app.js');
});

test('Claude streamed inputs are replaced, concurrent Read returns the native image only once', () => {
  const { emit, begin, end } = fixture('claude');
  begin('Edit');
  emit({kind:'tool_call_input_delta',callId:'t',delta:'{"bad":'});
  begin('Read',{file_path:'pic.png'},'other');
  emit({kind:'tool_call_input',callId:'t',input:JSON.stringify({file_path:'demo.txt',old_string:'old',new_string:'new'})});
  const result = end({content:[{type:'image',mediaType:'image/png',data:'YWJj'}]},'other');
  assert.equal(result.content.length,1);
  assert.equal(result.activity.kind,'image');
  assert.equal(JSON.stringify(result).split('YWJj').length,2);
  assert.equal(end().activity.patches[0].diff,'-old\n+new');
});

test('Kimi ACP delayed tool arguments, terminal by ID, and paths only in current project', () => {
  const { begin, emit, observe, end } = fixture('kimi');
  begin('ReadMediaFile');
  emit({kind:'tool_call_input',callId:'t',input:'{"path":"img.png"}'});
  assert.deepEqual(end().activity.pictures,[{path:'img.png'}]);
  begin('Bash',{command:'node check.cjs'});
  const request = {kind:'request',direction:'toApp',id:'req',body:{type:'terminal/output',native:{terminalId:'a'}}};
  observe(request);
  observe({kind:'response',requestId:'req',body:{kind:'answered',native:{output:'CHECK_OK',exitStatus:{exitCode:0}}}});
  const result = end({content:[{type:'other',value:{type:'terminal',terminalId:'a'}}]});
  assert.equal(result.content[0].text,'CHECK_OK');
  assert.equal(result.exitCode,0);
  begin('ReadMediaFile',{path:'../outside.png'});
  assert.deepEqual(end().activity.pictures,[]);
});

test('Antigravity ACP native diff wins over an empty edit, command, file and generated image metadata', () => {
  const { begin, frame, end } = fixture('antigravity');
  begin('read_file',{Path:'D:/demo/sample.png'});
  assert.deepEqual(end().activity.pictures,[{path:'sample.png'}]);
  begin('edit_file',{Path:'demo.txt',Target:'before',Replacement:'after'});
  assert.deepEqual(end().activity.patches,[{path:'demo.txt',kind:'modified',diff:'-before\n+after'}]);
  begin('replace_file_content',{TargetFile:'D:/demo/a.ts'});
  frame('tool_call_update',{toolCallId:'t',kind:'edit',content:[{type:'diff',path:'a.ts',
    oldText:'shared\nbefore\nend',newText:'shared\nafter\nend'}]});
  assert.deepEqual(end().activity.patches,[{path:'a.ts',kind:'modified',diff:'-before\n+after'}]);
  begin('run_command',{CommandLine:'node check.cjs'});
  frame('tool_call_update',{toolCallId:'t',kind:'execute',rawOutput:{stdout:'done',env:'private'}});
  const cmd = end();
  assert.equal(cmd.activity.label, 'node check.cjs');
  assert.equal(cmd.activity.command,true);
  assert.equal(cmd.content[0].text,'done');
  assert.doesNotMatch(JSON.stringify(cmd),/private/);
  begin('view_file',{AbsolutePath:'D:/demo/icon.png'});
  assert.deepEqual(end().activity.pictures,[{path:'icon.png'}]);
  begin('generate_image',{});
  assert.equal(end({content:[{type:'image',mediaType:'image/png',data:'YWJj'}]}).activity.kind,'image');
});

test('DSH pwsh, read_image and edits use file_path. No attachment internals on wire', () => {
  const { begin, end } = fixture('dsh');
  begin('pwsh',{command:'node check.cjs',workdir:'.'});
  assert.equal(end().activity.kind,'command');
  begin('read_image',{file_path:'pic.png'});
  const r = end({content:[{type:'other',value:{attachment:'private'}}]});
  assert.deepEqual(r.activity.pictures,[{path:'pic.png'}]);
  assert.doesNotMatch(JSON.stringify(r),/private/);
  begin('edit',{file_path:'a.txt',old_string:'a',new_string:'b'});
  assert.equal(end().activity.patches[0].diff,'-a\n+b');
});

test('failed tools and calls from earlier turns never claim completed edits', () => {
  const { begin, end, emit } = fixture('claude');
  begin('Edit',{file_path:'test',old_string:'a',new_string:'b'});
  assert.deepEqual(end({result:'failed'}).activity.patches,[]);
  begin('Bash','echo old'); emit({kind:'turn_ended'});
  assert.equal(end().activity,undefined);
});
