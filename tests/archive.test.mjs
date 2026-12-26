import test from 'node:test';
import assert from 'node:assert/strict';
import { rows, history, prompt, answer, reasoning, marker } from './fixtures.mjs';
import { loadBefore } from './userscript.mjs';
import { readEntries } from './zip.mjs';
import { importOffline, pluginVersion } from './official-import.mjs';

const { HarnessV3, jsonEntry, pack } = loadBefore('const LIST =', 'HarnessV3, jsonEntry, pack');

function item(row) {
  const { file, index } = HarnessV3.convert(row, history(row));
  return { index, entry: jsonEntry('chat_sessions/' + row.id + '.json', file) };
}

test('ZIP v3 的文件名、索引、CRC、Unicode 和隐私字段', async () => {
  const selection = [rows[0], rows[3]];
  const archives = pack(selection.map(item));
  assert.equal(archives.length, 1);
  assert.equal(archives[0].blob.type, 'application/zip');
  const files = readEntries(await archives[0].blob.arrayBuffer());
  assert.deepEqual(files.get('chat_session_index.json').map(r => r.id), selection.map(r => r.id));
  for (const meta of selection) {
    const file = files.get('chat_sessions/' + meta.id + '.json');
    assert.equal(file.title, meta.title);
    assert.equal(file.messages[0].fragments.find(f => f.type === 'REQUEST').content, prompt);
    assert.equal(file.messages[1].fragments.find(f => f.type === 'RESPONSE').content, answer);
  }
  assert.equal(JSON.stringify([...files]).includes(marker), false);
});

test('不生成空包，不接受重复会话，1001 条分包且无丢失', async () => {
  assert.equal(pack([]).length, 0);
  const first = item(rows[0]);
  assert.throws(() => pack([first, first]), /重复/);
  const batch = Array.from({ length: 1001 }, (_, i) => item({ ...rows[1], id: 'select-' + i }));
  const archives = pack(batch);
  assert.equal(archives.length, 2);
  const actual = [];
  for (const { blob } of archives) {
    const files = readEntries(await blob.arrayBuffer());
    actual.push(...files.get('chat_session_index.json').map(r => r.id));
  }
  assert.deepEqual(actual, batch.map(x => x.index.id));
});

test('官方插件 ' + (pluginVersion || '') + ' 读取 ZIP、校验日志并只恢复当前分支', {
  skip: pluginVersion ? false : '未安装本地官方导入插件，可设置 DSH_IMPORT_DIR',
}, async () => {
  const [archive] = pack([item(rows[0]), item(rows[3])]);
  const { result, sessions, attached } = await importOffline(Buffer.from(await archive.blob.arrayBuffer()));
  assert.deepEqual(result.skipped, []);
  assert.equal(result.omittedByLimit, 0);
  assert.equal(result.sessionIds.length, 2);
  assert.deepEqual(new Set(attached), new Set(result.sessionIds));
  assert.equal(sessions.length, 2);
  for (const { seed } of sessions) {
    const user = seed.find(e => e.type === 'user/message').data;
    assert.equal(user.content.find(c => c.type === 'text').text, prompt);
    assert.ok(user.content.some(c => c.type === 'file'));
    const blocks = seed.filter(e => e.type === 'assistant/message').flatMap(e => e.data.message.content);
    assert.ok(blocks.some(c => c.type === 'reasoning' && c.text === reasoning));
    assert.deepEqual(blocks.filter(c => c.type === 'text').map(c => c.text), [answer]);
    assert.equal(seed.find(e => e.type === 'turn/end').data.reason.kind, 'completed');
    assert.deepEqual(seed.filter(e => e.type === 'tool/call').map(e => e.data.name), ['web_search', 'web_fetch']);
  }
});
