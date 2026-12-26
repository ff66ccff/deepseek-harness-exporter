import assert from 'node:assert/strict';
import test from 'node:test';
import { loadBefore } from './userscript.mjs';
import { rows, history, marker, manual, prompt, answer, reasoning } from './fixtures.mjs';

const { HarnessV3: { convert } } = loadBefore('const utf8 =', 'HarnessV3');
const [meta] = rows;

test('映射整棵消息树，保留指定分支、秒小数、Unicode 与空白', () => {
  const { index, file, branch } = structuredClone(convert(meta, history()));
  assert.equal(file.id, meta.id);
  assert.equal(file.title, meta.title);
  assert.equal(file.inserted_at, '2026-01-01T00:00:00.000Z');
  assert.equal(index.id, meta.id);
  assert.equal(index.inserted_at, file.inserted_at);
  assert.equal(index.updated_at, '2026-01-01T00:00:08.125Z');
  assert.equal(file.current_message_id, 7);
  assert.deepEqual(branch.map(m => m.id), [1, 7]);
  assert.deepEqual(file.messages.map(m => [m.id, m.parent_id, m.role, m.status]), [
    [1, null, 'USER', 'FINISHED'], [7, 1, 'ASSISTANT', 'FINISHED'], [9, 1, 'ASSISTANT', 'FINISHED'],
  ]);
  const [user, reply] = file.messages;
  assert.equal(user.inserted_at, '2026-01-01T00:00:00.125Z');
  assert.equal(user.fragments.find(f => f.type === 'REQUEST').content, prompt);
  assert.equal(reply.fragments.find(f => f.type === 'THINK').content, reasoning);
  assert.equal(reply.fragments.find(f => f.type === 'RESPONSE').content, answer);
  assert.equal(user.fragments.find(f => f.type === 'FILE').files[0].export_path, null);
  assert.equal(JSON.stringify({ file, index }).includes(marker), false);
});

test('TOOL_OPEN 兼容网页嵌套 result 以及导出格式的顶层字段', () => {
  for (const value of [{ result: manual }, manual]) {
    const data = history();
    data.chat_messages[1].fragments[2] = { type: 'TOOL_OPEN', status: 'FINISHED', ...value };
    const open = convert(meta, data).file.messages[1].fragments.find(f => f.type === 'TOOL_OPEN');
    assert.equal(open?.url, manual.url);
    assert.equal(open.title, manual.title);
  }
});

test('无当前分支时回退最大 ID，未完成状态不会变成正常回答', () => {
  const data = history();
  data.chat_session.current_message_id = null;
  data.chat_messages[2].status = 'INCOMPLETE';
  data.chat_messages.reverse();
  const { file, branch } = convert(meta, data);
  assert.equal(file.current_message_id, 9);
  assert.equal(branch.at(-1).status, 'INCOMPLETE');
});

test('旧版纯文本与思考映射到单独的片段', () => {
  const data = history();
  Object.assign(data.chat_messages[0], { fragments: [], content: prompt });
  Object.assign(data.chat_messages[1], { fragments: [], content: answer, thinking_content: reasoning });
  const { branch } = structuredClone(convert(meta, data));
  assert.deepEqual(branch[0].fragments, [{ type: 'REQUEST', content: prompt }]);
  assert.deepEqual(branch[1].fragments, [
    { type: 'THINK', content: reasoning }, { type: 'RESPONSE', content: answer },
  ]);
});

for (const [reason, mutate, expected] of [
  ['空会话', d => d.chat_messages.length = 0, /空会话/],
  ['错误会话', d => d.chat_session.id = rows[1].id, /ID/],
  ['增量缓存', d => d.cache_control = 'MERGE', /增量|缓存/],
  ['消息未取完', d => d.has_more = true, /完整|更多/],
  ['重复 ID', d => d.chat_messages.push(d.chat_messages[0]), /重复/],
  ['断链', d => d.chat_messages[1].parent_id = 100, /父/],
  ['成环', d => d.chat_messages[0].parent_id = 7, /环/],
  ['整轮被过滤', d => d.chat_messages[1].status = 'CONTENT_FILTER', /用户轮次|过滤/],
]) {
  test('拒绝无效会话 · ' + reason, () => {
    const data = history();
    mutate(data);
    assert.throws(() => convert(meta, data), expected);
  });
}
