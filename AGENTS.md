# Arcadia Instructions

项目概述
- 这是 Arcadia 的公共开源源代码仓库，主要提供后端服务与 CLI 能力。
- 项目主要使用 TypeScript、Node.js、Prisma 和 Shell 脚本协作实现。
- 后端代码通常位于 `backend/`，CLI 脚本位于 `shell/`，通用工具位于 `utils/`。

技术背景
- 后端依赖 Node.js、TypeScript、Express 相关生态和 Prisma 客户端。
- 数据存储使用 SQLite，schema 变更后通过 `npm run generate` 更新 Prisma Client。
- CLI 侧以 Shell 函数化模块组织，强调小函数、单一职责和可组合。

工作方式
- 优先读现有实现、相关配置和最近改动，再开始写代码。
- 修改时保持当前目录结构和命名风格，不要主动重排文件。
- 所有编辑文件必须使用 UTF-8 编码，无 BOM。
- `backend/db/prisma/generated` 是 Prisma 自动生成的客户端目录，默认视为机器生成内容；除非明确要求，否则不要读取、检索、总结或修改这个目录。

后端约束
- 后端主要是 TypeScript + Node.js + Prisma，接口实现位于 `backend/api/`。
- 数据库变更以 Prisma schema 为准，修改后运行 `npm run generate` 生成客户端文件，不要把 migrate 或 db push 作为默认流程。
- Prisma 字段命名：普通多词标量列在 schema 中直接用 snake_case 字段名（如 `title_mode`），不引入 `@map`；`@relation` 关联配套的标量外键字段属于 Prisma 特殊语法，保持驼峰（如 `channelId`），物理列名随之驼峰即可；模型名（表名）沿用既有驼峰约定，不单独引入 `@@map`。业务代码与接口请求参数保持小驼峰，不受列名约定影响。
- API 响应命名：接口返回体中的字段一律用 snake_case，与 db 列名风格一致（如 `receiver_count`、`channel_count`）；仅 Prisma 定义的关联类字段（关联对象名与外键标量，如 `bindings`、`channelId`）保持小驼峰。手工派生的响应字段（计数、id 数组、状态标记等）同样用 snake_case；内部 WebSocket 与 SSE 流式接口的推送消息体、对外 OpenAPI（apiOpen）接口的响应均不在此约束范围内。接口请求参数不受此约束，仍为小驼峰。存量接口尚未全部迁移，改动到哪条接口就按此约束同步修正到哪条。响应字段变更时需同步前端类型与文档库的 openapi.yaml、docs/api 文档。
- 数据库调用优先使用 `backend/db/prisma/myfunc.ts` 提供的模型扩展方法：按 id 的增删改查用 `$create`、`$getById`、`$updateById`、`$upsertById`、`$deleteById`，列表与分页用 `$list`、`$page`，不裸用 `findMany`；`where`、`orderBy` 等过滤参数通过这些方法的第一参数传入，`include`/`select`/`omit` 通过第二个参数传入，事务客户端 `tx` 上同样适用。只有没有对应封装的调用（`updateMany`、`deleteMany`、`findFirst`、`count`、`$queryRaw` 等）才保持原生写法，不要把这条外推到 `findMany`。
- 封装方法会裁剪传入的对象：`$list`、`$page` 的 `where` 与 `$updateById`、`$upsertById` 的 `data` 里，schema 中不存在的字段名被静默丢弃而不报错，`where` 拼错字段名等于过滤条件失效，写过滤条件时字段名必须对齐 schema。批量操作传数组而不是循环调用单条：`$deleteById` 接受 id 数组，内部走 `deleteMany` 并返回 `{ count }`，空数组会抛错，调用方需自行挡掉空集合。
- 新增或调整 API 时，要同时关注调用链、类型定义和错误处理。
- 变更完成后，优先补测试，再补文档。

CLI 约束
- `shell/` 里的脚本以函数式组织为主，保持模块化和可组合。
- 新增脚本要遵守现有命名和换行符要求，保持 LF。
- 不要把一次性逻辑随手塞进入口脚本，应该放到对应模块里。

注释规范
- 禁止使用装饰性长横线分隔符，不管是在注释里还是在注释后面填充用。
- 区块注释用简短单行 `//` 注释加空行自然分隔；如果想把相邻几个定义归为一组，直接去掉它们之间的空行让其紧挨着，不需要写分隔注释。
- `/** ... */` 块注释不可以写成一行，必须展开为多行；块注释只出现在顶层作用域的函数、类、接口、常量顶部，不要用在局部变量或内部逻辑上。
- 注释内容只描述代码本身的意图、设计约束或使用方式；不要在注释里写 agent 任务描述、改动说明、"此次重构……"之类带有操作历史的语句。

完成检查
- 对于任何 edit/修改任务，在将任务标记为完成、准备提交或建议合并之前，必须先运行 `npm run lint:fix`，再运行 `npm run tsc`。
- `npm run lint:fix` 先做自动修复；如果还有 lint 问题，先修复再继续。
- `npm run tsc` 必须无 TypeScript 类型错误。
- 这条检查约束同样适用于文档、提示词、命名修正和代码修改，不要因为任务看起来简单就跳过。
