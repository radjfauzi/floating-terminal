# Floating Terminal: project state

Windows 10 2004+/11 terminal that floats always-on-top and is excluded from screen capture. Tabs of agent conversations (Claude Code, Antigravity) shown as chat or terminal, plus plain shell tabs. User docs, hotkeys, and config keys: `README.md`.

## Status (2026-12-03)

- v1.3.0 released: https://github.com/radjfauzi/floating-terminal/releases/tag/v1.3.0 (repo is **private**). It ships tabs, chat view, Antigravity and open-in-folder.
- Working: floating window, capture exclusion (verified via GDI screenshot), global toggle hotkey, tray menu, hotkey help overlay (`F1` / `?`), NSIS installer.
- Not yet tested: exclusion inside Zoom/Teams/Meet. Help overlay checked visually 2026-11-24.
- 2026-11-24: **tabs + chat view + Antigravity**. Each tab = one conversation (or a plain shell); an agent tab switches between chat and terminal on the same session. Tested in an isolated instance: Claude and Antigravity chat (streaming, tool cards, permissions, model/effort/mode), chat→terminal→chat handover both agents (history shown, agent remembers both sides), restart restores tabs and conversations, shell tab, tab hotkeys, no leftover processes after quit.
- 2026-12-03: **open in folder**. Tabs carry an optional `cwd` (`cwdOf(t)` in tabs.js; label `PowerShell · <folder>`). A folder in argv (startup or `second-instance`) opens a new plain shell tab there, always a new tab (user's choice). Tray toggle `explorerMenu` writes `HKCU\Software\Classes\Directory\{shell,Background\shell}\FloatingTerminal` with command `"<exe>" ["<appdir>"] "%V\."`; tested in an isolated instance (startup + second instance), test keys removed.
- Ideas the user declined for now: answer-style system prompt (`claude --append-system-prompt ...`), `cwd` pointing at a meeting-materials folder, minimize-to-floating-icon that tucks into the screen edge (built on 2026-11-19, then removed at the user's request).
- v1.1.0 changes: vertical window docked bottom-right, fix for the cut-off last row, fade on show/hide. v1.1.1: monochrome mode (default on, tray toggle restarts the session), fix black frame around the terminal. v1.2.0: start with Windows (tray toggle, `startWithWindows`). User config has `startupCommand: ""` (plain PowerShell; no longer read since tabs: use `terminalProfiles`) and `startWithWindows: true`. 2026-11-19: user found all-white text tiring, so monochrome default is now `false` (code + user config).

## Gotchas learned in v1.1.0

- The display runs at 125% scaling. On it, `win.setPosition()` grows the window by a pixel per call, and `setShape()` regions don't scale. Move windows with `setBounds()` and an explicit size.
- Put terminal padding on `.xterm`, not `.terminal`: the fit addon reads the parent's border-box height and subtracts only `.xterm`'s padding.
- A `transparent: true` window with `setContentProtection(true)` is still excluded from GDI capture (checked 2026-11-19).
- The PTY inherits the launcher's environment. Claude Code's PowerShell tool has `NO_COLOR=1`, so an app started from a Claude session looked monochrome while a normal launch did not. `shellEnv()` in `src/tabs.js` now sets or clears `NO_COLOR` / `FORCE_COLOR` explicitly based on `config.monochrome`.

## Design decisions

- **Terminal running the official `claude` CLI, not a custom chat app**: a subscription login may only be used by Claude Code itself. A custom chat UI would need an API key (pay-per-token).
- **Electron + xterm.js + `@lydell/node-pty`**: chosen because `@lydell/node-pty` ships N-API prebuilds for win32-x64, so no C++ build tools or Electron rebuild are needed.
- **Capture exclusion** = `win.setContentProtection(true)` (`WDA_EXCLUDEFROMCAPTURE`). It is applied before first show and re-applied on every show (`src/main.js`). Opacity uses `setOpacity`, not `transparent: true`.
- PTY lives in the main process; the renderer is sandboxed and reaches the PTY, clipboard, and window controls only through `src/preload.js` IPC.

## Tabs and handover (src/tabs.js)

- Main process owns per-tab runtimes (PTY and/or chat process). `tab:set-view` stops the current process; the renderer then mounts the other view, which starts the other process on the same session id. Never two processes on one session (Claude transcripts carry `session-owner`).
- Claude: the app picks the session id. Chat runs `--session-id <id>` (new) or `--resume <id>` (transcript exists); the terminal runs `claude --resume <id>` / `--session-id <id>` with the tab's mode/model/effort. Leaving the terminal, `detectSession` keeps the tab's id if its transcript was written since the terminal started, else takes the newest transcript in the folder (covers `/clear`).
- Antigravity: agy assigns ids (`session/new`). Terminal = `agy --conversation <id> [--mode ...]`. Back in chat, `session/list` picks a conversation updated since the terminal started if the tab's own one was not, then `session/load` replays history as `user_message_chunk` / `agent_message_chunk` / tool updates, collected into one `history` event.
- Tabs persist in `<userData>/tabs.json` (id, agent/profile, view, sessionId, mode, title).
- **Env cleanup** (`SESSION_ENV` in tabs.js): when the app is launched from inside a Claude Code session, variables like `CLAUDE_CODE_CHILD_SESSION` / `CLAUDE_CODE_SESSION_ID` are inherited and a child interactive `claude` turns **transcript saving off**, breaking handover. They are stripped for every agent/terminal process; user config vars (e.g. `CLAUDE_CODE_USE_BEDROCK`) are kept.
- Window-wide keys pass through xterm via `window.isAppKey` (renderer.js). Tab keys are `Ctrl+Shift+T/W` because Claude Code uses `Ctrl+T` in the terminal.

## Agents (src/agents/*.js)

- Adapter contract and the generic chat event list are documented at the top of `src/agents/index.js`. `chat-view.js` only knows those events.
- Antigravity (`agy acp`, ACP JSON-RPC, verified with agy 1.5.x): `initialize` → `session/new|load`; `session/prompt` (result `stopReason`); `session/cancel` (notification); `session/set_mode`; `session/set_config_option` (`model`, `thought_level`); permission = agent→client `session/request_permission`, answered `{outcome:{outcome:'selected', optionId}}`. We declare no fs/terminal client capabilities. In default mode agy writes files in the workspace without asking; shell commands ask.
- Not done: agy terminal does not get the chat's model/effort (it uses agy's own defaults); finding a new agy conversation started inside the terminal relies on `session/list` timestamps.

## Claude chat protocol (src/agents/claude.js)

- Spawns `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --disallowedTools AskUserQuestion` (same approach Orca uses). One long-lived process per conversation; ＋New kills and respawns it.
- Protocol (verified against claude 2.1.x): user turn = `{type:'user',message:{role:'user',content}}`; stop = `{type:'control_request',request:{subtype:'interrupt'}}`; permission prompts arrive as `control_request` `can_use_tool` and are answered with `control_response` `{behavior:'allow',updatedInput,updatedPermissions?}` / `{behavior:'deny',message}`. A turn ends with `type:'result'`.
- Text is rendered from `stream_event` text deltas; tool cards from full `assistant` messages; results from `user` `tool_result` blocks. Messages with `parent_tool_use_id` (sub-agents) are skipped.
- On start the app sends `control_request` `initialize`; its answer (`commands`, `models` with `supportedEffortLevels` / `supportsAutoMode`, `current_permission_mode`) feeds the chat bar and the `/` menu before the first message. `terminal_slash_commands` (Term-only commands) only arrives in each turn's `system/init`.
- Live changes: `set_model {model}`, `set_permission_mode {mode}` (incl. `auto`), `apply_flag_settings {settings:{effortLevel}}` (`null` = model default). Spawn flags `--effort` / `--permission-mode auto` also work. Typed `/model x` and `/effort x` work in headless mode and are session-only.
- Raw HTML in answers is shown as text (marked `html` renderer escapes it), matching the terminal.
- `AskUserQuestion` is disabled because the chat has no picker for it; Claude asks in plain text instead.
- History for a resumed chat is read from `~/.claude/projects/<cwd with non-alphanumerics → '-'>/<id>.jsonl` (`user` / `assistant` lines; terminal slash commands are stored as `<command-name>` tags).
- Terminal PTYs and chat processes start lazily when a tab is first shown.

## Gotchas

- **Folder argv**: `folderFromArgv` skips flags and the app folder (unpacked runs are `electron <appdir> <folder>`). The Explorer command ends in `"%V\."` so a drive root does not end in `\"`. Startup never deletes the menu keys (only the tray toggle does), so a fresh `--user-data-dir` test profile cannot remove them; it rewrites them only when `explorerMenu` is true. Menu `Icon` = the installed exe (it embeds `build/icon.png`), or `build/icon.ico` for unpacked runs (electron.exe has Electron's logo).

- **Electron binary may be missing after `npm install`** (postinstall skipped). Fix: `node node_modules\electron\install.js`.
- **Build config must keep `asarUnpack: node_modules/@lydell/**` and `npmRebuild: false`**: node-pty spawns a worker script and loads `conpty.dll` / `OpenConsole.exe`, and none of these load from inside asar.
- **Single-instance lock**: dev (`npm start`), `dist\win-unpacked`, and the installed app share one lock and one config (`%APPDATA%\floating-terminal\config.json`). Quit the running one (✕ or tray → Quit) before testing another, otherwise the launch only focuses the old window.
- **Testing beside the running app**: `electron . --user-data-dir=<dir>` gives a separate config, lock, and instance (Electron points `userData` at it). Write `<dir>\config.json` first with `startWithWindows` matching the real config: a missing file is created with defaults (`false`), and startup then deletes the real "Start with Windows" registry entry (`HKCU\...\Run\electron.app.Electron`). Add `--remote-debugging-port=9333` to inspect the page over CDP. The test window is visible on the user's screen, so keystrokes from the user can land in it during a test.
- **Screenshots cannot see the window.** To check the UI visually, toggle "hidden from share" off first (title-bar badge or `hideFromCapture: false`), then switch it back on.
- Installer is unsigned, so SmartScreen warns (More info → Run anyway).

## Release

1. Bump `version` in `package.json`.
2. `npm run dist` → `dist\FloatingTerminal-Setup-<version>.exe`.
3. Commit, push, then `gh release create v<version> dist\FloatingTerminal-Setup-<version>.exe --title "Floating Terminal v<version>" --notes "..."`.
4. Update **Status** above.
