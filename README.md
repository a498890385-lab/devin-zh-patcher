# Devin 界面简体中文汉化补丁（devin-zh-patcher）

为 **Devin 桌面端**内置的 AI 面板前端（`resources/app/out/vs/workbench/devin-webapp-host`）添加简体中文语言包，并让 Devin 启动时默认使用简体中文。

> 本项目是独立的 Node.js 补丁工具，**不是 Claude Skill**，也没有任何第三方 npm 依赖。

## 特性

- **完整汉化**：覆盖 Devin 前端 `translation` 命名空间的全部 **459 个界面模块、36,441 条字符串**，包括侧边栏、会话、聊天记录、设置中心、机器人（Bots）、自动化（Automations）、工作区、账单、管理后台、Jira、代码扫描、安全、引导页等页面的列表、按钮和说明文案。
- **英文安全回退**：未覆盖的字符串自动回退为英文，不影响功能。目前仅剩 20 条纯符号/数字占位内容（如 `—`、`200`、`≥`、`2×2`），以及独立的 `review`（PR 代码审查）命名空间仍为英文。
- **自动备份 / 一键恢复**：修改 Devin 文件前先备份原始文件并记录 SHA-256 清单，可运行 `restore.mjs` 完整还原为英文原版。
- **升级自动适配**：不写死带 hash 的文件名，自动从 Devin 入口文件发现新版 `chunk-entry-host-*` 并重新备份、重新打补丁；如果补丁锚点结构变化会报错退出，不会写坏文件。
- **自带验证**：补丁完成后在 Node 中模拟浏览器环境加载模块，验证中文语言包可加载、翻译生效、英文回退正常、启动语言已强制为 `zh`。
- **可复现的翻译流程**：包含批量翻译脚本，可调用本地 Ollama 模型继续翻译/校对字符串，缓存支持断点续跑，并校验 `{{占位符}}` 与 HTML 标签。
- **幂等重复应用**：重复运行补丁脚本会从备份的原始文件重新生成补丁，不会叠加修改。

## 汉化范围说明

- 本补丁只针对 **Devin 自有的 AI 面板**（React + i18next 前端）。Devin 基于 VS Code 的外壳本身已经是中文（`~/.devin/argv.json` 中 `"locale": "zh-cn"`），无需修改。
- 翻译数据由两部分组成：
  - `data/zh-sections/*.json`：人工维护的核心模块翻译；
  - `data/auto-zh-cache.json`：批量翻译缓存（英文原文 → 简体中文），构建时会自动合并，并与人工翻译去重。
- 补丁会强制启动语言为简体中文；在设置中切换其他语言后，下次重启仍会回到中文。如需恢复语言选择自由，请运行 `restore.mjs`。

## 环境要求

