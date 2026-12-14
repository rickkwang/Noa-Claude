# gui/ — Noa desktop app

## Verify every GUI change

Verify the rendered result before reporting, not only typecheck/build. The user works on the same machine and Electron windows steal focus, so check without a window first: `bun test`, the bridge E2E, or a headless browser on the built GUI bundle. Ask before starting or restarting Electron (Electron-based E2E included), or list what only it can show as unverified.

Once the user agrees: stop the running Electron process, and `bun run server` in `gui/` too if the change touches the server, then run `bun run desktop` in `gui/` (it serves the current source).

Bring the window forward by PID. Opening "Electron" by name can resolve to another project's demo app, because `bun run desktop` uses the stock binary. Get the PID with `pgrep -f 'gui/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'`, then run `osascript -e 'tell application "System Events" to set frontmost of (first process whose unix id is <PID>) to true'`. Don't click or type in windows that aren't Noa's.

## Borrowing from another app

用户让 GUI 某块"参照"另一个应用时，有两条边界（两次越界都被要求撤回）：

1. 只借鉴视觉度量：间距、行高、图标尺寸、字号/字体。不复刻结构、交互，也不新增功能（右键菜单、自动展开、层级引导线、工具栏重排等）。
2. 范围就是用户截图里的那几个组件，不以"保持一致"为由改相邻区域（分组标题、行缩进等）。"全部"指之前提过的几处，不是整个侧栏。

动手前列出范围；想加的结构、功能或相邻改动只在汇报里列为建议，等用户同意。除非用户点名，参照对象不是 Claude Code。

## Claude desktop app as style reference

用户对 Noa GUI 样式不满意时会说"参考 Claude Code 桌面端"。它的前端打包在 `/Applications/Claude.app/Contents/Resources/ion-dist.asar`，用 `node gui/node_modules/@electron/asar/bin/asar.js extract <asar> <dir>` 解到 scratchpad（`bunx` 在沙箱里写不了 tempdir），文案在 `i18n/en-US.json`（按 id 反查 `assets/v1/*.js` 里的组件 className）。

它的风格偏克制：行内状态用 footnote 字号的纯文字，不用强调色。会话出错（启动失败、断连）用一张浅底卡片（`rounded-card bg-alpha-1`）：一句标题、最多一句原因、右侧操作按钮。
