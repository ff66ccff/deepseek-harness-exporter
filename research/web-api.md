# DeepSeek 网页会话只读导出取证

2026-12-26，针对 [chat.deepseek.com](https://chat.deepseek.com/) 的 Tampermonkey 导出器。以下将匿名实测、官方前端静态证据、外部脱敏样本和实现建议分开。全程未登录、未读取浏览器资料或真实会话，未调用写接口。

## 可以直接实现的读取路径

仅同源 GET，无 body。先枚举标题，再按选中 ID 取历史。字面点号是 query 参数名的一部分。

| 用途 | 请求 | 成功时的 `data.biz_data` |
|---|---|---|
| 首屏 | `/api/v0/chat_session/fetch_page?count=100&lte_cursor.pinned=false` | `{chat_sessions: [...], has_more: boolean}` |
| 向旧翻页 | 同一路径，`count=100&lte_cursor.pinned=<true或false>&lte_cursor.updated_at=<原始秒值>` | 同上，页首可与上页末项重复 |
| 单会话 | `/api/v0/chat/history_messages?chat_session_id=<id>` | `{chat_session, chat_messages, cache_control, cache_reset_at}` |

**匿名实测。** 首轮首页、目录（count=1）、历史（合成 UUID）同返 HTTP 429、`text/html`、`Rate Limit Reached`。稍后首页正常返回，于 12:45:05 UTC 对上表首屏和历史（合成 UUID）分别测得 HTTP 200、`application/json`、`code:40003`、`msg:"INVALID_TOKEN"`。两次未见 Access-Control-Allow-Origin 或 Allow-Credentials，未发跨域预检，不能外推所有响应。HTTP 200 不代表成功。登录后的数据、条数上限、鉴权最小集合与真实翻页未本机实测。

**主证据。** 首页 HTML 实际引用 [main.e6c5aea396.js](https://fe-static.deepseek.com/chat/static/main.e6c5aea396.js)（Last-Modified 2026-12-24 03:46:24 UTC，SHA-256 `9790223c87e5e7809bec2d2a8a6f6d026d5927c67f7ccee381e7a87b4d6eda8f`）。下文数字为该压缩文件起点算起的 JS 字符索引，便于复核。另参见 [2026-11-07 独立网页实测](https://github.com/nikolaylosev/ai-chat-exporter/blob/main/docs/platforms-deepseek.md) 和 [已替换正文与标识符的样本](https://github.com/nikolaylosev/ai-chat-exporter/tree/main/tests/fixtures/deepseek)，仅用于补充静态代码不能证明的行为。

## 目录与批量选择

- 主包 229865、270807–272570、1390230–1391030。列表字段为 `id, title, title_type, updated_at, pinned, model_type`。网页将 updated_at 乘 1000 用于显示。原值是 Unix 秒，可能含小数。置顶会改变更新时间，不能等同于最后发言时间。标题可空，id 作唯一键。
- 初始 cursor 为两个 null，spread 后 pinned 为 false，时间无值。count 在官网可为空或由页面配置指定。表中的 100 是依据外部实测选定的导出值，外部记录为 2–100，1 会报 illegal count。只传有效值，勿拼字符串 null。向旧加载用 lte，gte 是另一方向。当前包仅在全文搜索用 before_seq_id 翻页。[旧 CDN 包](https://cdn.deepseek.com/static/chat/main.92e0f7513e.js)（2025-01-13，520508）确实曾用 before_seq_id 做目录分页，不能套用到当前目录。
- 官网遍历整页推进 cursor。若有非置顶项，取非置顶中 updated_at 最小者，否则取最旧置顶项。正常排序就是原始末项。切勿先按 UI 排序、过滤、去重再找边界。下一页用原始时间精度及对应 pinned，不能只按时间取全局最小，也不能自行减秒。外部实测显示边界包含等号，按 id 去重。
- 每页先处理数据，再在 `has_more === false` 停止。若缺字段、has_more 为真却空页、游标不前进或循环、整页无新增、达到保护上限，停止并显示“目录不完整，可重试”。不能仅因页短而结束。跨页时有新对话、置顶变化或大量并列时间，不能保证一次扫描具有快照一致性。
- 用 `Map<id, meta>` 与 `Set<id>`，本地规范化标题和 ID 搜索。全选、反选、Shift 范围批选以当前筛选和排序后的 ID 为准，保留筛选外已选项。明确显示已加载、匹配与选中数量。目录未完成时将操作标为“已加载”，避免把局部结果称为全部。

## 鉴权、异常与同源限制

**主包证据。** 85283 创建 `userToken` 存储项，1482423–1482892 展示 localStorage 读写，为 JSON 包装 `{value, __version}`，也兼容旧 JSON 字符串。1434830 设置 `Authorization: Bearer <站点当前凭据>`。110530、1462640、1463710 给出网页请求头。官网额外为历史显式设置 locale（268680）。

| 头 | 当前网页提供的值 | 导出建议 |
|---|---|---|
| Authorization | Bearer 方案 | 作为必要项处理。匿名 40003，外部实测同源仅此鉴权头即可。不是开放平台 API Key |
| x-client-platform、x-client-bundle-id | `web`、通常 `com.deepseek.chat`，按品牌可能不同 | 兼容头，未证明服务端强制 |
| x-client-version | 此包 `2.10.2` | 随网站变化，勿用旧脚本中的版本冒充当前版本 |
| x-client-locale、x-client-timezone-offset | 如 `zh_CN`、`en_US`，时区为本地减 UTC 的秒数（`-60 * new Date().getTimezoneOffset()`） | 语言影响历史缓存匹配，建议与页面一致 |

- 仅匹配 `https://chat.deepseek.com/*`，`@grant none`、`@noframes`。用户主动打开导出器后，仅在本页内存读取该键。JSON 解析后只接受非空字符串 value 或旧版字符串。解析失败、不可读、空值时提示用户在原站确认登录后重试。不要把整个对象当令牌。批次中途登录状态变化就取消并清空旧选择。禁止日志、持久化、URL、剪贴板、文件、跨窗口消息或第三方服务携带凭据。
- 只对白名单固定相对路径，用 URLSearchParams 编码查询、页面 `fetch`，设置 `mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store"`。浏览器自管 Cookie，无需读取、复制或设置 Cookie、Origin、Referer、UA。两项只读请求未见需 PoW 的逻辑。无须跨域代理。未证实仅 Cookie 即可鉴权。
- GET 的正常 JSON 形状为 `{code:0,msg,data:{biz_code:0,biz_msg,biz_data}}`。先检查 HTTP 状态和响应类型，再依次核对外层 code、内层 biz_code 及数据结构。错误可能缺 data。不要将错误响应映射成空数组。错误摘要只给阶段、HTTP/业务码和失败数，勿记录原响应或请求头。
- 主包 1461770、1463806、1376124。40002/40003 对应缺失或无效登录，401 同样暂停。40029 为 IP_ACCESS_RESTRICTED。40303/40304、202 或 405 配合 `x-amzn-waf-action` 的 challenge/captcha、403 或 429 配合 `cf-mitigated: challenge`、HTML 拦截页均应暂停并让用户回官网处理。历史专属 biz_code 1 为 INVALID_SESSION_ID，5 为 EMPTY_CHAT_SESSION，单独记录并继续其他项。
- 建议串行获取，允许取消。网络抖动、5xx 可有限次指数退避，普通 429 遵循 Retry-After 并暂停批次。无公开的固定速率保证，勿绕过验证。历史失败可单独重试，目录失败保留未完成状态。

## 历史完整性与分支

- 主包 266950–269980、1404039。请求仅传 `chat_session_id`。网页有同语言有效缓存时才同时给 `cache_version` 和 `cache_reset_at`。无缓存时传入的 null 会被 [default-vendors.9cd979ea86.js](https://fe-static.deepseek.com/chat/static/default-vendors.9cd979ea86.js) 32596 处的请求序列化器省略，数组则按同名参数重复。没有看到按消息页码、数量或 ID 续取的代码。
- `cache_control:"REPLACE"` 为全量替换。`"MERGE"` 为增量，可能返回空数组。官网把新消息排在相同会话、版本和语言的旧缓存之前，按 message_id 去重，新值优先。独立导出不要复用携带缓存参数的请求或把监听到的增量直接导出。无基线却收到 MERGE 时，确认已省略缓存参数并禁用 HTTP 缓存，至多重取一次。仍是增量或未知协议就报“不完整”。
- 检查 `chat_session.id` 与请求 ID 一致。详情比目录多 `current_message_id, inserted_at, version, seq_id, agent, is_empty` 等。官网将缺失会话或 version 为 0 视为空。非空会话却缺失 chat_messages、数组为空或存在断链，应列出失败。不要以 seq_id 给目录翻页。
- 消息是一棵或多棵树。按会话独立建立 `message_id → message`，`parent_id === null` 是根。网页按数字 ID 排序建子节点表，取 `chat_session.current_message_id`，**仅为空时**退回最大 message_id（主包 269891，vendor 220649）。沿 parent_id 追至根再反转。检查重复 ID、循环、找不到当前节点或父节点。编辑首问可产生多根，重试可产生多个同级回答。若目标只支持线性会话，默认导入当前路径，显式说明其余分支数量。需要保全时另按叶子导出分支，不能将所有消息按时间串接。
- 主包 231945、1374750。角色为 USER / ASSISTANT。保留 `inserted_at, status, quasi_status, thinking_enabled, search_enabled, search_triggered, conversation_mode, extra_search_providers, has_pending_fragment, incomplete_message` 等可选元数据。开关不代表实际生成过对应片段。FINISHED 以外还可能有 WIP、INCOMPLETE、TIMEOUT、CONTENT_FILTER、CONTEXT_LENGTH_EXCEEDED。中断可能有部分文字或空 fragments，标明状态，勿伪造回答。WIP 可提示稍后重取。

### 片段取值

原始 JSON 为 snake_case。主包 230389–231380、232000–233180 对 `fragments[]` 递归转 camelCase，1354980–1357580 列类型。以下使用原始键名。按数组顺序保留同类型多段，保留原始 Markdown、换行与代码块。未知类型只记录类型和缺失提示，避免把整个对象原样导出。

| type | 字段与处理 |
|---|---|
| REQUEST | 用户正文取 content。允许仅 FILE 的消息 |
| RESPONSE、TEMPLATE_RESPONSE | content 为回答或模板提示。后者单独标识。RESPONSE 可有 stage_id 和 references |
| THINK | content 是网页返回的思考文本，可带 elapsed_secs、stage_id、references。建议独立存放并提供是否包含思考的开关 |
| SEARCH | 保留 status、queries、results。结果可有 cite_index、url、title、snippet、site_name、published_at、provider、query_indexes。正文中的 `[citation:N]` 对应同条消息的 cite_index，不能直接拿数组下标。找不到目标时保留标记 |
| TOOL_SEARCH、TOOL_OPEN、TOOL_FIND | 可按 id、type、status 区分。搜索看 queries 与 results，打开看 result 或 reference，查找看 pattern。reference / references 可按 id、type 关联其他片段。深度搜索还可能有 `[reference:N]`，不要套普通 cite_index。仅保留为已发生的工具记录，不生成可执行调用 |
| READ_LINK、TIP | READ_LINK 记录读链接动作，具体载荷未实测。TIP 可有 content、style，是网页提示。两者与回答分开 |
| FILE | 遍历 files，保留 id、file_name、file_size、is_image、width、height、status 等白名单元数据。若无正文仍生成附件说明。排除 signed_path、signedPath、临时签名 URL |

工具与引用证据在主包 235055–236743、290460–292410、293923、303946、365647。TOOL_* 和 READ_LINK 未找到对应脱敏实例，勿承诺参数总是存在。只有无 fragments 的旧格式才考虑 `content`、`thinking_content` 兼容路径，当前样本无此形态。

**附件边界。** 主包 449791、928186、394151–395330、397869、457105。网站可用同源 `GET /api/v0/file/fetch_files?file_ids=<id1>&file_ids=<id2>` 取 `biz_data.files[]`。元数据不含文件字节。官网默认文件服务为 `https://files.deepseeksvc.com/api`，以签名路径加 ty 取文档 r、图片预览 p 或缩略图 t，域名可配置。外部实测文件响应缺 CORS 许可，旧附件签名可能不存在，预览未必等于原图。本次未请求文件服务。导出默认只留附件信息，不向文件域发送鉴权或访问签名链接。

## 官网全文搜索与本地筛选

主包 738730–739120、742650、746900–749980、752535–753540、755153。以下仅从代码确认，未触发搜索或索引准备。功能受 `conversation_search_enabled` 控制。

1. 官网打开搜索面板时调用 `GET /api/v0/index/prepare`，无显式 query/body。无法确认准备过程是否改变服务器状态。选择性导出用本地标题/ID 搜索即可，避免自动发起。
2. 实际检索为 **POST** `/api/v0/index/query`，JSON `{"query":"<关键词>","before_seq_id":null}`，下一次传上个游标。沿用网页鉴权。前端按 SSE 逐行消费，不能调用一次 response.json()。部分旧资料所写 GET 与此构建冲突。
3. `event: item` 包含 `chat_session_id, message_id, message_role, parent_message_id, timestamp, seq_id, chat_session_title, chat_session_model_type, content, is_think, files, branch_index, total_branches`。`chat_session_title_item` 用 `id, title, timestamp, seq_id, model_type`。文本片段形如 `{parts:[{text,highlight}],is_begin,is_end}`，文件有 id 与高亮 file_name。按会话 ID 合并匹配，完整内容仍需 history_messages。
4. item 的 seq_id 或 `status` 的 queried_seq_id 会更新下一页游标，按事件顺序取最后一次，字符串 `"0"` 表示无更多。`close.close_reason` 应为 success，timeout、invalid_query、error 或缺失 close 均不能算完整成功。限定游标推进，查询变化时中止旧请求。

## DOM 与只读降级

首页 HTML 中有 `#root`。下列定位来自该版主包与 [main.6316b97e88.css](https://fe-static.deepseek.com/chat/static/main.6316b97e88.css) 静态分析，未在登录 DOM 上操作。

| 用途 | 定位与限制 |
|---|---|
| 导出面板 | 可独立挂到 document.body，与 React 根并列。SPA 切换后重新读取 location.pathname，避免重复挂载 |
| 侧栏目录 | `a[href^="/a/chat/s/"]`，兼容绝对地址可遍历 `a[href*="/a/chat/s/"]`，验证 URL.origin 同源且 pathname 匹配 `^/a/chat/s/([^/]+)/?$`。第一个捕获组是 ID。标题先看锚内 `.c08e6e93`，再退至清理过的 textContent。官网路由模板为 `/a/:agentId/s/:sessionId` |
| 当前对话 | 从 location.pathname 提取 ID。页面自带多选模式下侧栏锚点会去掉 href、改为 role=button。新对话和 /share 路由不能按当前会话处理 |
| 消息与正文 | `[data-virtual-list-item-key]` 定位虚拟列表项，需限定在当前消息列表。助手正文 `.ds-assistant-message-main-content`，思考区 `.ds-think-content`，Markdown 根 `.ds-markdown`。同一元素可能同时有正文和 Markdown 类。用户文字气泡此版为 `.fbb737a4`，附件另渲染 |

主包 24728、777165–777509、787711–788905、1107263 为路由、侧栏、标题。245600、549626、579378、731851、760803、762757、1110482 为虚拟列表与正文。哈希类随构建改变。没有发现稳定的 data-message-id、data-session-id。不要按奇偶推断角色或把 .ds-markdown 全部并入答案。

建议降级次序如下。

1. 目录请求失败时，仅收集已渲染的同源会话链接，用 MutationObserver 随用户手动滚动补充并去重。时间未知留空，明确标注“仅已加载”。避免模拟点击原站多选、分享或其他账户操作。
2. 若用户已登录、已确认目标会话且历史读取发生临时网络错误，可选择使用站点已有的 IndexedDB 缓存。主包 1014557、1015968、1017164、1017785、268300–269800、281840。数据库 `deepseek-chat`，对象仓库 `history-message`，键为会话 ID，记录为 `{key,data,version,cacheResetAt,locale,timestamp,frontendVersion}`。data 是已合并的 biz_data 层。仅在确认已有库时以 readonly 事务 get 指定键，中止意外升级，核对 ID、语言、前端版本（此包 fv-7）、树结构与时效。缓存可能过旧或被清理，不能保证全量。登录失效、账号切换、无权访问或风控时不要回退读缓存。
3. 仅剩 DOM 时可提示用户另行导出当前可见文字。虚拟列表会卸载离屏项，折叠的思考、文件、分支及原始 Markdown 均可能不完整。默认不把 DOM 结果标成完整会话。

## 离线复核结果

只读取前述公开脱敏样本的结构、状态和关联关系。6 份样本均满足双层成功码。目录样本 5 项，均为字符串 ID、布尔 pinned、带小数的 updated_at，无 seq_id。5 份历史均为 REPLACE，按 current_message_id 回溯都能到达根。未对真实用户资料进行验证。

| 样本 | 全部消息数 | 当前路径消息数 | 对实现的影响 |
|---|---:|---:|---|
| history-edited | 5 | 2 | 两个根、三个叶子，顺排会混入其他分支 |
| history-search-think | 5 | 4 | 同时有 SEARCH、THINK、RESPONSE，还有模板回复及空片段的中断消息 |
| history-text-upload | 2 | 2 | 用户只有 FILE，没有 REQUEST |
| history-image-upload | 2 | 2 | FILE 与 REQUEST 同在 |
| history-old-upload | 2 | 2 | 两个附件都没有有效签名路径 |

本次未测登录态大规模分页、实时 SSE、文件下载、站点实际 IndexedDB 与已登录 DOM。报告中的静态定位和外部样本不是接口稳定性承诺。
