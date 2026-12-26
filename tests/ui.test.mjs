import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  rows, pages, envelope, history, listRoute, historyRoute, marker, prompt, answer
} from './fixtures.mjs';
import { readEntries } from './zip.mjs';

const source = readFileSync(new URL('../deepseek-harness-exporter.user.js', import.meta.url), 'utf8');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, label, timeout = 9000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error('等待超时：' + label);
    await sleep(15);
  }
}

function setup(token = 'synthetic-secret-token') {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://chat.deepseek.com/a/chat/s/synthetic', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  // A closed shadow root normally hides internals; tests need to click the controls.
  const attach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (init) { return attach.call(this, { ...init, mode: 'open' }); };
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  Object.defineProperty(window, 'crypto', {
    configurable: true, value: { subtle: { digest: async () => Uint8Array.from([0x12, 0x34, 0x56]) } },
  });
  window.localStorage.setItem('userToken', JSON.stringify({ value: token, __version: 1 }));
  const requests = [], blobs = new Map(), revoked = [], downloads = [];
  let serial = 0, directoryCall = 0;
  const behavior = { hang: new Set(), fail: new Set() };
  const reply = data => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => structuredClone(data) });
  window.fetch = (input, init = {}) => {
    const url = new window.URL(String(input));
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: init.method,
      mode: init.mode, credentials: init.credentials, cache: init.cache, redirect: init.redirect, headers: { ...init.headers } });
    if (url.pathname === listRoute) return Promise.resolve(reply(envelope(pages[directoryCall++])));
    if (url.pathname === historyRoute) {
      const id = url.searchParams.get('chat_session_id');
      if (behavior.hang.has(id)) return new Promise((resolve, reject) => {
        const abort = () => reject(new window.DOMException('Aborted', 'AbortError'));
        if (init.signal.aborted) abort(); else init.signal.addEventListener('abort', abort, { once: true });
      });
      if (behavior.fail.has(id)) return Promise.resolve(reply(envelope(null, 1)));
      const row = rows.find(item => item.id === id);
      return Promise.resolve(reply(envelope(history(row))));
    }
    return Promise.reject(new Error('unexpected request ' + url.pathname));
  };
  window.URL.createObjectURL = blob => {
    const value = 'blob:test/' + (++serial);
    blobs.set(value, blob);
    return value;
  };
  window.URL.revokeObjectURL = value => { revoked.push(value); };
  window.HTMLAnchorElement.prototype.click = function () {
    downloads.push({ href: this.getAttribute('href'), download: this.download, text: this.textContent });
  };
  window.eval(source);
  const host = window.document.getElementById('dsh-local-export');
  assert.ok(host && host.shadowRoot, 'userscript mounted host with inspectable shadow root');
  const root = host.shadowRoot;
  const dialog = root.querySelector('dialog'), query = root.querySelector('input[type=search]');
  const only = dialog.querySelector('input[type=checkbox]');
  const counts = root.querySelector('.counts'), status = root.querySelector('.status');
  const list = root.querySelector('.list'), links = root.querySelector('.links'), issues = root.querySelector('.issues');
  const button = text => [...root.querySelectorAll('button')].find(node => node.textContent.trim().startsWith(text));
  const boxes = () => [...list.querySelectorAll('.row input[type=checkbox]')];
  const search = value => { query.value = value; query.dispatchEvent(new window.Event('input', { bubbles: true })); };
  const setBox = (index, checked, shiftKey = false) => {
    const box = boxes()[index];
    assert.ok(box, 'row checkbox ' + index);
    box.checked = checked;
    box.dispatchEvent(new window.MouseEvent('change', { bubbles: true, shiftKey }));
  };
  return { dom, window, root, dialog, query, only, counts, status, list, links, issues, button, boxes, search, setBox,
    requests, blobs, revoked, downloads, behavior, token };
}

