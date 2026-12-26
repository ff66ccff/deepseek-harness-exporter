import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBefore } from './userscript.mjs';
import { rows, history } from './fixtures.mjs';

const { Selection, HarnessV3 } = loadBefore('  const style =', 'Selection, HarnessV3');
const ids = values => Array.from(values, value => value.id);

test('搜索不区分大小写与全半角，并可组合只看已选', () => {
  assert.deepEqual(ids(Selection.filter(rows, { query: 'ＡＬＰＨＡ' })), [rows[0].id, rows[2].id]);
  assert.deepEqual(ids(Selection.filter(rows, { query: rows[1].id.toUpperCase() })), [rows[1].id]);
  assert.deepEqual(ids(Selection.filter(rows, { query: '[x].*' })), [rows[1].id]);
  const selected = new Set([rows[0].id, rows[3].id]);
  assert.deepEqual(ids(Selection.filter(rows, { query: '中文', selected, onlySelected: true })), [rows[0].id]);
  assert.deepEqual(ids(Selection.filter(rows, { query: '中文', bodyQuery: '中文', hits: new Set([rows[1].id]), })),
    [rows[0].id, rows[1].id, rows[2].id, rows[4].id]);
});

test('全选匹配、反选匹配、清空仅作用于传入集合，保留筛选外已选', () => {
  const selected = new Set();
  const alpha = Selection.filter(rows, { query: 'alpha' });
  Selection.choose(selected, ids(alpha), 'all');
  assert.deepEqual([...selected], [rows[0].id, rows[2].id]);
  Selection.choose(selected, [rows[4].id], 'all');
  assert.equal(selected.size, 3);
  Selection.choose(selected, ids(alpha), 'invert');
  assert.deepEqual([...selected], [rows[4].id]);
  Selection.choose(selected, ids(alpha), 'invert');
  assert.deepEqual(new Set(selected), new Set([rows[0].id, rows[2].id, rows[4].id]));
  Selection.choose(selected, ids(alpha), 'invert');
  assert.deepEqual([...selected], [rows[4].id]);
  Selection.choose(selected, [rows[1].id], 'clear');
  assert.equal(selected.size, 0);
});

test('Shift 范围跨分页数据按当前匹配顺序计算，可整批勾选或取消', () => {
  const alpha = Selection.filter(rows, { query: 'alpha' });
  assert.deepEqual(ids(Selection.range(alpha, rows[2].id, rows[0].id)), [rows[0].id, rows[2].id]);
  assert.deepEqual(ids(Selection.range(rows, 'missing', rows[0].id)), []);
  const many = Array.from({ length: 125 }, (_, i) => ({ id: 'session-' + i, title: i % 2 ? '偶数批' : '奇数批', updated_at: i }));
  const even = Selection.filter(many, { query: '偶数批' });
  assert.equal(even.length, 62);
  const selected = Selection.choose(new Set(), ids(even), 'all');
  assert.equal(selected.size, 62);
  assert.equal(selected.has('session-0'), false);
  assert.equal(selected.has('session-124'), false);
  const span = Selection.range(many, 'session-0', 'session-124');
  assert.equal(span.length, 125);
  Selection.apply(selected, ids(span), false);
  assert.equal(selected.size, 0);
});

test('正文命中只检查当前分支的文本片段，保留 Unicode 原文', () => {
  const conversion = HarnessV3.convert(rows[0], history());
  assert.equal(Selection.bodyMatches(conversion, '字符测试'), true);
  assert.equal(Selection.bodyMatches(conversion, '示例分析 ΑΒΓ'), true);
  assert.equal(Selection.bodyMatches(conversion, 'ＩＮＡＣＴＩＶＥ'), false);
  assert.equal(Selection.bodyMatches(conversion, '   '), false);
});
