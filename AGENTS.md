# 田字格项目指引

## 项目与目录
- Vue 3 + TypeScript + Vite 的田字格书写组件演示，配套 Tauri 2 / Rust 桌面端；`src/App.vue` 是演示和调用示例。
- `src/components/TianZiGeWriter.vue`：单格 Canvas、笔迹状态、指标与导出；`CompositionWriter.vue`：切字、多格实例编排、媒体同步及会话聚合。
- `src/utils/`：拼音、切字、ID、字库访问和评分；`src/types/writing.ts`：组件及会话共享契约；`src/data/`：内置笔画模板。
- `src-tauri/src/lib.rs`：插件、迁移及 IPC 注册；`session.rs`：SQLite 会话与笔画持久化。修改存储前先读这两个文件的头部说明。
- `tests/`：Vitest 测试；`scripts/`：独立拼音验收、评分基准。`dist/` 是 Vite 生成目录，不是源码入口。

## 常用命令
在工作区根目录执行，使用 npm 与现有 `package-lock.json`。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | Web 开发，默认端口 5173 |
| `npm exec --no -- vue-tsc --noEmit` | 仅类型检查 |
| `npm run build` | 类型检查后构建前端至 `dist/` |
| `npm test` | 运行全部 Vitest 测试 |
| `npm test -- tests/assessment.test.ts` | 按文件运行评分测试；可替换测试路径 |
| `npm run tauri -- dev` | 桌面开发，Tauri 自动启动前端开发服务 |
| `npm run tauri:build` | 桌面构建；当前 `bundle.active=false`，不生成安装包 |

没有配置独立 lint 脚本。TypeScript 使用 strict、ES2020；`@/` 映射 `src/`，Vite 与 tsconfig 的别名必须一致。

## 前端编辑边界
- 拼音使用同步的 `pinyin-pro` 和内存缓存；评分是本地纯函数。`src/utils/strokeLibrary.ts` 明确禁止运行时联网拉取字库。可选 `mediaSrc` 仍可能引用外部资源，不能据此宣称完全离线。
- 多格拼音先整句转换再按字分配，勿改成逐字转换而丢失多音字上下文。切字按 Unicode 码点，仅去空白；标点、英文、数字也占格。
- `character` 驱动拼音，`targetChar` 驱动范字且优先用于评分，两者不可直接视为同义属性。拼音、范字、评分覆盖层是 DOM，不进入 Canvas PNG 导出。
- 保持公开方法与事件契约：`reset()` 发出 `change`，`clearCanvas()` 不发；拼音、评分及评分覆盖层默认关闭。
- 撤销笔迹以 `erased` 标记保留在原数组，指标和评分排除它们。逐笔导出用原数组索引，评分诊断用可见笔索引，不能混用。
- 原始笔迹使用 Canvas 坐标，模板相对书写区归一化。时长和媒体对齐使用 `performance.now()`，不要与 `Date.now()` 混算。

## 桌面与持久化
- 当前 `src/` 未调用 Tauri `invoke`：前端会话、PNG `File` 和 manifest 仅在内存中生成；存在 Rust 保存命令不代表界面已接通数据库。演示页 `exportBatch(false)` 只生成清单并显示摘要。
- 数据库 URL `sqlite:tianzige_writer.db` 必须在 `src-tauri/tauri.conf.json` 的 preload 与 Rust `DB_URL` 中保持一致；`init_db` 不能补救缺失的 preload 连接。复用 SQL 插件连接池，调整 sqlx 时核对插件版本兼容性。
- `save_session` 在事务内替换会话快照及旧笔画，不是追加操作；IPC 返回成功/错误，不返回内部生成的会话 ID。单笔追加使用 `save_stroke`。
- Tauri 的 `devUrl` 固定指向 5173，`frontendDist` 指向 `../dist`，改端口需同步配置。修改原生权限或资源访问前检查 `tauri.conf.json` 的 CSP 与 `src-tauri/capabilities/default.json`；保留 `src-tauri/src/main.rs` 的 Windows release 隐藏控制台属性。

## Agent skills

### Issue tracker

本仓库使用 GitHub Issues 跟踪需求、规格和问题，并通过 `gh` 操作。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human` 和 `wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用单一上下文布局；领域词汇表位于仓库根目录，ADR 位于 `docs/adr/`。详见 `docs/agents/domain.md`。

## 验证注意
- jsdom 会输出 Canvas `getContext()` 未实现警告；测试通过不能证明像素绘制、真实图片导出或 Tauri/SQLite 持久化正常，相关变更需在浏览器或桌面 WebView 中验证。
- `tests/verify-plan.test.ts` 包含通过 `process.cwd()` 读取源码的白盒断言，须从根目录运行；重构函数名或源码结构时同步检查这些断言。
- `scripts/bench-assessment.mjs` 的头注释说明先用 esbuild 打包后运行；它是合成输入评分基准，不是 WebView 性能测试。不要把独立脚本当成已接入 npm 的测试命令。
