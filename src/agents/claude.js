'use strict';

// Claude Code adapter. Runs the official `claude` CLI headless and speaks its
// stream-json protocol (one JSON object per line on stdin/stdout); the work is
// still done by Claude Code with the user's own login.
//
//   stdin  ← {type:'user', message:{role:'user', content}}
//            {type:'control_request',  request_id, request:{subtype, ...}}
//            {type:'control_response', response:{...}}   (answer to can_use_tool)
//   stdout → system/init, stream_event (token deltas), assistant, user
//            (tool results), control_request (permission prompt),
//            control_response (answers to ours), result
//
// Everything is translated into the app's generic chat events (see
// agents/index.js) so the chat view does not depend on this protocol.
//
// Sessions: the app picks the session id. A new chat runs with
// `--session-id <id>`, a known one with `--resume <id>`; the terminal view does
// the same, which is how a conversation moves between chat and terminal.

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

const MODES = [
  { id: 'default', label: 'Ask', hint: 'Ask before edits and commands' },
  { id: 'acceptEdits', label: 'Accept edits', hint: 'Edit files without asking' },
  { id: 'plan', label: 'Plan', hint: 'Read-only: plan before changing anything' },
  { id: 'auto', label: 'Auto', hint: 'Claude decides what is safe to run' },
];
const EXTRA_MODES = [{ id: 'bypassPermissions', label: 'Bypass', hint: 'Never asks', hidden: true }];

// ---------------------------------------------------------------------------
// Transcripts (~/.claude/projects/<encoded cwd>/<session id>.jsonl)
// ---------------------------------------------------------------------------
function projectDir(cwd) {
  return path.join(PROJECTS_DIR, path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
}

function transcriptPath(cwd, id) {
  if (!id) return null;
  const direct = path.join(projectDir(cwd), `${id}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  try { // the session may have been started from another folder
    for (const dir of fs.readdirSync(PROJECTS_DIR)) {
      const p = path.join(PROJECTS_DIR, dir, `${id}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch { /* no projects dir yet */ }
  return null;
}

// After the terminal view ran `claude`: which session did it end up in? The
// tab's own session if it was written to; otherwise the newest one in this
// folder (e.g. after /clear, which starts a new session id).
function detectSession(cwd, currentId, sinceMs) {
  const own = transcriptPath(cwd, currentId);
  try {
    if (own && fs.statSync(own).mtimeMs >= sinceMs) return currentId;
    const dir = projectDir(cwd);
    let best = null;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const mtime = fs.statSync(path.join(dir, f)).mtimeMs;
      if (mtime >= sinceMs && (!best || mtime > best.mtime)) best = { id: f.slice(0, -6), mtime };
    }
    return best ? best.id : currentId;
  } catch {
    return currentId;
  }
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[image]' : '')).join('\n');
  }
  return '';
}

// Slash commands typed in the terminal are stored as tagged text.
function cleanUserText(text) {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text);
  if (name) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
    return `${name[1].trim()}${args && args[1].trim() ? ' ' + args[1].trim() : ''}`;
  }
  const out = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(text);
  if (out) return null; // shown as the assistant-side note below
  return text;
}

// Conversation history as chat events, so a resumed session shows what came before.
function readHistory(file) {
  const events = [];
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { return events; }
  let n = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (j.isSidechain || j.isMeta || !j.message) continue;
    const c = j.message.content;
    if (j.type === 'user') {
      if (typeof c === 'string') {
        const out = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(c);
        if (out) { if (out[1].trim()) events.push({ type: 'text', key: `h${n++}`, text: out[1].trim(), plain: true }); continue; }
        const t = cleanUserText(c);
        if (t && !t.startsWith('<')) events.push({ type: 'user', text: t });
      } else if (Array.isArray(c)) {
        c.forEach((b) => {
          if (b.type === 'tool_result') {
            events.push({ type: 'tool_result', id: b.tool_use_id, error: !!b.is_error, output: contentText(b.content) });
          } else if (b.type === 'text') {
            const t = cleanUserText(b.text);
            if (t && !t.startsWith('<')) events.push({ type: 'user', text: t });
          }
        });
      }
    } else if (j.type === 'assistant' && Array.isArray(c)) {
      c.forEach((b) => {
        if (b.type === 'text' && b.text) events.push({ type: 'text', key: `h${n++}`, text: b.text });
        else if (b.type === 'tool_use') events.push(toolEvent(b));
      });
    }
  }
  return events;
}

