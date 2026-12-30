# Arcadia Instructions

项目概述
- Arcadia 的公共开源源代码仓库，提供后端服务与 CLI 能力。
- 后端代码位于 `backend/`，CLI 脚本位于 `shell/`，通用工具位于 `utils/`。

技术背景
- 后端为 TypeScript + Node.js + Express + Prisma，数据存储使用 SQLite。
- schema 变更后通过 `npm run generate` 更新 Prisma Client。
- CLI 侧为 Shell 函数化模块，小函数、单一职责、可组合。

工作方式
- 先读现有实现、相关配置和最近改动，再写代码。
- 保持当前目录结构和命名风格，不主动重排文件。
- 编辑文件一律 UTF-8 无 BOM。
- `backend/db/prisma/generated` 是 Prisma 自动生成的客户端目录，视为机器生成内容；除非明确要求，不读取、检索、总结或修改该目录。

后端约束
- 接口实现位于 `backend/api/`。
- 数据库变更以 Prisma schema 为准，改后运行 `npm run generate` 生成客户端文件，不把 migrate 或 db push 作为默认流程。
- schema 不预留当前用不到的字段：加列成本极低，真正需要时再加。
- Prisma 字段命名：普通多词标量列在 schema 中直接用 snake_case（如 `title_mode`），不引入 `@map`；`@relation` 配套的标量外键属 Prisma 特殊语法，保持驼峰（如 `channelId`），物理列名随之驼峰；模型名沿用既有驼峰约定，不引入 `@@map`。业务代码与接口请求参数保持小驼峰，不受列名约定影响。
- API 响应命名：返回体字段一律 snake_case，与 db 列名风格一致（如 `receiver_count`、`channel_count`）；仅 Prisma 定义的关联类字段（关联对象名与外键标量，如 `bindings`、`channelId`）保持小驼峰。手工派生的响应字段（计数、id 数组、状态标记等）同样 snake_case。内部 WebSocket 与 SSE 流式接口的推送消息体、对外 OpenAPI（`apiOpen`）接口的响应不受此约束。请求参数不受此约束，仍为小驼峰。存量接口改到哪条就按此约束同步修正到哪条；响应字段变更需同步前端类型与 ArcadiaWebSite 的 `openapi.yaml`、`docs/api` 文档。
- API 路径命名：路径段禁止短横线（kebab-case）。多词资源优先斜杠分级表达（如 `/unread/count`、`/alert/rule/page`）；动作等不便分级的场景用小驼峰（如 `liveLog`、`runningTasks`、`changeStatus`）。路径调整需同步前端请求封装与 `docs/api` 文档页。
- 数据库调用优先使用 `backend/db/prisma/myfunc.ts` 的模型扩展方法：按 id 的增删改查用 `$create`、`$getById`、`$updateById`、`$upsertById`、`$deleteById`，列表与分页用 `$list`、`$page`，不裸用 `findMany`。`where`、`orderBy` 等过滤参数走第一个参数，`include`/`select`/`omit` 走第二个参数，事务客户端 `tx` 同样适用。只有没有对应封装的调用（`updateMany`、`deleteMany`、`findFirst`、`count`、`$queryRaw`）才保持原生写法，不要把这条外推到 `findMany`。
- 封装方法会裁剪传入的对象：`$list`、`$page` 的 `where` 与 `$updateById`、`$upsertById` 的 `data` 里，schema 中不存在的字段名被静默丢弃而不报错，拼错字段名等于过滤失效，过滤条件字段名必须对齐 schema。批量操作传数组而不是循环调用单条：`$deleteById` 接受 id 数组，内部走 `deleteMany` 并返回 `{ count }`，空数组会抛错，调用方需自行挡掉空集合。
- 新增或调整 API 时，同步关注调用链、类型定义和错误处理。
- 变更完成后先补测试，再补文档。

CLI 约束
- `shell/` 脚本以函数式组织为主，保持模块化和可组合。
- 新增和修改脚本都遵守现有命名，并确认换行符仍是 LF（Windows 工具整文件重写极易带入 CRLF）。
- 一次性逻辑放到对应模块，不塞进入口脚本。

注释规范
- 禁止装饰性长横线分隔符，注释内和注释后的填充都算。
- 区块用简短单行 `//` 注释加空行自然分隔；要把相邻几个定义归为一组，直接去掉它们之间的空行让其紧挨着，不写分隔注释。
- `/** ... */` 块注释必须展开为多行，不得写成一行；块注释只出现在顶层作用域的函数、类、接口、常量顶部，不用于局部变量或内部逻辑。
- 注释只描述代码本身的意图、设计约束或使用方式；不写 agent 任务描述、改动说明、"此次重构……"这类带操作历史的语句。

完成检查
- 任何 edit/修改任务，在标记完成、准备提交或建议合并之前，必须在 `backend/` 下先运行 `npm run lint:fix`，再运行 `npm run tsc`（这两个脚本只在 `backend/package.json` 里定义）。
- `npm run lint:fix` 先做自动修复，仍有 lint 问题先修复再继续；`npm run tsc` 必须无 TypeScript 类型错误。
- 文档、提示词、命名修正同样适用这条检查，不因任务看起来简单而跳过。