test('界面全流程：分页去重、搜索、全选、反选、清空、只看已选、Shift 连选、正文搜索、导出下载', async t => {
  const h = setup();
  t.after(() => h.window.close());
  h.root.querySelector('#launch').click();
  assert.equal(h.dialog.open, true);
  await until(() => h.counts.textContent.includes('全部 5') && h.button('取消任务').hidden, '目录加载');
  const directory = h.requests.filter(r => r.path === listRoute);
  assert.equal(directory.length, 3);
  assert.deepEqual(directory.map(r => r.query['lte_cursor.pinned']), ['false', 'true', 'false']);
  assert.equal(directory[0].query['lte_cursor.updated_at'], undefined);
  assert.equal(directory[1].query['lte_cursor.updated_at'], String(rows[0].updated_at));
  assert.equal(directory[2].query['lte_cursor.updated_at'], String(rows[2].updated_at));
  assert.equal(h.boxes().length, 5, '重复边界按 ID 去重');
  assert.equal(h.boxes().filter(box => box.checked).length, 0);

  h.search('ＡＬＰＨＡ'); // NFKC + case folding
  assert.equal(h.boxes().length, 2);
  assert.match(h.counts.textContent, /匹配 2.*已选 0/);
  h.button('全选匹配').click();
  assert.match(h.counts.textContent, /已选 2/);
  assert.ok(h.boxes().every(box => box.checked));
  h.button('清空全部').click();
  assert.match(h.counts.textContent, /已选 0/);

  h.search('中文');
  assert.equal(h.boxes().length, 3);
  h.button('反选匹配').click();
  assert.match(h.counts.textContent, /匹配 3.*已选 3/);
  h.search('alpha'); // 切回窄筛选；之前匹配“中文”但不在 alpha 的选中项要保留
  assert.equal(h.boxes().length, 2);
  assert.match(h.counts.textContent, /匹配 2.*已选 3/);
  h.button('反选匹配').click();
  assert.match(h.counts.textContent, /匹配 2.*已选 1/);
  assert.ok(h.boxes().every(box => !box.checked));
  h.button('全选匹配').click();
  assert.match(h.counts.textContent, /已选 3/);
  h.only.checked = true;
  h.only.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  assert.equal(h.boxes().length, 2); // 与当前 alpha 条件同时生效
  assert.ok(h.boxes().every(box => box.checked));
  h.search('');
  assert.equal(h.boxes().length, 3);
  assert.ok(h.boxes().every(box => box.checked));
  h.only.checked = false;
  h.only.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  h.button('清空全部').click();
  assert.match(h.counts.textContent, /已选 0/);

  h.search('中文');
  h.setBox(0, true);
  assert.deepEqual(h.boxes().map(box => box.checked), [true, false, false]);
  h.setBox(2, true, true); // 从第一项 Shift 连选到第三项
  assert.deepEqual(h.boxes().map(box => box.checked), [true, true, true]);
  assert.match(h.counts.textContent, /已选 3/);
  h.setBox(1, false, true); // 仍以第一项为锚点，批量取消前三项中的第一、二项
  assert.deepEqual(h.boxes().map(box => box.checked), [false, false, true]);
  assert.match(h.counts.textContent, /已选 1/);
  h.button('清空全部').click();

  h.search('字符测试');
  assert.equal(h.boxes().length, 0);
  const historyBefore = h.requests.filter(r => r.path === historyRoute).length;
  h.button('同时搜正文').click();
  await until(() => h.button('仅搜标题和 ID') && h.counts.textContent.includes('含正文命中 5'), '正文搜索完成');
  assert.equal(h.requests.filter(r => r.path === historyRoute).length, historyBefore + 5);
  assert.equal(h.boxes().length, 5);
  assert.equal(h.button('同时搜正文'), undefined);
  h.button('仅搜标题和 ID').click();
  assert.equal(h.boxes().length, 0);
  assert.doesNotMatch(h.counts.textContent, /含正文命中/);

  h.search('BETA');
  assert.equal(h.boxes().length, 1);
  h.button('全选匹配').click();
  assert.match(h.counts.textContent, /已选 1/);
  h.button('导出所选').click();
  await until(() => h.downloads.length === 1 && h.status.textContent.startsWith('已生成 1 个 ZIP'), 'ZIP 下载');
  const link = h.links.querySelector('a');
  assert.ok(link && link.download.startsWith('deepseek_data-selected-') && link.download.endsWith('.zip'));
  assert.equal(h.downloads[0].href, link.getAttribute('href'));
  const blob = h.blobs.get(link.getAttribute('href'));
  assert.equal(blob.type, 'application/zip');
  const files = readEntries(await blob.arrayBuffer());
  assert.deepEqual(files.get('chat_session_index.json').map(row => row.id), [rows[1].id]);
  const exported = files.get('chat_sessions/' + rows[1].id + '.json');
  assert.equal(exported.title, rows[1].title);
  assert.equal(exported.messages[0].fragments.find(f => f.type === 'REQUEST').content, prompt);
  assert.equal(exported.messages[1].fragments.find(f => f.type === 'RESPONSE').content, answer);
  assert.ok(exported.messages[1].fragments.some(f => f.type === 'TOOL_OPEN' && f.url));

  assert.ok(h.requests.length >= 4 && h.requests.every(r => r.method === 'GET'));
  assert.ok(h.requests.every(r => [listRoute, historyRoute].includes(r.path)));
  assert.ok(h.requests.every(r => r.headers.Authorization === 'Bearer ' + h.token));
  assert.ok(h.requests.every(r => r.mode === 'same-origin' && r.credentials === 'same-origin' && r.redirect === 'error' && r.cache === 'no-store'));
  assert.equal(h.root.textContent.includes(h.token), false);
  assert.equal(h.root.textContent.includes(marker), false);
  assert.equal(JSON.stringify([...files]).includes(marker), false);

  h.button('关闭').click();
  assert.equal(h.dialog.open, false);
  assert.equal(h.links.children.length, 0);
  assert.deepEqual(h.revoked, [link.getAttribute('href')]);
});