// ---------------------------------------------------------------------------
// Tool display
// ---------------------------------------------------------------------------
function base(p) { return String(p || '').split(/[\\/]/).pop(); }

function toolSummary(name, input = {}) {
  switch (name) {
    case 'Bash': case 'PowerShell': return input.command;
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': return base(input.file_path);
    case 'NotebookEdit': return base(input.notebook_path);
    case 'Glob': case 'Grep': return input.pattern;
    case 'WebFetch': return input.url;
    case 'WebSearch': return input.query;
    case 'Task': case 'Agent': return input.description;
    case 'TodoWrite': return Array.isArray(input.todos) ? `${input.todos.length} items` : '';
    default: return Object.values(input).find((x) => typeof x === 'string') || '';
  }
}

function toolEvent(block) {
  return {
    type: 'tool',
    id: block.id,
    name: block.name,
    summary: String(toolSummary(block.name, block.input) || '').split('\n')[0],
    input: block.input || {},
  };
}

function suggestionLabel(s) {
  if (s.type === 'setMode' && s.mode === 'acceptEdits') return 'Allow all edits this session';
  if (s.type === 'setMode') return `Switch to ${s.mode} mode`;
  if (s.type === 'addRules' && Array.isArray(s.rules)) {
    const r = s.rules.map((x) => x.toolName + (x.ruleContent ? `(${x.ruleContent})` : '')).join(', ');
    return `Always allow ${r}`.slice(0, 80);
  }
  if (s.type === 'addDirectories') return 'Allow this folder';
  return null;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
class ClaudeChat {
  // opts: { command, cwd, env, sessionId, model, effort, mode, onEvent, onExit }
  constructor(opts) {
    this.opts = opts;
    this.emit = opts.onEvent;
    this.proc = null;
    this.buf = '';
    this.pending = new Map();      // our control request id -> { resolve, reject }
    this.permissions = new Map();  // their request id -> can_use_tool request
    this.streamed = new Set();     // message ids whose text arrived as deltas
    this.currentMessage = null;
  }

  get sessionId() { return this.opts.sessionId; }

  start() {
    const { command, cwd, env, model, effort, mode } = this.opts;
    let sessionId = this.opts.sessionId || crypto.randomUUID();
    this.opts.sessionId = sessionId;
    const file = transcriptPath(cwd, sessionId);

    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      // Permission prompts come back to us as control_request/can_use_tool.
      '--permission-prompt-tool', 'stdio',
      // Its interactive picker has no chat UI here; Claude asks in text instead.
      '--disallowedTools', 'AskUserQuestion',
      ...(file ? ['--resume', sessionId] : ['--session-id', sessionId]),
    ];
    if (mode && mode !== 'default') args.push('--permission-mode', mode);
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);

    this.emit({ type: 'session', id: sessionId });
    if (file) {
      const history = readHistory(file);
      if (history.length) this.emit({ type: 'history', events: history });
    }

    // claude.exe (native installer) spawns directly; an npm install is a
    // claude.cmd shim, which Windows only runs through a shell.
    const proc = spawn(command, args, { cwd, env, windowsHide: true, shell: /\.(cmd|bat)$/i.test(command) });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => this.read(chunk));
    let stderr = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    const finish = (code, error) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.rejectPending('Claude Code exited');
      this.opts.onExit({ code, error, stderr: stderr.trim() });
    };
    proc.on('error', (err) => finish(null, err.code === 'ENOENT'
      ? `Could not find "${command}". Install Claude Code or set "claudeCommand" in config.json.`
      : err.message));
    proc.on('exit', (code) => finish(code, null));
    proc.stdin.on('error', () => { /* exit handler reports it */ });

    // Command list, models and starting mode for the chat bar and "/" menu.
    this.request('initialize').then((r) => this.emit(this.meta(r))).catch(() => {});
  }

  meta(r) {
    const models = (r.models || []).map((m) => ({
      value: m.value,
      label: m.displayName || m.value,
      description: m.description || '',
      resolved: m.resolvedModel,
      efforts: m.supportsEffort ? (m.supportedEffortLevels || []) : [],
      autoMode: !!m.supportsAutoMode,
    }));
    const mode = r.current_permission_mode || this.opts.mode || 'default';
    return {
      type: 'meta',
      models,
      model: this.opts.model || 'default',
      effort: this.opts.effort || '',
      modes: [...MODES, ...EXTRA_MODES],
      mode,
      commands: (r.commands || []).map((c) => ({
        name: c.name,
        description: c.description || '',
        hint: c.argumentHint || '',
        aliases: c.aliases || [],
        kind: c.builtin ? 'command' : 'skill',
      })),
    };
  }

  read(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      this.handle(msg);
    }
  }

  handle(msg) {
    // Answers to our own control requests settle the request's promise.
    if (msg.type === 'control_response') {
      const res = msg.response || {};
      const p = this.pending.get(res.request_id);
      if (p) {
        this.pending.delete(res.request_id);
        if (res.subtype === 'success') p.resolve(res.response || {});
        else p.reject(new Error(res.error || 'control request failed'));
      }
      return;
    }
    // Sub-agent traffic is summarised by its Task tool card instead.
    if (msg.parent_tool_use_id) return;

    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          this.emit({ type: 'info', model: msg.model, cwd: msg.cwd });
          if (msg.permissionMode) this.emit({ type: 'mode', mode: msg.permissionMode });
          if (msg.model) this.emit({ type: 'model_resolved', resolved: msg.model });
          if (Array.isArray(msg.terminal_slash_commands)) this.emit({ type: 'term_only', names: msg.terminal_slash_commands });
        } else if (msg.subtype === 'status' && msg.status === 'compacting') {
          this.emit({ type: 'status', text: 'Compacting conversation…' });
        }
        break;

      case 'stream_event': {
        const ev = msg.event || {};
        if (ev.type === 'message_start') this.currentMessage = ev.message && ev.message.id;
        else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
          this.streamed.add(this.currentMessage);
          this.emit({ type: 'text', key: `${this.currentMessage}:${ev.index}`, delta: ev.delta.text });
        } else if (ev.type === 'content_block_start' && ev.content_block) {
          if (ev.content_block.type === 'thinking') this.emit({ type: 'status', text: 'Thinking…' });
          else if (ev.content_block.type === 'text') this.emit({ type: 'status', text: 'Writing…' });
        }
        break;
      }

      case 'assistant': {
        const m = msg.message || {};
        (m.content || []).forEach((block, i) => {
          if (block.type === 'tool_use') {
            this.emit(toolEvent(block));
            this.emit({ type: 'status', text: `Running ${block.name}…` });
          } else if (block.type === 'text' && block.text && !this.streamed.has(m.id)) {
            // Slash-command output is synthetic text, not markdown from the model.
            this.emit({ type: 'text', key: `${m.id}:full${i}`, text: block.text, plain: m.model === '<synthetic>' });
          }
        });
        break;
      }

      case 'user': {
        const content = msg.message && msg.message.content;
        if (Array.isArray(content)) {
          content.forEach((b) => {
            if (b.type === 'tool_result') {
              this.emit({ type: 'tool_result', id: b.tool_use_id, error: !!b.is_error, output: contentText(b.content) });
            }
          });
        }
        this.emit({ type: 'status', text: 'Working…' });
        break;
      }

      case 'control_request':
        if (msg.request && msg.request.subtype === 'can_use_tool') this.permission(msg);
        break;

      case 'result':
        this.permissions.clear();
        this.emit({ type: 'turn_end', error: msg.is_error ? (msg.result || `Error: ${msg.subtype}`) : null });
        break;

      default:
        break;
    }
  }

  permission(msg) {
    const req = msg.request;
    this.permissions.set(msg.request_id, req);
    const options = [{ id: 'allow', label: 'Allow', kind: 'allow', primary: true }];
    (req.permission_suggestions || []).forEach((s, i) => {
      const label = suggestionLabel(s);
      if (label) options.push({ id: `s${i}`, label, kind: 'allow' });
    });
    options.push({ id: 'deny', label: 'Deny', kind: 'deny' });
    const detail = toolSummary(req.tool_name, req.input) || req.description || '';
    this.emit({
      type: 'permission',
      requestId: msg.request_id,
      title: `Allow ${req.display_name || req.tool_name}?`,
      detail: detail.length > 1200 ? detail.slice(0, 1200) + '…' : detail,
      options,
    });
  }

  respondPermission(requestId, optionId) {
    const req = this.permissions.get(requestId);
    if (!req) return;
    this.permissions.delete(requestId);
    let response;
    if (optionId === 'deny') {
      response = { behavior: 'deny', message: 'The user denied this action.' };
    } else {
      response = { behavior: 'allow', updatedInput: req.input || {} };
      const s = /^s(\d+)$/.exec(optionId) && (req.permission_suggestions || [])[Number(optionId.slice(1))];
      if (s) {
        response.updatedPermissions = [s];
        if (s.type === 'setMode') this.emit({ type: 'mode', mode: s.mode });
      }
    }
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  write(obj) {
    if (!this.proc) return false;
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
    return true;
  }

  // Control requests used here (verified against claude 2.1.x): initialize,
  // interrupt, set_model {model}, set_permission_mode {mode},
  // apply_flag_settings {settings:{effortLevel}} (null = model default).
  request(subtype, payload = {}) {
    if (!this.proc) return Promise.reject(new Error('Claude Code is not running'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ type: 'control_request', request_id: id, request: { subtype, ...payload } });
    });
  }

  rejectPending(reason) {
    this.pending.forEach(({ reject }) => reject(new Error(reason)));
    this.pending.clear();
  }

  send(text) {
    return this.write({ type: 'user', message: { role: 'user', content: text } });
  }

  interrupt() {
    this.permissions.clear();
    return this.request('interrupt').catch(() => {});
  }

  setModel(value) { return this.request('set_model', { model: value || 'default' }); }
  setEffort(level) { return this.request('apply_flag_settings', { settings: { effortLevel: level || null } }); }
  setMode(mode) { return this.request('set_permission_mode', { mode }); }

  stop() {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    this.rejectPending('Session stopped');
    try { p.stdin.end(); } catch { /* ignore */ }
    try { p.kill(); } catch { /* ignore */ }
  }
}

// Interactive CLI command for the terminal view, continuing the same session.
function terminalArgs({ cwd, sessionId, model, effort, mode }) {
  const args = transcriptPath(cwd, sessionId) ? ['--resume', sessionId] : ['--session-id', sessionId];
  if (mode && mode !== 'default') args.push('--permission-mode', mode);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  return args;
}

module.exports = {
  id: 'claude',
  label: 'Claude Code',
  shortLabel: 'Claude',
  configKeys: { command: 'claudeCommand', model: 'chatModel', effort: 'chatEffort', mode: 'chatPermissionMode' },
  defaultCommand: 'claude',
  newSessionId: () => crypto.randomUUID(),
  Chat: ClaudeChat,
  terminalArgs,
  detectSession,
};
