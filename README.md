# Devin 界面简体中文汉化补丁

为 Devin 桌面端内置的 AI 面板前端（`resources/app/out/vs/workbench/devin-webapp-host`）添加简体中文语言包，并让启动时默认使用中文。

- 汉化范围：Devin 前端 translation 命名空间全部 459 个模块、36,441 条字符串（侧边栏、会话、设置、机器人、自动化、账单、工作区、管理后台、Jira、安全、引导页等所有页面）。剩余 20 条为纯符号/数字占位内容（如 `—`、`200`、`≥`），无需翻译。
- 人工维护的模块翻译在 `data/zh-sections/*.json`，其余批量机器翻译缓存在 `data/auto-zh-cache.json`，构建时会自动合并。
- 未覆盖的字符串（如独立的 review 命名空间）自动回退为英文（Devin 自带日/葡/西/德语言包也是按 key 覆盖、回退英文的机制），不影响功能。
- Devin 的 VS Code 外壳本身就是中文（`~/.devin/argv.json` 中 `"locale": "zh-cn"`），本补丁只针对 Devin 自有的 AI 面板。

## 生效方式

补丁已写入 `E:\Devin\resources\app\out\vs\workbench\devin-webapp-host\assets`。

**完全退出 Devin 后重新打开即可生效**（包括托盘图标/后台进程；只关闭窗口可能仍驻留后台）。不需要结束其他程序。

## 目录说明

- `scripts/lib.mjs`：校验和构建逻辑。
- `scripts/build.mjs`：校验 `data/zh-sections/*.json` 并生成语言包 chunk 到 `build/`。
- `scripts/patch.mjs`：备份原始文件、写入补丁和中文语言包、写入清单，然后自动验证。
- `scripts/verify.mjs`：在 Node 中加载打补丁后的模块，验证中文语言包可加载、翻译生效、英文回退正常、启动语言已强制为 `zh`。
- `scripts/restore.mjs`：从备份恢复 Devin 原始文件并删除新增的中文语言包。
- `scripts/translate.mjs`：调用本地 Ollama 模型批量翻译剩余字符串并写入 `data/auto-zh-cache.json`（可断点续跑）。
- `data/en-i18n.json`：从 Devin 提取的英文字典（校验 key/占位符用）。
- `data/zh-sections/*.json`：人工维护的各模块中文翻译。
- `data/auto-zh-cache.json`：批量自动翻译缓存（英文原文 → 简体中文）。
- 备份与清单：`%LOCALAPPDATA%\DevinZhPatch\`（`backup\` 原始文件，`manifest.json` 哈希清单）。

## 常用命令（在本目录执行）

```bash
# 重新校验并生成语言包
node scripts/build.mjs

# 应用补丁（已打过会自动从原始备份重新应用；Devin 升级后会自动重新备份新文件并打补丁）
node scripts/patch.mjs

# 仅验证（不修改文件）
node scripts/verify.mjs

# 完整还原为英文原版
node scripts/restore.mjs
```

如果 Devin 安装目录不同，可加 `--assets "E:/Devin/resources/app/out/vs/workbench/devin-webapp-host/assets"`。

## 修改翻译

编辑 `data/zh-sections/<section>.json`，保持 key 与英文一致、保留 `{{占位符}}` 和 HTML 标签，然后运行：

```bash
node scripts/build.mjs && node scripts/patch.mjs
```

重启 Devin 后生效。

## 注意

- Devin 更新（自动更新或重装）可能覆盖这些文件；更新后重新运行 `node scripts/patch.mjs` 即可（脚本会自动识别新版文件；若文件名/补丁锚点变化会报错并保持原状，不会写坏文件）。
- 补丁强制启动语言为简体中文；在设置里手动切到其他语言后，下次重启仍会回到中文。如需恢复语言选择自由，运行 `node scripts/restore.mjs`。
- 当前 translation 命名空间的 459 个模块已全部覆盖（36,441 条）；独立的 review 命名空间仍为英文回退。