- **操作系统**：Windows（默认适配 Windows 版 Devin；其他路径可用 `--assets` 指定）
- **Node.js**：18 或更高版本（使用内置 `fetch`；无需 `npm install`）
- **Devin 桌面端**：默认安装路径为 `E:\Devin`
- 可选：本地 [Ollama](https://ollama.com/)（仅在使用批量翻译脚本时需要）

## 快速开始

```bash
git clone https://github.com/a498890385-lab/devin-zh-patcher.git
cd devin-zh-patcher

# 校验翻译并应用补丁（会自动构建语言包、备份原始文件、写入补丁并验证）
node scripts/patch.mjs
```

如果 Devin 安装在其他目录：

```bash
node scripts/patch.mjs --assets "D:/Devin/resources/app/out/vs/workbench/devin-webapp-host/assets"
```

### 生效方式

**完全退出 Devin 后重新打开即可生效**（包括托盘图标/后台进程；只关闭窗口可能仍有进程驻留，导致旧资源未释放）。不需要结束其他程序。

## 常用命令

在本项目目录执行：

```bash
# 仅校验翻译数据并生成中文语言包到 build/
node scripts/build.mjs

# 应用补丁（自动构建、备份、写入并验证）
node scripts/patch.mjs

# 仅验证当前补丁（不修改文件）
node scripts/verify.mjs

# 完整还原为英文原版，并清理备份状态目录
node scripts/restore.mjs

# 使用本地 Ollama 继续批量翻译（需要先启动 Ollama 服务）
node scripts/translate.mjs
```

也可以使用 npm scripts：

```bash
npm run build
npm run patch
npm run verify
npm run restore
npm run translate
```

`patch.mjs` / `verify.mjs` 支持 `--assets "<assets 目录>"` 指定 Devin 路径。

## 工作原理

Devin 桌面端的 AI 面板前端代码位于：

```text
<Devin 安装目录>/resources/app/out/vs/workbench/devin-webapp-host/assets/
```

补丁脚本会：

1. 扫描 assets 目录，自动识别当前版本的 `chunk-entry-host-standalone-*.js` 和 `chunk-entry-host-index-*.js`；
2. 在 standalone 入口的语言列表和 `__vite__mapDeps` 中注册新的中文语言包 chunk：`chunk-zh-Bv3xK9Q2.js`（translation）和 `chunk-zh-review-B7r2W1qM.js`（review）；
3. 在 index 入口将启动时的语言门控替换为强制设置 `zh`（保留 Devin 原有的语言选择存储键 `devin-language`）；
4. 将原始文件备份到 `%LOCALAPPDATA%\DevinZhPatch\backup\`，并写入 `manifest.json` 记录原始/补丁文件哈希与补丁元数据；
5. 执行 `verify.mjs`：加载打过补丁的模块，检查 `zh` 语言包、示例翻译、英文回退以及强制中文启动逻辑。

### Devin 升级后怎么办？

Devin 自动更新或重装可能会覆盖这些文件或更换文件名。升级后重新运行：

```bash
node scripts/patch.mjs
```

脚本会自动发现新版入口文件并重新补丁；如果新版结构变化导致找不到补丁锚点，脚本会报错并保持原文件不变。

## 修改 / 补充翻译

### 人工修改

编辑 `data/zh-sections/<section>.json`，保持 key 与英文一致，并保留 `{{占位符}}` 和 HTML 标签，然后运行：

```bash
node scripts/build.mjs && node scripts/patch.mjs
```

重启 Devin 后生效。

### 批量翻译

`scripts/translate.mjs` 默认连接本地 Ollama（`http://127.0.0.1:11435`，模型 `qwen3.5-4b:latest`），将未翻译的唯一英文原文翻译为简体中文并写入 `data/auto-zh-cache.json`。常用参数：

```bash
node scripts/translate.mjs \
  --server http://127.0.0.1:11435 \
  --model qwen3.5-4b:latest \
  --batch-size 50 \
  --max-len 80 \
  --minutes 10
```

- `--max-len <n>`：只翻译长度不超过 n 的字符串
- `--section a,b`：只处理指定 section
- `--limit <n>`：本次最多新增 n 条翻译
- `--minutes <n>`：运行 n 分钟后优雅退出（会先保存当前批次缓存）
- `--dry-run`：只统计待翻译队列，不调用模型
- 缓存按英文原文去重并随时落盘，中断后重新运行会自动继续
- 自动校验 `{{占位符}}` 集合和 HTML 标签集合，不合法或失败的结果不会写入缓存

## 目录结构

```text
scripts/
  lib.mjs        校验、构建、入口发现、合并人工与自动翻译
  build.mjs      生成 build/chunk-zh-*.js 语言包
  patch.mjs      备份原文件、写入补丁与语言包、写 manifest，并调用 verify
  verify.mjs     在 Node 中动态加载验证补丁
  restore.mjs    从备份恢复英文原版
  translate.mjs  调用本地 Ollama 批量翻译并维护缓存
data/
  en-i18n.json          从 Devin 提取的英文字典（校验 key/占位符用）
  zh-sections/*.json    人工维护的各模块中文翻译
  auto-zh-cache.json    自动翻译缓存（英文原文 → 简体中文）
build/                  生成的 zh 语言包（构建产物，不纳入 Git）
```

运行时备份与清单保存在：

```text
%LOCALAPPDATA%\DevinZhPatch\
  backup\          原始入口文件备份
  manifest.json    原始/补丁文件 SHA-256、当前版本文件名、补丁元数据
```

## 注意事项与已知限制

- **仅用于个人本地化与学习**，请遵守 Devin 的许可协议与使用条款；Devin 升级可能随时改变前端结构，升级后需重新应用补丁。
- 自动翻译由本地模型生成，部分长句或专业术语可能存在不够自然的表达；欢迎直接修改 `data/zh-sections/*.json` 或覆盖 `data/auto-zh-cache.json` 中的对应条目。
- 独立的 `review` 命名空间（PR 代码审查）当前仍回退英文，尚未纳入翻译。
- 补丁依赖当前入口文件中的 `__vite__mapDeps`、locale 数组和启动语言门控结构；如果 Devin 未来重构这些代码，补丁脚本会拒绝修改并报错。
- 本项目不收集、上传任何数据，也不修改 Devin 的账号、网络或后端服务。

## 常见问题

**Q：运行补丁后界面还是英文？**
A：请确认已经完全退出 Devin（包括托盘/后台进程）再重新打开；如果刚经历过 Devin 更新，请重新运行 `node scripts/patch.mjs`。

**Q：如何彻底恢复英文原版？**
A：运行 `node scripts/restore.mjs`，脚本会校验备份哈希并恢复原始入口文件，删除新增的中文语言包和备份状态目录。

**Q：可以在其他安装路径使用吗？**
A：可以，通过 `--assets` 指定 `devin-webapp-host/assets` 目录。

**Q：这个项目是 Claude Skill 吗？**
A：不是。它是一个独立的 Node.js 项目；如果需要，可以另外添加 `SKILL.md` 将其封装为可复用的 Agent Skill。
