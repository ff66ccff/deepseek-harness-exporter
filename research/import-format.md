# DeepSeek Harness 选择性导入规范

已核对本机官方 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-deepseek-chat-import`，两者版本均为 `0.3.0-rc.3`。目标是 DeepSeek 官网导出 ZIP v3。每批仅打包选中的记录，生成一个 `deepseek_data-selected.zip`（Blob 类型 `application/zip`），每个入选会话一个文件。DSH Web UI 或桌面端依次打开「设置 → 通用设置 → 数据管理 → 导入 DeepSeek 会话 → 导入 → 上传 ZIP 文件」，选工作区并导入。无需从账号请求导出。默认每包最多导入最近的 1000 个会话，压缩包 5 GiB，单条目解压后 256 MiB。重复导入会产生副本。

本机导入器已离线验证下例，STORE 和 DEFLATE 均得到 1 个成功会话、0 个跳过。可直接按此结构生成，不需 `user.json`、账号信息、签名或 DSH 内部日志。单独的 `conversations.json`、网页历史接口响应、JSONL、Markdown 和 DSH 自身的 `/export` 日志包均不能直接交给该入口。

## 一问一答的最小完整示例

三个 ZIP 条目如下。路径从压缩包根开始，JSON 采用无 BOM 的 UTF-8。所有值均为合成数据。

`manifest.json`

```json
{"export_format_version":3}
```

`chat_session_index.json`

```json
[
  {"id":"demo","inserted_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:01.000Z"}
]
```

`chat_sessions/demo.json`

```json
{
  "id":"demo",
  "title":"示例",
  "inserted_at":"2026-01-01T00:00:00.000Z",
  "current_message_id":2,
  "messages":[
    {
      "id":1,"parent_id":null,"role":"USER","status":"FINISHED",
      "inserted_at":"2026-01-01T00:00:00.000Z",
      "fragments":[{"type":"REQUEST","content":"一加一等于几？"}]
    },
    {
      "id":2,"parent_id":1,"role":"ASSISTANT","status":"FINISHED",
      "inserted_at":"2026-01-01T00:00:01.000Z",
      "fragments":[{"type":"RESPONSE","content":"等于二。"}]
    }
  ]
}
```

上例显式指定了分支。只有一条链且末尾消息 ID 最大时，省略 `current_message_id` 也能成功。再加一个会话时，在同一索引数组中追加一行，并新增对应的 `chat_sessions/<id>.json`。每个分包都应含自己的清单、索引和完整会话。

## 已核实的文件与字段

- [文件选择器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/client/ImportSessions.tsx#L166-L170)接受文件名以 `.zip` 结尾（忽略大小写），或 MIME 为 `application/zip`、`application/x-zip-compressed` 的文件。选择框的 `accept` 为 `.zip,application/zip`。官网惯用 `deepseek_data-*.zip`，前缀没有强制校验。
- [ZIP 读取器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/archive.ts)使用中央目录按名读取。采用普通无加密 ZIP、STORE（0）或 DEFLATE（8）、唯一条目名和正斜线，无外层目录，无前导 `/` 或 `./`。建议按上例排序，实际按名查找清单与索引。JSON 由 `TextDecoder()` 和 `JSON.parse` 读取。
- [上传接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/upload.ts#L104-L135)属于 DSH Host。界面通过 [POST 路由](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/protocol.ts) `/api/deepseek-chat-import/archive?workspaceId=<工作区ID>` 发送 ZIP 原始字节，HTTP 请求体媒体类型须为 `application/octet-stream`，响应使用 NDJSON。下载文件的 MIME 仍用 `application/zip`。油猴脚本只需生成下载文件。该入口需要启用插件且当前连接有 DSH owner 权限，文件导入无需登录 DeepSeek 账号。

下表按 [format.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/format.ts#L11-L67) 的校验和 [importer.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/importer.ts#L426-L500) 的读取逻辑整理。未标可选的字段均须存在，允许 `null` 的字段仍须提供，除非另标可选。额外属性通常被忽略。

| 层级 | 字段与规则 |
| --- | --- |
| 根目录 `manifest.json` | 单个对象，`export_format_version` 必须为数字 `3`。字符串 `"3"` 不通过。 |
| 根目录 `chat_session_index.json` | 顶层是非空数组。每行是对象，`id` 为非空字符串，`inserted_at`、`updated_at` 为可解析的时间字符串。索引里的标题、置顶、消息数均不参与导入。 |
| `chat_sessions/<id>.json` | 单个对象。必填 `id` 非空字符串、`title` 字符串或 `null`、`inserted_at` 字符串、`messages` 消息数组。可选 `current_message_id` 为非负整数或 `null`。此处无需 `updated_at`。导入器按文件名中的 ID 与索引匹配，无 UUID 要求。建议三个位置用同一安全且唯一的 ID，例如字母、数字、短横线或下划线组成的字符串。 |
| `messages[]` | 每项为对象。必填 `id` 为会话内唯一非负安全整数，`parent_id` 为非负安全整数或根节点的 `null`，`role` 仅限 `USER`、`ASSISTANT`，`status` 为字符串，`inserted_at` 为时间字符串，`fragments` 为对象数组。消息编号用 JSON 数字。完成问答使用 `FINISHED`，保留原始未完成状态。 |
| `fragments[]` | 每项至少有字符串 `type`，已知类型所需字段见下表。消息顶层的 `content` 不充当正文。 |
| 时间 | 建议统一输出 UTC ISO 8601，例如 `2026-01-01T00:00:01.000Z`。索引的两项时间和实际转为事件的消息时间均要求 `Date.parse` 产生非负安全整数毫秒值。不要直接写数字时间戳。会话根的 `inserted_at` 只做字符串校验，实际创建时间取第一条保留的提问，事件时间保持单调不减。 |

## 正文、附件与分支

[片段定义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/format.ts#L68-L137)与[转换器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/conversation.ts#L262-L409)按大写类型处理。下表省略每项必需的 `type`；“可空文本”表示可省略，也可为字符串或 `null`。工具的 `stage_id` 可省略、为整数或为 `null`，用于按阶段分步。

| 类型 | 其余字段与效果 |
| --- | --- |
| `REQUEST` | `content` 字符串。仅用户正文，同条消息多段以换行连接。无有效文本和附件时产生空文本块，续聊时该空提问可能被丢弃。 |
| `RESPONSE` | `content` 字符串。助手回答，空字符串不产生内容。 |
| `THINK` | `content` 字符串。可选 `elapsed_secs` 为非负数或 `null`，单位秒。非空文本生成思考块，耗时计入事件时间。 |
| `TEMPLATE_RESPONSE` | `content` 字符串。整条助手回答转为模板错误。 |
| `TOOL_SEARCH` | `queries` 字符串数组，`results` 对象数组，每项必填字符串 `url`，`title`、`snippet`、`published_at` 是可空文本。可选字符串 `status` 和可选 `stage_id`。缺状态按完成处理，`WIP` 忽略，`FAILED` 记为失败，其余无有效查询时忽略。 |
| `TOOL_OPEN` | 必填字符串 `status`、字符串或 `null` 的 `url`，`title` 为可空文本，另可带 `stage_id`。忽略 `WIP` 或无地址的记录。其余仅 `FINISHED` 表示成功，页面正文不会还原。 |
| `READ_LINK` | `results` 为对象数组，每项的 `title`、`url` 均为可空文本。按行转为 Markdown 链接或标题。 |
| `FILE` | `files` 为对象数组，每项必填字符串 `id` 和 `file_name`、布尔值 `is_image`、字符串或 `null` 的 `export_path`。可选 `file_size` 是非负整数字节数，默认 0。仅用户消息映射附件。 |
| 已知但不显示 | `TOOL_FIND` 需字符串 `status`，可带字符串 `pattern` 和 `stage_id`。`TOOL_IMAGE_SEARCH` 需字符串 `status` 和数组 `results`，可带 `stage_id`。`PARTIAL_FILE_READ` 需数字 `ratio`。`TIP` 需字符串 `content`。 |
| 未知类型 | 有字符串 `type` 即可通过外层校验，转换时忽略，如 `CONTENT_RISK`。已知类型即使不显示，字段错误也可能使整场会话被跳过。 |

[图片读取](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/importer.ts#L324-L378)要求 `is_image: true` 且 `export_path` 与 ZIP 内相对路径完全一致。可用 `chat_sessions/<会话ID>_files/<文件ID>_<文件名>.png`，只容许该目录下一层文件，扩展名为 png、jpg、jpeg、webp 或 gif，忽略大小写。没有图片字节时可设 `export_path` 为 `null`。未保存的图片与非图片文件只显示文件卡片。导入器可能在读会话之前就保存对应目录里的图片，打包时仅放选中记录实际需要的文件。

[分支选择与问答配对](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/conversation.ts#L115-L197)从 `current_message_id` 沿 `parent_id` 回溯到根，再倒序处理。当前 ID 缺失、为 `null` 或不存在时，取编号最大的消息。其他分支不会进入 DSH。若只导出当前链，建议按根到叶将消息重编号为 1、2、3……，同步重写父 ID 和当前 ID。每条 `USER` 开始一轮，只配对紧跟的一个 `ASSISTANT`，孤立的助手消息略过。用户的状态只校验字符串。助手状态按下节处理。

## 容量、排序与重复

[插件配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/index.ts#L71-L91)可由部署方覆盖。下表列默认值。

| 配置 | 默认值 | 生效范围 |
| --- | ---: | --- |
| `maxUploadBytes` | 5,368,709,120（5 GiB） | 完整 ZIP 文件字节数 |
| `maxEntryBytes` | 268,435,456（256 MiB） | 每个条目声明的解压后字节数，含清单、索引、单个会话、图片 |
| `maxSessions` | 1,000 | 一次最多成功写入的会话数 |
| `maxTitleBytes` | 80 | 标题折叠空白后按 UTF-8 字节截断，为空时不写标题 |

[选择逻辑](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/importer.ts#L173-L294)在完整校验索引后，对重复 ID 保留首行，先按 `updated_at` 降序，再按 `inserted_at` 降序，最后按 ID 字符串升序。先选最近的 N 条，按 ZIP 目录顺序导入，失败用较旧条目补位，未尝试的记入 `omittedByLimit`。再次导入同一 ZIP 会产生新副本。取消不能撤回已成功写入的会话。

建议只索引成功生成的选中会话，按会话分包，每包默认至多 1000 条。单会话超限需单独报告，换包不能降低该条目的解压大小。若打包库仅支持 ZIP32，应在达到其容量或条目数上限前提前分包。导入插件未规定单会话的消息条数或 token 上限，实际续聊还受所选模型限制。

## 错误归属

| 范围 | 条件与结果 |
| --- | --- |
| 上传前或传输中 | 文件选择器拒绝扩展名和 MIME 均不匹配的文件。Host 请求类型不符返回 HTTP 415，缺少或空的 `workspaceId` 返回 400。另有 `busy`（同一 Host 正在导入）、`workspace-not-found`（工作区不可用）、`staging-failed`（暂存失败）。 |
| 整包失败 | `too-large` 表示 ZIP 或必读的清单、索引超过对应限制。`unreadable-archive` 包括 ZIP 目录损坏、重名条目、STORE 声明大小矛盾或清单无法解压。 |
| 清单 | `missing-manifest` 表示清单缺失。能读取字节但 JSON 无效、缺字段、类型错误或版本不为 3，均为 `unsupported-version`。这是按本机实现区分的两种损坏情形。 |
| 索引 | `missing-index` 包括索引缺失、无法读取或解析、非数组以及任意一行结构或时间无效。空数组为 `no-conversations`。以上清单和索引错误发生在写入前。 |
| 单会话跳过 | `skipped` 包括索引找不到对应文件、会话条目过大或损坏、结构错误、消息为空、全树消息 ID 重复、选中链缺父节点或成环、所用消息时间无效、已知片段校验失败、没有可保留的用户轮次、日志校验或存储失败。即使全部跳过，仍可能收到成功响应，应检查成功数量。图片读取或保存失败通常只降级为文件卡片。 |
| 单轮略去 | 助手 `CONTENT_FILTER` 导致该轮问答一起略去。全部轮次均被略去时跳过会话。 |
| 单轮报错 | 提问保留，回答不进入模型上下文。错误码前缀为 `DEEPSEEK_EXPORT_`。缺回答为 `NO_REPLY`。有模板为 `TEMPLATE_RESPONSE`。状态为 `FAILED`、`TIMEOUT`、`CONTEXT_LENGTH_EXCEEDED`、`INCOMPLETE`、`WIP` 时同名，其他非 `FINISHED` 为 `UNFINISHED_REPLY`。已完成却无可导入步骤时为 `EMPTY_REPLY`。 |

## 证据与验证边界

- 产品为 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 [DSH v0.3.0-rc.3 预发布版](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3)。[中文用户指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/deepseek-chat-import.zh.md)给出上传入口，[插件参考](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/README.zh.md)说明默认限制和权限。[DSH 会话日志导出](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session-query/session-log-export/README.md)是独立功能。
- 字段校验以本机安装的官方 npm 包源码及上文链接的固定标签为准。另逐行比对 [0.3.0-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.5/packages/account/deepseek-chat-import/src/format.ts) 和 [0.4.0-alpha.2](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.2/packages/account/deepseek-chat-import/src/format.ts) 的 `format.ts`，与本机相同。未判定首次支持上传的版本，其他版本或自定义部署以实际启用的插件为准。
- 离线实测从本文提取三段示例 JSON，在内存中分别打包为 STORE、DEFLATE，运行本机插件的 `importDeepseekChatExport`。仅在内存中暴露内部函数，并将 yauzl 文件描述符输入换为同库的内存输入，用模拟服务接收写入。实际执行 ZIP 解析、字段验证、转换和 [validateSessionLog](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/account/deepseek-chat-import/src/importer.ts#L568-L583)。两次均生成 8 个事件、1 个完成回合，问答文本与样例一致。另测了清单损坏、索引时间错误、缺父节点、片段缺字段、过滤、缺回复、未完成、当前分支及失败后补位。
- 未操作真实账号，未将会话写入 DSH。未实测浏览器上传、磁盘持久化、图片保存、大文件或续聊。网页端如何取得各字段、是否包含全部分支和附件，不能由导入器反推。
