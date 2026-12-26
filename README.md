# DeepSeek 会话导出 · Harness

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

一个自包含的 Tampermonkey 油猴脚本：从 [chat.deepseek.com](https://chat.deepseek.com/) 选择历史会话，直接生成 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 官方导入插件可读取的 ZIP v3。

安装文件只有一个：[`deepseek-harness-exporter.user.js`](deepseek-harness-exporter.user.js)。

## 使用

1. 在 Tampermonkey 中新建脚本，把 `deepseek-harness-exporter.user.js` 的全部内容粘贴进去并保存；脚本声明 `@grant none`，没有第三方运行时依赖。
2. 登录并打开 `https://chat.deepseek.com/`，点击页面右侧的「导出会话」。
3. 目录加载完成后可以：
   - 输入关键词即时筛选标题和会话 ID，不区分大小写及全半角；
   - 逐项勾选，或按住 Shift 点击以当前匹配结果的范围批量选择；
   - 使用「全选匹配」「反选匹配」「选中本页」「清空全部」「只看已选」；筛选后仍保留筛选外已选项；
   - 点击「同时搜正文」，只读获取尚未由标题命中的会话当前分支并在本页搜索正文；再次点击可恢复标题搜索；
   - 「导出所选」读取所选历史、校验格式并生成 ZIP；读取或搜索期间可「取消任务」，单条历史失败不阻断其他条目。
4. 在 Harness 中打开「设置 → 通用设置 → 数据管理 → 导入 DeepSeek 会话 → 导入」，选择工作区并上传下载的 ZIP。

默认每个 ZIP 最多 1000 个会话；超过 1000 条或体积较大时自动分包，每个包都可单独导入。多包下载若被浏览器拦截，保留在面板中的下载链接可逐包点击。

## 导入格式结论

本机核对的官方包为 `@deepseek-ai/dsh` 和 `@deepseek-ai/dsh-deepseek-chat-import` `0.3.0-rc.3`。该入口接受 DeepSeek 官网导出的 **ZIP v3**，包括：

- 根目录 `manifest.json`：`{"export_format_version":3}`，版本必须是数字；
- 根目录 `chat_session_index.json`：非空索引数组，含 `id`、`inserted_at`、`updated_at`；
- 每个所选会话一个 `chat_sessions/<id>.json`，含会话元数据和 `messages[]`。

没有任何配置文件的裸网页 API 响应、`conversations.json`、JSONL、Markdown 或 Harness 自己的会话日志，都不能直接交给这个「导入 DeepSeek 会话」入口。脚本生成的是只含所选会话的最小官网 ZIP 兼容子集，不需要重新从 DeepSeek 申请整号导出，也不需要 `user.json`。

默认导入限制是每包最多最近更新的 1000 个会话、ZIP 5 GiB、单个条目解压后 256 MiB。重复导入会新建副本。完整字段、fragment 规则和官方源码链接见 [`research/import-format.md`](research/import-format.md)。

## 数据边界

- 页面侧只有同源、只读的目录与历史 `GET`；无删除、重命名、发送消息、官方搜索索引写入、跨域请求或第三方上传。
- 登录凭据仅在当前页面内存中读取用于同源请求的 `Authorization`；不写入日志、选择状态、下载链接或 ZIP。下载链接是浏览器本地的 `blob:` URL，关闭面板时回收。
- 只输出 Harness 已知字段。网页原始响应里的诊断属性、工具内部字段、附件 `signed_path` 等不会进入 ZIP。
- **附件只保留显示所需的元数据，不包含原文件或图片字节。** Harness 会把它们显示为文件卡片。
- 消息树可能含编辑、重试产生的其他分支；ZIP 保留完整树，Harness 按 `current_message_id` 只导入当前分支。正文搜索也只读取当前分支。
- 正文搜索会为未由标题命中的已加载会话逐条读取历史，速度受官方限速影响；取消或异常时不应用部分命中。
- 这是基于官网当前内部接口的本地工具。本次未使用真实用户账号执行登录后的线上导出；匿名请求只用于核对公开资源和错误形状。若官网改版或出现 429、验证码、登录失效，脚本会停止并提示，不会绕过访问控制。

网页接口取证、脱敏样本和降级边界见 [`research/web-api.md`](research/web-api.md)。

## 验证

需要 Node.js 24 或兼容版本：

```powershell
npm install --ignore-scripts --no-audit --no-fund
npm test
```

当前结果：**22 项通过、0 失败、0 跳过**。测试覆盖：

- 用脚本自身适配层加合成网页数据生成 ZIP，再独立检查 ZIP32、CRC、Unicode、隐私字段和 1001 条分包；
- 把脚本生成的 ZIP 交给本机真实官方导入器离线转换，验证日志校验、当前分支、思考/回答/附件和工具事件；
- 空会话、错误 ID、增量缓存、未取完历史、重复 ID、断链、环、整轮过滤等拒绝路径；
- 搜索、全选、反选、清空、只看已选、Shift 范围、大批量选择；
- 在 jsdom 中运行完整油猴脚本，走通三页目录去重、交互选择、正文搜索、正文导出下载、取消与单个历史失败的降级路径。

最终验证记录见 [`research/verification.md`](research/verification.md)。测试和调研文档属于维护资料，运行脚本本身不需要 Node.js、npm 或这些文件。

## 许可证

本项目采用 [MIT + No Capture License（MITNC-1.1）](LICENSE)，许可证正文取自 [`the-shop/mitnc` v1.1](https://github.com/the-shop/mitnc/tree/v1.1)，仅将版权人替换为 `ff66ccff`。

这里的 **NC 是 No Capture，不是 NonCommercial**。除许可证第 2 节定义的 Excluded Party 外，任何个人或实体均可免费使用、复制、修改、合并、发布、分发、再许可及销售本作品，商用不受“非商业”限制。许可证针对符合特定公共知识捕获行为的排除方保留权利；完整定义、安全港、终止与恢复条件以 [`LICENSE`](LICENSE) 正文为准。

MITNC-1.1 是源码可用许可证（Source-Available），不是 OSI 认可的开源许可证，GitHub 会将仓库许可证识别为 `Other`。`package.json` 按上游建议使用 `SEE LICENSE IN LICENSE`。
