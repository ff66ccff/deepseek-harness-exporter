# 独立核验记录

核验日期为 2026-12-26。研究仅用匿名请求读取官网公开网页、静态脚本及官方开源代码。未接入用户浏览器或账户。测试数据全部虚构。

## 核验依据

- 官方 [导入指南](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/user/guide/deepseek-chat-import.md) 指向设置 → 通用设置 → 数据管理 → 导入 DeepSeek 会话 → 上传 ZIP 文件。这里验证的是官网会话导入插件。
- 核对 [DeepSeek Harness 源码快照 22f5e5ba5f](https://github.com/deepseek-ai/deepseek-harness/tree/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/account/deepseek-chat-import) 的 `src/format.ts`、`src/importer.ts`、`src/conversation.ts` 和 `README.zh.md`。
- [官网](https://chat.deepseek.com/) 匿名首页引用的 [main.e6c5aea396.js](https://fe-static.deepseek.com/chat/static/main.e6c5aea396.js) 中，`fetchSessionsApi`、模块 52847 和 `history_messages` 展示了列表、游标和消息的处理方式。属于网页内部接口，未用真实身份调用，不能证明服务端权限、限速和响应始终一致。

## 影响兼容性的条件

1. ZIP 根目录的 `manifest.json` 包含数字 `export_format_version: 3`。根目录 `chat_session_index.json` 为非空数组。索引行要求非空字符串 `id` 和可解析为非负毫秒的时间字符串 `inserted_at`、`updated_at`。任一索引行不合规可导致整包失败。默认仅取最近更新的 1000 条，上传上限 5 GiB，单项解压后上限 256 MiB。重复导入会新增副本。
2. `chat_sessions/{id}.json` 含同名 `id`、字符串或 null 的 `title`、字符串 `inserted_at`、数组 `messages`。消息含非负整数 `id`、同类型或 null 的 `parent_id`、`USER` 或 `ASSISTANT` 的 `role`、字符串 `status` 和 `inserted_at`、数组 `fragments`。要把网页 `message_id` 映射为 `id`，秒时间转换为 ISO 时间，保留父子关系与 `current_message_id`。
3. 导入器从 `current_message_id` 追溯到根，缺省或找不到时回退到最大 ID。重复消息 ID、空树、当前路径断链或成环、没有可导入用户轮次会跳过该会话。`CONTENT_FILTER` 使整对问答被略去。非 `FINISHED`、模板、空回答不会作为正常回复进入上下文。
4. 按类型验证已知片段。提问、思考和回答用 `REQUEST`、`THINK`、`RESPONSE` 的字符串 `content`。`TOOL_SEARCH` 要求字符串数组 `queries` 和含字符串 `url` 的结果数组，结果中的 `published_at` 只能缺省、为 null 或字符串。`FILE.files[]` 需要字符串 `id`、`file_name`、布尔 `is_image` 和字符串或 null 的 `export_path`。未知片段可被忽略，已知片段缺少必需字段会使会话导入失败。

## 官网读取路径

- `GET /api/v0/chat_session/fetch_page` 翻旧页采用 `lte_cursor.pinned`、`lte_cursor.updated_at`、`count`。初始游标在前端为 false 和 null，后续用原始秒值。相同置顶状态取较早时间，未置顶排在置顶之后。响应在 `data.biz_data.chat_sessions` 和 `has_more`。按会话 ID 去重，游标停滞时需要防止无限请求或静默漏选。
- `GET /api/v0/chat/history_messages` 用 `chat_session_id`。官网无缓存时 `cache_version` 和 `cache_reset_at` 为空，前端从 `data.biz_data.chat_session` 及 `chat_messages` 组装树。官网还支持 `cache_control: MERGE`，增量数据不能无条件视为完整快照。

## 初审与最小复现

- P2，`TOOL_OPEN` 的来源字段。官网脚本在取引用时读取 `e.result?.url` 并返回 `r.result`。初版 `normalizeFragment` 只读 `f.url`、`f.title`。输入 `{"type":"TOOL_OPEN","status":"FINISHED","result":{"url":"https://example.invalid/manual","title":"手册"}}` 会得到 `url:null`。DSH 的 `replySteps` 忽略无 URL 的打开链接操作，导致工具记录丢失。建议同时支持嵌套和扁平字段。不要透传其余对象。
- 已确认本机官方插件 `0.3.0-rc.3` 可在离线测试进程中运行。用合成的单轮对话基准包验证，写入内存 1 条、跳过 0 条；无效字节返回 `unreadable-archive`。这两项仅验证测试环境，脚本产物结果另列。
- 初版实测 `node --test tests/format.test.mjs tests/archive.test.mjs` 中，嵌套 URL 的字段断言和导入后事件断言均能复现。两条会话均通过官方日志校验，但当前分支工具事件只有 `web_search`，缺少 `web_fetch`。脚本修复后应同时通过这两项。

## 主线程接管后的最终验证

原始四个 `ccs-pirten/gpt-6.3-astra` 子线程均完成了实质产物，但后续都撞到 provider 的 100 次累计调用上限；新开的同 provider 接替线程也被同一配额立即拒绝。主线程因此接管实现收尾和测试补全，没有改动已经验证过的官方格式调研结论。

- `node --check deepseek-harness-exporter.user.js`：通过。
- 修复 `TOOL_OPEN` 后，`tests/format.test.mjs` 与 `tests/archive.test.mjs` 的原始 15 项全部通过；官方插件 `0.3.0-rc.3` 实际转换两条合成会话，`skipped=[]`、`omittedByLimit=0`，恢复出的工具调用顺序为 `web_search`、`web_fetch`。
- 新增 `tests/selection.test.mjs` 验证标题/ID 的 Unicode 规范化搜索、全选、反选、清空、筛选外保留、125 项范围选择、只看已选与正文仅查当前分支。
- 新增 `tests/ui.test.mjs`（jsdom `31.3.0`，仅测试期依赖）直接执行成品脚本并模拟 DOM：三页目录去重与游标、标题搜索、全选、反选、清空、只看已选、Shift 连选、5 个会话的正文搜索、导出下载、真实 BLOB 内容的独立 ZIP 校验、同源只读请求与合成 token 不泄漏、取消在途历史请求、单条历史业务失败后继续打包其余 4 条。
- 最终 `npm test`：**22 tests / 22 pass / 0 fail / 0 skipped**。这些是无真实网络凭据的离线与模拟测试；没有把它表述成登录态官网端到端验收。