test('界面取消：正在读取历史时点击取消，不生成 ZIP 或下载', async t => {
  const h = setup();
  t.after(() => h.window.close());
  h.root.querySelector('#launch').click();
  await until(() => h.counts.textContent.includes('全部 5'), '目录加载');
  h.search('BETA');
  h.button('全选匹配').click();
  h.behavior.hang.add(rows[1].id);
  h.button('导出所选').click();
  await until(() => h.requests.some(r => r.path === historyRoute && r.query.chat_session_id === rows[1].id) && !h.button('取消任务').hidden, '历史请求在途');
  h.button('取消任务').click();
  await until(() => h.status.textContent.includes('已取消导出，未生成文件'), '取消完成');
  assert.equal(h.button('取消任务').hidden, true);
  assert.equal(h.downloads.length, 0);
  assert.equal(h.links.children.length, 0);
  assert.equal(h.blobs.size, 0);
});

test('界面部分失败：单个历史业务失败不阻断其他所选会话，报告失败且只打包成功项', async t => {
  const h = setup();
  t.after(() => h.window.close());
  h.root.querySelector('#launch').click();
  await until(() => h.counts.textContent.includes('全部 5'), '目录加载');
  h.button('全选匹配').click();
  h.behavior.fail.add(rows[0].id);
  h.button('导出所选').click();
  await until(() => h.downloads.length === 1 && h.status.textContent.includes('已生成 1 个 ZIP'), '部分失败后生成');
  assert.match(h.status.textContent, /4 个会话.*1 条失败未包含/);
  assert.equal(h.issues.hidden, false);
  assert.match(h.issues.textContent, /1 条失败/);
  assert.match(h.issues.textContent, /未导出.*Beta|未导出.*Alpha/);
  assert.match(h.issues.textContent, /biz_code 1/);
  const [link] = h.links.querySelectorAll('a');
  const files = readEntries(await h.blobs.get(link.getAttribute('href')).arrayBuffer());
  const ids = files.get('chat_session_index.json').map(row => row.id);
  assert.equal(ids.length, 4);
  assert.equal(ids.includes(rows[0].id), false);
  assert.deepEqual(new Set(ids), new Set(rows.slice(1).map(row => row.id)));
});
