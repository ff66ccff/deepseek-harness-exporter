// All identifiers, contents and metadata are synthetic. No network or storage.
export const origin = 'https://chat.deepseek.com';
export const listRoute = '/api/v0/chat_session/fetch_page';
export const historyRoute = '/api/v0/chat/history_messages';
export const marker = 'DO_NOT_EXPORT_SYNTHETIC_METADATA';
export const prompt = '  字符测试 👩🏽‍💻\r\n"双引号" \\ \t & </script>\u0000e\u0301  ';
export const answer = '示例回复 🐋\n```js\nconst s = "<&>";\n```';
export const reasoning = '示例分析 αβγ';
export const manual = { url: 'https://example.invalid/manual', title: '手册' };
export const base = 1767225600;
const row = (n, title, offset, pinned = false) => ({
  id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  title, updated_at: base + offset, pinned, model_type: 'default',
});
export const rows = [
  row(1, 'Alpha 中文 <img src=x> & "🐋"', 8.125, true),
  row(2, 'Beta [x].*', 80.625),
  row(3, 'alpha 中文', 71.875),
  row(4, null, 62.5),
  row(5, '中文', 60.125),
];

export const envelope = (biz_data, biz_code = 0) => ({
  code: 0, msg: '', data: { biz_code, biz_msg: '', biz_data },
});
export const page = (chat_sessions, has_more) => ({ chat_sessions, has_more });
export const pages = [
  page([rows[0]], true),
  page([rows[0], rows[1], rows[2]], true),
  page([rows[2], rows[3], rows[4]], false),
];

export function message(message_id, parent_id, role, fragments, status = 'FINISHED') {
  return { message_id, parent_id, role, status, inserted_at: base + message_id / 8, fragments };
}

export function history(session = rows[0]) {
  return {
    cache_control: 'REPLACE',
    chat_session: { ...session, current_message_id: 7, inserted_at: base },
    chat_messages: [
      message(1, null, 'USER', [
        { type: 'FILE', files: [{ id: 'file-a', file_name: '输入 & #.txt', file_size: 38,
          is_image: false, signed_path: marker }] },
        { type: 'REQUEST', content: prompt },
      ]),
      message(7, 1, 'ASSISTANT', [
        { type: 'THINK', content: reasoning, elapsed_secs: 1.25 },
        { type: 'TOOL_SEARCH', status: 'FINISHED', queries: ['示例'], stage_id: 1,
          results: [{ ...manual, published_at: base, snippet: '示例', internal: marker }] },
        { type: 'TOOL_OPEN', status: 'FINISHED', stage_id: 2, result: { ...manual, metadata: marker } },
        { type: 'RESPONSE', content: answer },
      ]),
      message(9, 1, 'ASSISTANT', [{ type: 'RESPONSE', content: 'inactive branch' }]),
    ],
    diagnostics: marker,
  };
}
