// ==UserScript==
// @name         DeepSeek 会话导出 · Harness
// @namespace    local.deepseek.harness.exporter
// @version      1.0.0
// @description  按标题或正文筛选 DeepSeek 会话，批量导出为 DeepSeek Harness 可导入的 ZIP v3。
// @match        https://chat.deepseek.com/*
// @run-at       document-idle
// @noframes
// @grant        none
// ==/UserScript==

// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

(() => {
  'use strict';

  const ORIGIN = 'https://chat.deepseek.com';
  const MiB = 1024 * 1024;
  const isText = value => typeof value === 'string';
  const array = value => Array.isArray(value) ? value : [];
  const asText = value => isText(value) ? value : null;
  const validId = id => isText(id) && /^[A-Za-z0-9_-]{1,160}$/.test(id);

  // Only explicitly authored messages may reach the UI. Never log a response or request.
  class Problem extends Error {
    constructor(message, fatal = false) {
      super(message);
      this.fatal = fatal;
    }
  }
  function check(ok, message, fatal = false) {
    if (!ok) throw new Problem(message, fatal);
  }

  // DeepSeek Harness deepseek-chat-import v3 (format.ts and conversation.ts).
  // Pure adapter. Do not copy arbitrary API fields, attachment links or auth metadata.
  const HarnessV3 = (() => {
    function iso(value) {
      if (isText(value) && /^\d+(\.\d+)?$/.test(value)) value = Number(value);
      const ms = isText(value) ? Date.parse(value) :
        Number.isFinite(value) ? Math.round(value < 1e11 ? value * 1000 : value) : NaN;
      return ms >= 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;
    }

    function messageId(value) {
      if (isText(value) && /^\d+$/.test(value)) value = Number(value);
      check(Number.isSafeInteger(value) && value >= 0, '消息 ID 或父 ID 无效');
      return value;
    }

    function normalizeFragment(f) {
      if (!isText(f?.type)) return null;
      const type = f.type.toUpperCase();
      const status = asText(f.status) ?? 'INCOMPLETE';
      const stage = Number.isSafeInteger(f.stage_id) ? { stage_id: f.stage_id } : {};
      switch (type) {
        case 'REQUEST':
        case 'RESPONSE':
        case 'TEMPLATE_RESPONSE':
        case 'TIP':
        case 'THINK': {
          if (!isText(f.content)) return null;
          const part = { type, content: f.content };
          if (type === 'THINK' && Number.isFinite(f.elapsed_secs) && f.elapsed_secs >= 0) {
            part.elapsed_secs = f.elapsed_secs;
          }
          return part;
        }
        case 'SEARCH':
          if (!Array.isArray(f.queries) || !f.queries.every(isText) ||
              !Array.isArray(f.results) || !f.results.every(row => isText(row?.url))) return null;
          return normalizeFragment({ ...f, type: 'TOOL_SEARCH' });
        case 'TOOL_SEARCH': {
          const queries = array(f.queries).filter(isText);
          if (!queries.length && isText(f.query)) queries.push(f.query);
          const results = array(f.results).filter(row => isText(row?.url)).map(row => ({
            url: row.url, title: asText(row.title), snippet: asText(row.snippet),
            published_at: asText(row.published_at) ?? iso(row.published_at)
          }));
          if (!queries.length && !results.length && !Array.isArray(f.results)) return null;
          return { type, queries, results, ...stage, ...(isText(f.status) ? { status } : {}) };
        }
        case 'TOOL_OPEN':
          return {
            type, status, url: asText(f.url) ?? asText(f.result?.url),
            title: asText(f.title) ?? asText(f.result?.title), ...stage
          };
        case 'TOOL_FIND':
          return { type, status, ...(isText(f.pattern) ? { pattern: f.pattern } : {}), ...stage };
        case 'READ_LINK':
          return { type, results: array(f.results).filter(Boolean).map(row => ({
            url: asText(row.url), title: asText(row.title)
          })) };
        case 'TOOL_IMAGE_SEARCH':
          // The importer uses the result count only. Never carry signed image URLs.
          return { type, status, results: array(f.results).map(() => ({})), ...stage };
        case 'PARTIAL_FILE_READ':
          return Number.isFinite(f.ratio) ? { type, ratio: f.ratio } : null;
        case 'FILE': {
          const files = array(f.files).map(file => {
            const id = file?.id ?? file?.file_id;
            if (!(isText(id) || Number.isSafeInteger(id)) || !String(id) || !isText(file.file_name)) return null;
            return {
              id: String(id), file_name: file.file_name, is_image: file.is_image === true,
              file_size: Number.isSafeInteger(file.file_size) && file.file_size >= 0 ? file.file_size : 0,
              export_path: null
            };
          }).filter(Boolean);
          return files.length ? { type, files } : null;
        }
        default:
          return null;
      }
    }

    function fragmentsOf(m, role, notes) {
      const parts = [];
      for (const raw of array(m.fragments)) {
        const f = normalizeFragment(raw);
        if (f) parts.push(f);
        else notes.add('已略去未知或无效片段');
      }
      // Legacy responses sometimes use plain text instead of fragment arrays.
      if (role === 'ASSISTANT' && isText(m.thinking_content) && m.thinking_content &&
          !parts.some(f => f.type === 'THINK')) {
        parts.unshift({ type: 'THINK', content: m.thinking_content });
      }
      const primary = role === 'USER' ? 'REQUEST' : 'RESPONSE';
      if (isText(m.content) && m.content && !parts.some(f => f.type === primary || f.type === 'TEMPLATE_RESPONSE')) {
        parts.push({ type: primary, content: m.content });
      }
      if (role === 'USER') {
        check(parts.some(f => f.type === 'REQUEST' && f.content.trim() || f.type === 'FILE'),
          '用户消息没有可识别的文本或文件');
      } else if (!parts.some(f => f.type === 'RESPONSE' && f.content.trim())) {
        notes.add('含空回答或模板回答');
      }
      return parts;
    } // fragmentsOf

    function selectBranch(messages, current, notes) {
      const byId = new Map();
      let latest = -1;
      for (const m of messages) {
        check(!byId.has(m.id), '消息 ID 重复');
        byId.set(m.id, m);
        latest = Math.max(latest, m.id);
      }
      const verified = new Set();
      for (const m of messages) {
        if (verified.has(m.id)) continue;
        const path = new Set();
        let id = m.id;
        while (id !== null && !verified.has(id)) {
          check(!path.has(id), '消息树含环');
          check(byId.has(id), '消息树缺少父消息');
          path.add(id);
          id = byId.get(id).parent_id;
        }
        for (const seen of path) verified.add(seen);
      }
      let id = current == null ? latest : messageId(current);
      if (!byId.has(id)) {
        notes.add('当前消息不存在，已按最大 ID 选择分支');
        id = latest;
      }
      const branch = [];
      while (id !== null) {
        const m = byId.get(id);
        branch.push(m);
        id = m.parent_id;
      }
      branch.reverse();
      check(branch.some((m, i) => m.role === 'USER' &&
        !(branch[i + 1]?.role === 'ASSISTANT' && branch[i + 1].status === 'CONTENT_FILTER')),
      '当前分支没有可导入的用户轮次');
      if (branch.length !== messages.length) notes.add('有多个分支，Harness 仅读取当前路径');
      return branch;
    }

    function convert(meta, data) {
      const s = data?.chat_session;
      check(validId(meta.id) && s?.id === meta.id, '会话 ID 不匹配，请刷新目录');
      check(data.cache_control == null || data.cache_control === 'REPLACE',
        '仅收到增量历史或未知缓存类型，请稍后重试');
      check(data.has_more !== true && Array.isArray(data.chat_messages), '消息列表不完整或接口已变更');
      check(data.chat_messages.length > 0, '空会话');
      const notes = new Set();
      const fallback = iso(s.inserted_at) ?? iso(meta.inserted_at) ?? iso(meta.updated_at);
      let first, last;
      const messages = data.chat_messages.map(m => {
        check(m && (m.role === 'USER' || m.role === 'ASSISTANT'), '消息角色不受支持');
        check(isText(m.status) && m.status, '缺少消息状态');
        check(m.parent_id !== undefined, '缺少父消息字段');
        if (m.status !== 'FINISHED') notes.add('有未完成或被过滤的消息，Harness 可能跳过其内容');
        let time = iso(m.inserted_at);
        if (!time) {
          check(fallback, '缺少可用的消息时间');
          notes.add('部分消息使用会话时间');
          time = fallback;
        }
        if (!first || time < first) first = time;
        if (!last || time > last) last = time;
        return {
          id: messageId(m.message_id ?? m.id),
          parent_id: m.parent_id === null ? null : messageId(m.parent_id),
          role: m.role, status: m.status, inserted_at: time, fragments: fragmentsOf(m, m.role, notes)
        };
      });
      const branch = selectBranch(messages, s.current_message_id, notes);
      const inserted_at = iso(s.inserted_at) ?? iso(meta.inserted_at) ?? first;
      const updated_at = iso(s.updated_at) ?? iso(meta.updated_at) ?? last;
      const index = { id: meta.id, inserted_at, updated_at };
      const file = {
        id: meta.id, title: asText(s.title) ?? asText(meta.title), inserted_at,
        current_message_id: branch[branch.length - 1].id, messages
      };
      return { index, file, branch, notes };
    }

    return { convert, iso, manifest: { export_format_version: 3 } };
  })();

  // Self-contained ZIP32 writer. UTF-8 names, method 0 (stored), no third-party code.
  const utf8 = new TextEncoder();
  const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
    return i;
  });

  function jsonEntry(path, value) {
    const data = utf8.encode(JSON.stringify(value));
    check(data.length <= 256 * MiB, '单个 JSON 超过 Harness 的 256 MiB 限制');
    let crc = -1;
    for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
    return { name: utf8.encode(path), blob: new Blob([data]), crc: (crc ^ -1) >>> 0 };
  } // jsonEntry

  function makeZip(entries) {
    const files = [], directory = [];
    let offset = 0, dirSize = 0;
    const header = n => new DataView(new ArrayBuffer(n));
    for (const { name, blob, crc } of entries) {
      const h = header(30);
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(4, 20, true);
      h.setUint16(6, 0x0800, true);
      h.setUint16(12, 33, true); // 1980-01-01, minimum DOS date
      h.setUint32(14, crc, true);
      h.setUint32(18, blob.size, true);
      h.setUint32(22, blob.size, true);
      h.setUint16(26, name.length, true);
      const c = header(46);
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      new Uint8Array(c.buffer, 6).set(new Uint8Array(h.buffer, 4));
      c.setUint32(42, offset, true);
      files.push(h, name, blob);
      directory.push(c, name);
      offset += 30 + name.length + blob.size;
      dirSize += 46 + name.length;
    }
    check(offset + dirSize + 22 < 2 ** 32 && entries.length < 65535, 'ZIP 过大，请分批选择', true);
    const end = header(22);
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...files, ...directory, end], { type: 'application/zip' });
  }

  function pack(items) {
    const archives = [];
    let part = [], bytes = 0;
    const seen = new Set();
    function flush() {
      if (!part.length) return;
      const entries = [
        jsonEntry('manifest.json', HarnessV3.manifest),
        jsonEntry('chat_session_index.json', part.map(item => item.index)),
        ...part.map(item => item.entry)
      ];
      archives.push({ blob: makeZip(entries), count: part.length });
      part = [];
      bytes = 0;
    }
    for (const item of items) {
      check(!seen.has(item.index.id), '会话重复，已停止打包', true);
      seen.add(item.index.id);
      if (part.length >= 1000 || bytes + item.entry.blob.size > 512 * MiB) flush();
      part.push(item);
      bytes += item.entry.blob.size;
    }
    flush();
    return archives;
  }

  // Read-only web API. All calls pass through one shared limiter, including retries.
  const LIST = '/api/v0/chat_session/fetch_page';
  const HISTORY = '/api/v0/chat/history_messages';
  function delay(ms, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        resolve();
      }, ms);
      function cancel() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  function readAuth() {
    // Only called from a user-initiated operation, never from the initial render.
    let raw;
    try { raw = localStorage.getItem('userToken'); }
    catch { throw new Problem('无法读取登录状态，请允许此站点使用本地存储并重新登录', true); }
    if (!raw) return '';
    let parsed;
    try { parsed = JSON.parse(raw); } catch { parsed = raw; }
    const token = isText(parsed) ? parsed : parsed?.value;
    check(isText(token) && /^[\x21-\x7e]+$/.test(token), '无法识别登录状态，请重新登录后刷新目录', true);
    return token;
  }

  const LOGIN = '登录已失效或账号已切换，请在官网重新登录后刷新目录';
  const STRUCTURE = 'DeepSeek 返回结构异常，接口可能已变更。请刷新网页或更新脚本';
  function unwrap(json, history) {
    check(json && Number.isInteger(json.code), STRUCTURE, true);
    const biz = json.data?.biz_code;
    if (json.code === 40003 || biz === 40003 || [json.msg, json.data?.biz_msg].some(msg =>
      isText(msg) && /INVALID_TOKEN|TOKEN_EXPIRED|UNAUTHORIZED|NOT_LOGGED_IN/i.test(msg))) {
      throw new Problem(LOGIN, true);
    }
    check(json.code === 0, '官网请求失败（code ' + json.code + '），请检查登录状态或稍后重试', true);
    check(Number.isInteger(biz), STRUCTURE, true);
    check(biz === 0, '官网业务错误（biz_code ' + biz + '），请刷新目录或检查会话是否可访问', !history);
    const data = json.data.biz_data;
    check(data && typeof data === 'object', STRUCTURE, true);
    return data;
  } // unwrap

  let nextRequest = 0;
  let accountMark;
  async function checkAccount() {
    const token = readAuth();
    const digest = await crypto.subtle.digest('SHA-256', utf8.encode(token));
    const mark = new Uint8Array(digest).join('.');
    check(!accountMark || accountMark === mark, LOGIN, true);
    accountMark = mark;
    return token;
  }

  async function get(path, query, job) {
    const url = new URL(path, ORIGIN);
    url.search = new URLSearchParams(query).toString();
    const { signal } = job;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      while (nextRequest > Date.now()) await delay(nextRequest - Date.now(), signal);
      nextRequest = Date.now() + 500;
      const token = await checkAccount();
      signal.throwIfAborted();
      const headers = {
        Accept: 'application/json', 'x-client-platform': 'web',
        'x-client-locale': (navigator.language || 'zh-CN').replace(/-/g, '_'),
        'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60)
      };
      if (token) headers.Authorization = 'Bearer ' + token;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(cancel, 30000);
      let problem, wait = 0;
      try {
        const response = await fetch(url, {
          method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
          cache: 'no-store', headers, signal: controller.signal
        });
        const status = response.status;
        if (response.ok) {
          const json = await response.json();
          signal.throwIfAborted();
          return unwrap(json, path === HISTORY);
        }
        if (status === 401) throw new Problem(LOGIN, true);
        if (status === 403 || status === 405) {
          throw new Problem('官网拒绝访问，请在网页完成登录或安全验证后重试', true);
        }
        if (status !== 429 && status !== 408 && status < 500) {
          throw new Problem('官网返回 HTTP ' + status + '，请刷新目录或检查接口是否已变更',
            path === LIST || status !== 404);
        }
        problem = status === 429 ? '官网请求过于频繁（429）' : '官网服务暂不可用（HTTP ' + status + '）';
        const retry = response.headers.get('Retry-After');
        if (retry) wait = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
        if (status === 429) wait = Math.max(wait || 0, 4000 * (2 ** attempt));
      } catch (err) {
        signal.throwIfAborted();
        if (err instanceof Problem) throw err;
        if (err instanceof SyntaxError) throw new Problem('官网未返回 JSON，请检查登录或安全验证', true);
        problem = controller.signal.aborted ? '请求超时' : '网络请求失败，请检查连接或登录状态';
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
      const backoff = Math.max(wait || 0, 1000 * (2 ** attempt)) + Math.random() * 500;
      nextRequest = Math.max(nextRequest, Date.now() + backoff);
      check(attempt < 3 && backoff < 90000, problem + '，已暂停，请稍后重试', true);
      job.progress(problem + '，约 ' + Math.ceil(backoff / 1000) + ' 秒后重试（' + (attempt + 1) + '/3）');
    }
  }

  function older(a, b) {
    if (!b) return true;
    if (a.pinned !== b.pinned) return !a.pinned;
    return Number(a.updated_at) < Number(b.updated_at);
  }

  async function listSessions(job, sessions) {
    let cursor;
    for (let page = 1; page <= 5000; page++) {
      const query = { count: 100, 'lte_cursor.pinned': cursor?.pinned ?? false };
      if (cursor) query['lte_cursor.updated_at'] = cursor.updated_at;
      const { chat_sessions: rows, has_more: more } = await get(LIST, query, job);
      check(Array.isArray(rows) && typeof more === 'boolean', STRUCTURE, true);
      const previous = sessions.size;
      let boundary;
      for (const row of rows) {
        check(validId(row?.id) && typeof row.pinned === 'boolean' &&
          (Number.isFinite(row.updated_at) || (isText(row.updated_at) && /^\d+(\.\d+)?$/.test(row.updated_at))) &&
          HarnessV3.iso(row.updated_at), STRUCTURE, true);
        // Both endpoints of lte_cursor are inclusive. Take the original seconds, including fractions.
        if (older(row, boundary)) boundary = row;
        if (!sessions.has(row.id)) sessions.set(row.id, {
          id: row.id, title: asText(row.title), pinned: row.pinned,
          inserted_at: row.inserted_at, updated_at: row.updated_at
        });
      }
      job.progress('正在加载目录 · 第 ' + page + ' 页，已读取 ' + sessions.size + ' 条');
      if (!more) return;
      check(boundary && sessions.size > previous && older(boundary, cursor),
        '分页游标停滞或没有新增记录，请稍后刷新目录', true);
      cursor = boundary;
    }
    throw new Problem('分页超过安全上限，请缩小账户历史范围后再试', true);
  }

  async function readSession(meta, job) {
    const data = await get(HISTORY, { chat_session_id: meta.id }, job);
    check(data.chat_session && Array.isArray(data.chat_messages), STRUCTURE, true);
    return HarnessV3.convert(meta, data);
  } // readSession

  function describe(err) {
    return err instanceof Problem ? err.message : '操作失败，请检查浏览器兼容性与可用内存，或减少选择数量';
  }

  async function forSessions(items, job, action, consume) {
    let next = 0, done = 0;
    const failures = new Map();
    const worker = async () => {
      while (next < items.length) {
        job.signal.throwIfAborted();
        const meta = items[next++];
        try {
          const result = await readSession(meta, job);
          job.signal.throwIfAborted();
          consume(meta, result);
        } catch (error) {
          job.signal.throwIfAborted();
          if (!(error instanceof Problem) || error.fatal) throw error;
          failures.set(meta.id, describe(error));
        }
        job.progress(action + ' · ' + (++done) + ' / ' + items.length + '，失败 ' + failures.size);
      }
    };
    job.progress(action + ' · 0 / ' + items.length);
    await Promise.all([worker(), worker()]);
    return failures;
  }

  // Pure selection/search rules shared by the UI and offline tests.
  const Selection = (() => {
    const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase();
    const idOf = item => isText(item) ? item : item.id;
    function matches(meta, rawTerm) {
      const key = normalize(isText(rawTerm) ? rawTerm.trim() : '');
      return !key || normalize(meta.title).includes(key) || normalize(meta.id).includes(key);
    }
    function filter(sessions, { query = '', hits = new Set(), bodyQuery = '', onlySelected = false, selected = new Set() }) {
      return sessions.filter(meta => {
        if (onlySelected && !selected.has(meta.id)) return false;
        const titleHit = matches(meta, query);
        return bodyQuery ? titleHit || hits.has(meta.id) : titleHit;
      });
    }
    function choose(selected, items, mode) {
      if (mode === 'clear') { selected.clear(); return selected; }
      for (const item of items) {
        const id = idOf(item);
        if (mode === 'invert' && selected.has(id)) selected.delete(id);
        else selected.add(id);
      }
      return selected;
    }
    function range(metas, anchorId, targetId) {
      const a = metas.findIndex(m => m.id === anchorId), b = metas.findIndex(m => m.id === targetId);
      if (a < 0 || b < 0) return [];
      return metas.slice(Math.min(a, b), Math.max(a, b) + 1);
    }
    function apply(selected, ids, wanted) {
      for (const id of ids) {
        if (wanted) selected.add(id);
        else selected.delete(id);
      }
      return selected;
    }
    function bodyMatches(conversion, rawTerm) {
      const key = normalize(isText(rawTerm) ? rawTerm.trim() : '');
      if (!key) return false;
      for (const message of conversion.branch) {
        for (const fragment of message.fragments) {
          if (isText(fragment.content) && normalize(fragment.content).includes(key)) return true;
        }
      }
      return false;
    }
    return { normalize, matches, filter, choose, range, apply, bodyMatches };
  })();

  const style = `
    :host { all: initial; color-scheme: light dark; }
    * { box-sizing: border-box; }
    dialog,button,input { font: 14px/1.5 system-ui,"Microsoft YaHei",sans-serif; }
    dialog {
      --bg:#fff; --ink:#202739; --muted:#5c677e; --line:#dae0eb;
      --sub:#f6f8fc; --tint:#ebf1ff; --blue:#315cce; --warn:#a44714;
      color:var(--ink); background:var(--bg); margin:auto; padding:0; border:0;
      border-radius:18px; width:min(760px,96vw); max-width:96vw;
      height:min(820px,92dvh); max-height:96dvh; box-shadow:0 16px 70px #07183836;
    }
    @media (prefers-color-scheme:dark) {
      dialog {
        --bg:#191e28; --ink:#edf1fa; --muted:#a6b2ca; --line:#364054;
        --sub:#222a38; --tint:#233559; --blue:#96b4ff; --warn:#ffbc8a;
      }
    }
    dialog[open] { display:flex; flex-direction:column; gap:12px; padding:20px; overflow:auto; }
    dialog::backdrop { background:rgba(8,17,41,.46); }
    h2 { margin:0; font-size:19px; line-height:1.3; font-weight:650; }
    button,input[type=search],a {
      border:1px solid var(--line); background:var(--bg); color:var(--ink);
      padding:6px 11px; border-radius:9px; min-height:34px;
    }
    button,a,input[type=checkbox],summary { cursor:pointer; }
    button:disabled,input:disabled { opacity:.5; cursor:default; }
    button:hover:enabled,a:hover { border-color:var(--blue); color:var(--blue); }
    .primary,#launch { border:1px solid transparent; color:white; background:#335fce; font-weight:600; }
    .primary:hover:enabled,#launch:hover { color:white; background:#2249a9; }
    :focus-visible { outline:2px solid #598bfa; outline-offset:1px; }
    #launch {
      position:fixed; right:16px; top:24%; z-index:2147483646; border-radius:24px;
      padding:9px 15px; box-shadow:0 3px 15px #09266130;
    }
    .bar,.links { display:flex; align-items:center; flex-wrap:wrap; gap:7px; }
    .grow { flex:1 1 auto; min-width:0; }
    input[type=search] { flex:1 1 200px; background:var(--sub); padding:9px 12px; }
    input[type=checkbox] { width:17px; height:17px; margin:0; flex:none; accent-color:#3769e6; }
    label { display:flex; align-items:center; gap:7px; cursor:pointer; }
    .muted,.date,.status,.issues,.links,.counts { color:var(--muted); font-size:13px; }
    .list {
      flex:1 0 125px; overflow:auto; overscroll-behavior:contain;
      border:1px solid var(--line); border-radius:12px;
    }
    .row { padding:10px 12px; gap:10px; user-select:none; }
    .row + .row { border-top:1px solid var(--line); }
    .row:hover { background:var(--sub); }
    .row.selected { background:var(--tint); }
    .name { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
    .date { white-space:nowrap; font-variant-numeric:tabular-nums; }
    .empty { margin:30px auto; text-align:center; color:var(--muted); }
    .warn { color:var(--warn); }
    .issues,.links { max-height:15dvh; overflow:auto; overflow-wrap:anywhere; }
    a { color:var(--blue); text-decoration:none; min-height:0; }
    [hidden] { display:none!important; }
    @media (max-width:540px) {
      dialog[open] { padding:12px; gap:9px; }
      button { padding:5px 8px; }
      h2 { font-size:16px; }
      .row { padding:9px 8px; gap:7px; }
      .date,.muted,.counts { font-size:12px; }
      #launch { right:6px; padding:7px 10px; font-size:12px; }
    }
  `;

  function mount() {
    const host = document.createElement('div');
    host.id = 'dsh-local-export';
    const root = host.attachShadow({ mode: 'closed' });
    document.body.append(host);
    function el(tag, parent, className = '', text = '') {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    }
    function button(parent, name, onClick, className = '') {
      const node = el('button', parent, className, name);
      node.type = 'button';
      node.addEventListener('click', onClick);
      return node;
    }
    el('style', root, '', style);
    const launch = button(root, '导出会话', () => {
      if (dialog.open || active) return;
      dialog.showModal();
      launch.hidden = true;
      refresh();
    });
    launch.id = 'launch';
    launch.title = '筛选并导出到 DeepSeek Harness';
    const dialog = el('dialog', root);
    dialog.setAttribute('aria-label', '导出到 DeepSeek Harness');
    const header = el('div', dialog, 'bar');
    el('h2', header, 'grow', '导出到 DeepSeek Harness');
    const reload = button(header, '刷新目录', refresh);
    button(header, '关闭', close);
    const search = el('div', dialog, 'bar');
    const query = el('input', search);
    query.type = 'search';
    query.placeholder = '搜索标题或会话 ID';
    query.setAttribute('aria-label', query.placeholder);
    query.autocomplete = 'off';
    query.spellcheck = false;
    const fullText = button(search, '同时搜正文', searchMessages);
    el('div', dialog, 'muted', '输入即筛选标题和 ID。“同时搜正文”会逐条读取其余会话的当前分支，在本页匹配。');
    const controls = el('div', dialog, 'bar');
    const all = button(controls, '全选匹配', () => choose(filtered, 'all'));
    const invert = button(controls, '反选匹配', () => choose(filtered, 'invert'));
    const pageSelect = button(controls, '选中本页', () => choose(pageRows(), 'all'));
    const clear = button(controls, '清空全部', () => choose([], 'clear'));
    el('div', controls, 'grow');
    const onlyLabel = el('label', controls);
    const only = el('input', onlyLabel);
    only.type = 'checkbox';
    el('span', onlyLabel, '', '只看已选');
    const counts = el('div', dialog, 'counts');
    const list = el('div', dialog, 'list');
    const nav = el('div', dialog, 'bar');
    el('div', nav, 'grow muted', '按住 Shift 连选 · 筛选外保留勾选');
    const prev = button(nav, '上一页', () => { page--; anchorId = undefined; render(false); });
    const pageLabel = el('span', nav, 'muted');
    const next = button(nav, '下一页', () => { page++; anchorId = undefined; render(false); });
    const footer = el('div', dialog, 'bar');
    const status = el('div', footer, 'grow status');
    status.setAttribute('role', 'status');
    const stop = button(footer, '取消任务', () => active?.abort());
    const start = button(footer, '导出所选', exportSelected, 'primary');
    const issues = el('details', dialog, 'issues');
    const links = el('div', dialog, 'links');
    el('div', dialog, 'muted', 'ZIP v3 · 仅含附件信息，不含原文件。每包最多 1000 条。关闭会清空选择和下载链接。');

    const pageSize = 60;
    const sessions = new Map(), selected = new Set(), hits = new Set();
    let filtered = [], page = 0, anchorId, active, complete = false, bodyQuery = '';
    const objectUrls = [], downloadTimers = [];
    const term = () => Selection.normalize(query.value.trim());
    const pageRows = () => filtered.slice(page * pageSize, (page + 1) * pageSize);

    function message(text, warning = false) {
      status.textContent = text;
      status.classList.toggle('warn', warning);
    }

    function updateControls() {
      const busy = Boolean(active);
      const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
      stop.hidden = !busy;
      query.disabled = only.disabled = reload.disabled = busy;
      all.disabled = invert.disabled = pageSelect.disabled = busy || !filtered.length;
      clear.disabled = start.disabled = busy || !selected.size;
      fullText.disabled = busy || !term() || !sessions.size;
      fullText.textContent = bodyQuery ? '仅搜标题和 ID' : '同时搜正文';
      prev.disabled = busy || page <= 0;
      next.disabled = busy || page >= pages - 1;
      pageLabel.textContent = (page + 1) + ' / ' + pages;
      start.textContent = '导出所选（' + selected.size + '）';
      counts.textContent = (complete ? '全部 ' : '目录未完整 · 已加载 ') + sessions.size +
        '　匹配 ' + filtered.length + '　已选 ' + selected.size +
        (bodyQuery ? '　含正文命中 ' + hits.size : '');
      counts.classList.toggle('warn', !complete);
    } // updateControls

    function displayTitle(meta) {
      const title = String(meta.title ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
      return title || '（无标题）';
    }

    function render(resetView = false) {
      if (resetView) { page = 0; anchorId = undefined; }
      const key = term();
      if (bodyQuery && bodyQuery !== key) { bodyQuery = ''; hits.clear(); }
      filtered = Selection.filter([...sessions.values()], {
        query: query.value, hits, bodyQuery, onlySelected: only.checked, selected
      });
      const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
      page = Math.min(Math.max(page, 0), pages - 1);
      const scroll = resetView ? 0 : list.scrollTop;
      list.replaceChildren();
      if (!filtered.length) {
        el('div', list, 'empty', sessions.size ? '没有匹配的会话' : '目录为空或尚未加载');
      } else {
        for (const meta of pageRows()) {
          const row = el('label', list, 'row' + (selected.has(meta.id) ? ' selected' : ''));
          const box = el('input', row);
          box.type = 'checkbox';
          box.checked = selected.has(meta.id);
          box.setAttribute('aria-label', '选择会话：' + displayTitle(meta));
          box.addEventListener('change', event => toggle(meta, box.checked, event.shiftKey));
          const name = el('span', row, 'name grow', (meta.pinned ? '置顶 · ' : '') + displayTitle(meta));
          name.title = meta.id;
          const when = HarnessV3.iso(meta.updated_at);
          const date = new Date(when ?? NaN);
          el('span', row, 'date', when && Number.isFinite(date.getTime()) ?
            date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '');
        }
      }
      list.scrollTop = scroll;
      updateControls();
    } // render

    function toggle(meta, wanted, extend) {
      let ids = [meta.id];
      if (extend && anchorId && anchorId !== meta.id) {
        const span = Selection.range(filtered, anchorId, meta.id);
        if (span.length) ids = span.map(row => row.id);
      }
      Selection.apply(selected, ids, wanted);
      if (!extend || !anchorId || anchorId === meta.id) anchorId = meta.id;
      render(false);
    }

    function choose(items, mode) {
      Selection.choose(selected, items.map(item => item.id), mode);
      if (mode === 'clear') anchorId = undefined;
      render(false);
    }

    function progressFor(ctrl) {
      return text => {
        if (active === ctrl && !ctrl.signal.aborted) message(text);
      };
    }

    async function refresh() {
      if (active) return;
      const ctrl = new AbortController();
      active = ctrl;
      sessions.clear(); selected.clear(); hits.clear();
      complete = false; bodyQuery = ''; filtered = []; page = 0; anchorId = undefined;
      clearDownloads(); issues.replaceChildren(); issues.hidden = true; issues.open = false;
      render(false);
      message('正在加载会话目录…');
      const job = { signal: ctrl.signal, progress: text => {
        progressFor(ctrl)(text);
        if (active === ctrl && !ctrl.signal.aborted) render(false);
      } };
      try {
        await listSessions(job, sessions);
        if (active !== ctrl) return;
        complete = true;
        message(sessions.size ? '目录加载完成：共 ' + sessions.size + ' 个会话，可搜索、选择并导出。' : '目录加载完成，但没有会话。');
      } catch (error) {
        if (active !== ctrl) return;
        if (ctrl.signal.aborted) {
          message(sessions.size ? '已取消加载：仅加载了 ' + sessions.size + ' 个会话，目录不完整。' : '已取消加载目录，可点击“刷新目录”重试。', true);
        } else {
          message(describe(error), true);
        }
      } finally {
        if (active === ctrl) {
          active = undefined;
          render(false);
        }
      }
    } // refresh

    async function searchMessages() {
      if (active) return;
      const raw = query.value.trim();
      if (!term()) { message('请先输入要搜索的标题、ID 或正文关键词。', true); return; }
      if (bodyQuery) {
        bodyQuery = ''; hits.clear();
        render(true);
        message('已切换为仅搜索标题和会话 ID。');
        return;
      }
      const snapshot = [...sessions.values()];
      const pending = snapshot.filter(meta => !Selection.matches(meta, raw));
      if (!pending.length) {
        bodyQuery = term(); hits.clear();
        render(true);
        message(snapshot.length ? '所有会话都已由标题或 ID 命中，无需读取正文。' : '目录为空，请先刷新目录。');
        return;
      }
      const ctrl = new AbortController();
      active = ctrl;
      const found = new Set();
      render(false);
      message('正在搜索 ' + pending.length + ' 个会话的当前分支正文…');
      const job = { signal: ctrl.signal, progress: progressFor(ctrl) };
      try {
        const failures = await forSessions(pending, job, '搜索正文', (meta, result) => {
          if (Selection.bodyMatches(result, raw)) found.add(meta.id);
        });
        if (active !== ctrl || ctrl.signal.aborted) return;
        bodyQuery = term();
        hits.clear();
        for (const id of found) hits.add(id);
        message('正文搜索完成：' + hits.size + ' 个额外命中' +
          (failures.size ? '；' + failures.size + ' 个会话未检查，可重试。' : '。'), failures.size > 0);
      } catch (error) {
        if (active !== ctrl) return;
        const cancelled = ctrl.signal.aborted;
        if (!cancelled) ctrl.abort();
        message(cancelled ? '已取消正文搜索，未应用部分结果。' : describe(error), true);
      } finally {
        if (active === ctrl) {
          active = undefined;
          render(true);
        }
      }
    } // searchMessages

    function clearDownloads() {
      while (downloadTimers.length) clearTimeout(downloadTimers.pop());
      for (const url of objectUrls.splice(0)) {
        try { URL.revokeObjectURL(url); } catch { /* already released */ }
      }
      links.replaceChildren();
    }

    function showReport(failures, notices) {
      issues.replaceChildren();
      issues.open = false;
      if (!failures.size && !notices.length) { issues.hidden = true; return; }
      issues.hidden = false;
      el('summary', issues, '', '查看导出提示（' + failures.size + ' 条失败，' + notices.length + ' 条提醒）');
      const body = el('div', issues);
      for (const meta of sessions.values()) {
        const reason = failures.get(meta.id);
        if (reason) el('div', body, '', '未导出「' + displayTitle(meta) + '」：' + reason);
      }
      for (const notice of notices) el('div', body, '', '「' + notice.title + '」：' + notice.note);
    }

    function stampNow() {
      const d = new Date(), p = n => String(n).padStart(2, '0');
      return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    }

    async function exportSelected() {
      if (active || !selected.size) return;
      const metas = [...sessions.values()].filter(meta => selected.has(meta.id));
      if (!metas.length) { message('所选会话已不在目录中，请重新选择。', true); return; }
      const ctrl = new AbortController();
      active = ctrl;
      clearDownloads(); issues.replaceChildren(); issues.hidden = true; issues.open = false;
      render(false);
      message('正在读取所选会话（' + metas.length + ' 条）…');
      const prepared = [], notices = [], order = new Map(metas.map((meta, index) => [meta.id, index]));
      const job = { signal: ctrl.signal, progress: progressFor(ctrl) };
      let failures;
      try {
        failures = await forSessions(metas, job, '读取所选会话', (meta, result) => {
          prepared.push({ index: result.index, entry: jsonEntry('chat_sessions/' + meta.id + '.json', result.file) });
          for (const note of result.notes) notices.push({ title: displayTitle(meta), note });
        });
        if (active !== ctrl || ctrl.signal.aborted) return;
      } catch (error) {
        if (active !== ctrl) return;
        const cancelled = ctrl.signal.aborted;
        if (!cancelled) ctrl.abort();
        active = undefined;
        render(false);
        message(cancelled ? '已取消导出，未生成文件。' : describe(error), true);
        return;
      }
      try {
        if (!prepared.length) {
          active = undefined;
          render(false);
          showReport(failures, notices);
          message('没有可导出的会话。请展开提示查看原因。', true);
          return;
        }
        prepared.sort((a, b) => order.get(a.index.id) - order.get(b.index.id));
        const archives = pack(prepared), stamp = stampNow();
        archives.forEach((archive, i) => {
          const url = URL.createObjectURL(archive.blob);
          objectUrls.push(url);
          const name = 'deepseek_data-selected-' + stamp + (archives.length > 1 ? '-part' + (i + 1) + 'of' + archives.length : '') + '.zip';
          const link = el('a', links, '', '下载' + (archives.length > 1 ? '第 ' + (i + 1) + ' / ' + archives.length + ' 包' : ' ZIP') +
            '（' + archive.count + ' 个会话，' + (archive.blob.size / MiB).toFixed(2) + ' MiB）');
          link.href = url;
          link.download = name;
          link.title = name;
          downloadTimers.push(setTimeout(() => {
            try { link.click(); } catch { /* the visible link remains available */ }
          }, i * 350));
        });
        active = undefined;
        render(false);
        showReport(failures, notices);
        message('已生成 ' + archives.length + ' 个 ZIP，共 ' + prepared.length + ' 个会话' +
          (failures.size ? '；' + failures.size + ' 条失败未包含' : '') +
          '。请在 Harness「设置 → 通用设置 → 数据管理 → 导入 DeepSeek 会话」上传。', failures.size > 0);
      } catch (error) {
        if (!ctrl.signal.aborted) ctrl.abort();
        active = undefined;
        render(false);
        message(describe(error), true);
      }
    } // exportSelected

    function close() {
      if (active) active.abort();
      active = undefined;
      clearDownloads();
      sessions.clear(); selected.clear(); hits.clear(); filtered = [];
      complete = false; bodyQuery = ''; page = 0; anchorId = undefined;
      query.value = ''; only.checked = false;
      list.replaceChildren(); issues.replaceChildren(); issues.hidden = true; issues.open = false;
      status.textContent = ''; status.classList.remove('warn');
      updateControls();
      if (dialog.open) dialog.close();
      launch.hidden = false;
    }

    query.addEventListener('input', () => { bodyQuery = ''; hits.clear(); render(true); });
    only.addEventListener('change', () => render(true));
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    render(false);
  } // mount

  mount();
})();
