'use strict';

// Antigravity adapter: talks to `agy acp`, an Agent Client Protocol server
// (JSON-RPC 2.0, one message per line on stdio). Verified against agy 1.5.x:
//
//   → initialize, session/new | session/load (replays history as updates),
//     session/list, session/prompt, session/cancel (notification),
//     session/set_mode, session/set_config_option (model, thought_level)
//   ← session/update notifications: agent_message_chunk, agent_thought_chunk,
//     user_message_chunk (replay), tool_call, tool_call_update,
//     available_commands_update, current_mode_update, session_info_update, ...
//   ← session/request_permission (answered with the chosen optionId)
//
// The terminal view continues the same conversation with
// `agy --conversation <id>`.

const { spawn } = require('child_process');

const MODE_FLAGS = { 'accept-edits': 'accept-edits', auto: 'auto', plan: 'plan' };
const MODE_LABELS = { default: 'Ask', 'accept-edits': 'Accept edits', auto: 'Auto', plan: 'Plan' };

function textOf(content) {
  if (!content) return '';
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join('\n');
  if (content.type === 'text') return content.text || '';
  if (content.type === 'content') return textOf(content.content);
  if (content.type === 'diff') return `${content.path || ''}\n${content.newText || ''}`.trim();
  return '';
}

function toolSummary(u) {
  const a = u.rawInput || u.args || {};
  return String(a.CommandLine || a.command || u.title || a.Path || a.path || '').split('\n')[0];
}

class AntigravityChat {
  // opts: { command, cwd, env, sessionId, model, effort, mode, detectSince, onEvent, onExit }
  constructor(opts) {
    this.opts = opts;
    this.emit = opts.onEvent;
    this.proc = null;
    this.buf = '';
    this.nextId = 0;
    this.pending = new Map();      // our request id -> { resolve, reject }
    this.permissions = new Map();  // their request id -> true
    this.sessionId = opts.sessionId || null;
    this.ready = null;             // resolves once a session exists
    this.replaying = false;
    this.userBuf = '';
    this.textSeq = 0;
    this.lastKind = null;
    this.configOptions = [];
  }

  start() {
    const { command, cwd, env } = this.opts;
    const proc = spawn(command, ['acp'], { cwd, env, windowsHide: true, shell: /\.(cmd|bat)$/i.test(command) });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => this.read(chunk));
    let stderr = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    const finish = (code, error) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.rejectPending('Antigravity exited');
      this.opts.onExit({ code, error, stderr: stderr.trim() });
    };
    proc.on('error', (err) => finish(null, err.code === 'ENOENT'
      ? `Could not find "${command}". Install the Antigravity CLI or set "agyCommand" in config.json.`
      : err.message));
    proc.on('exit', (code) => finish(code, null));
    proc.stdin.on('error', () => {});

    this.ready = this.open().catch((err) => {
      this.emit({ type: 'notice', text: `Antigravity: ${err.message}`, error: true });
      throw err;
    });
    this.ready.catch(() => {});
  }

  async open() {
    const { cwd } = this.opts;
    const init = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const caps = (init && init.agentCapabilities) || {};

    // The terminal view may have moved on to another conversation.
    if (this.opts.detectSince && caps.sessionCapabilities && caps.sessionCapabilities.list) {
      try {
        const found = await this.request('session/list', { cwd });
        const since = this.opts.detectSince;
        const recent = (found.sessions || [])
          .map((s) => ({ id: s.sessionId, t: Date.parse(s.updatedAt || s.lastUpdated || s.updated_at || 0) || 0 }))
          .filter((s) => s.t >= since)
          .sort((a, b) => b.t - a.t);
        if (recent.length && !recent.some((s) => s.id === this.sessionId)) this.sessionId = recent[0].id;
      } catch { /* keep the tab's own id */ }
    }

    let result = null;
    if (this.sessionId && caps.loadSession) {
      this.replaying = true;
      try {
        result = await this.request('session/load', { sessionId: this.sessionId, cwd, mcpServers: [] });
      } catch (err) {
        this.emit({ type: 'notice', text: `Could not reopen the previous conversation (${err.message}); starting a new one.` });
        this.sessionId = null;
      }
      this.flushUser();
      this.replaying = false;
      if (this.historyEvents && this.historyEvents.length) this.emit({ type: 'history', events: this.historyEvents });
      this.historyEvents = null;
    }
    if (!result) {
      result = await this.request('session/new', { cwd, mcpServers: [] });
      this.sessionId = result.sessionId;
    }
    this.emit({ type: 'session', id: this.sessionId });
    this.configOptions = result.configOptions || [];

    // Saved preferences for new and reopened sessions alike.
    const { model, effort, mode } = this.opts;
    if (model && this.option('model') && this.option('model').currentValue !== model) await this.setModel(model).catch(() => {});
    if (effort && this.option('thought_level') && this.option('thought_level').currentValue !== effort) await this.setEffort(effort).catch(() => {});
    const modes = (result.modes && result.modes.availableModes) || [];
    let currentMode = (result.modes && result.modes.currentModeId) || 'default';
    if (mode && mode !== currentMode && modes.some((m) => m.id === mode)) {
      await this.setMode(mode).then(() => { currentMode = mode; }).catch(() => {});
    }
    this.emit(this.meta(modes, currentMode));
  }

  option(id) {
    return this.configOptions.find((o) => o.id === id || o.category === id) || null;
  }

  meta(modes, currentMode) {
    const modelOpt = this.option('model');
    const effortOpt = this.option('thought_level');
    const efforts = effortOpt ? effortOpt.options.map((o) => o.value) : [];
    return {
      type: 'meta',
      models: modelOpt ? modelOpt.options.map((o) => ({ value: o.value, label: o.name || o.value, description: o.description || '', efforts })) : [],
      model: modelOpt ? modelOpt.currentValue : '',
      effort: effortOpt ? effortOpt.currentValue : '',
      effortHasAuto: false,
      modes: modes.map((m) => ({ id: m.id, label: MODE_LABELS[m.id] || m.name, hint: m.description || '' })),
      mode: currentMode,
      commands: this.commands || [],
    };
  }

  // ---- JSON-RPC ------------------------------------------------------------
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

  write(obj) {
    if (!this.proc) return false;
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
    return true;
  }

  request(method, params) {
    if (!this.proc) return Promise.reject(new Error('Antigravity is not running'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  rejectPending(reason) {
    this.pending.forEach(({ reject }) => reject(new Error(reason)));
    this.pending.clear();
  }

  handle(msg) {
    if (msg.id != null && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'request failed'));
      else p.resolve(msg.result || {});
      return;
    }
    if (msg.method === 'session/update') { this.update(msg.params.update || {}); return; }
    if (msg.method === 'session/request_permission') { this.permission(msg); return; }
    // We offer no fs/terminal capabilities; refuse anything else politely.
    if (msg.id != null) this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } });
  }

  // During session/load the history arrives as updates; collect it as one batch.
  out(ev) {
    if (this.replaying) {
      if (!this.historyEvents) this.historyEvents = [];
      if (ev.type === 'text' && ev.delta != null) {
        const last = this.historyEvents[this.historyEvents.length - 1];
        if (last && last.type === 'text' && last.key === ev.key) { last.text += ev.delta; return; }
        this.historyEvents.push({ type: 'text', key: ev.key, text: ev.delta });
        return;
      }
      if (ev.type === 'tool' || ev.type === 'tool_result' || ev.type === 'user') this.historyEvents.push(ev);
      return;
    }
    this.emit(ev);
  }

  flushUser() {
    if (!this.userBuf) return;
    this.out({ type: 'user', text: this.userBuf });
    this.userBuf = '';
  }

  update(u) {
    const kind = u.sessionUpdate;
    if (kind !== 'user_message_chunk') this.flushUser();
    switch (kind) {
      case 'user_message_chunk':
        if (this.replaying) this.userBuf += textOf(u.content);
        break;
      case 'agent_message_chunk':
        if (this.lastKind !== 'agent_message_chunk') this.textSeq++;
        this.out({ type: 'text', key: `a${this.textSeq}`, delta: textOf(u.content) });
        if (!this.replaying) this.emit({ type: 'status', text: 'Writing…' });
        break;
      case 'agent_thought_chunk':
        if (!this.replaying) this.emit({ type: 'status', text: 'Thinking…' });
        break;
      case 'tool_call':
        this.out({ type: 'tool', id: u.toolCallId, name: u.name || u.kind || 'tool', summary: toolSummary(u), input: u.rawInput || u.args || {} });
        if (u.status === 'completed' || u.status === 'failed') this.toolDone(u);
        else if (!this.replaying) this.emit({ type: 'status', text: `Running ${u.title || u.name || 'tool'}…` });
        break;
      case 'tool_call_update':
        if (u.status === 'completed' || u.status === 'failed') this.toolDone(u);
        break;
      case 'available_commands_update':
        this.commands = (u.availableCommands || []).map((c) => ({
          name: c.name,
          description: c.description || '',
          hint: (c.input && c.input.hint) || '',
          aliases: [],
          kind: 'command',
        }));
        this.emit({ type: 'commands', commands: this.commands });
        break;
      case 'current_mode_update':
        this.emit({ type: 'mode', mode: u.currentModeId });
        break;
      case 'config_option_update':
        if (Array.isArray(u.configOptions)) this.configOptions = u.configOptions;
        break;
      case 'session_info_update':
        if (u.title) this.emit({ type: 'title', title: u.title });
        break;
      default:
        break;
    }
    if (kind !== 'usage_update') this.lastKind = kind;
  }

  toolDone(u) {
    const output = textOf(u.content) || (typeof u.rawOutput === 'string' ? u.rawOutput : u.rawOutput ? JSON.stringify(u.rawOutput, null, 2) : '');
    this.out({ type: 'tool_result', id: u.toolCallId, error: u.status === 'failed', output });
  }

  permission(msg) {
    const p = msg.params || {};
    const tc = p.toolCall || {};
    this.permissions.set(msg.id, true);
    const options = (p.options || []).map((o, i) => ({
      id: o.optionId,
      label: o.name || o.optionId,
      kind: /^reject/.test(o.kind) ? 'deny' : 'allow',
      primary: i === 0 && /^allow/.test(o.kind),
    }));
    this.emit({
      type: 'permission',
      requestId: msg.id,
      title: `Allow ${tc.name || tc.kind || 'this action'}?`,
      detail: toolSummary(tc),
      options,
    });
  }

  respondPermission(requestId, optionId) {
    if (!this.permissions.has(requestId)) return;
    this.permissions.delete(requestId);
    this.write({ jsonrpc: '2.0', id: requestId, result: { outcome: { outcome: 'selected', optionId } } });
  }

  cancelPermissions() {
    this.permissions.forEach((_v, id) => this.write({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } }));
    this.permissions.clear();
  }

  // ---- actions -------------------------------------------------------------
  send(text) {
    this.ready.then(() => {
      this.lastKind = null;
      return this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] });
    }).then((r) => {
      this.cancelPermissions();
      this.emit({ type: 'turn_end', stopped: r.stopReason === 'cancelled', error: null });
    }).catch((err) => {
      this.cancelPermissions();
      this.emit({ type: 'turn_end', error: err.message });
    });
    return true;
  }

  interrupt() {
    this.cancelPermissions();
    if (this.sessionId) this.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
  }

  async setConfig(configId, value) {
    const r = await this.request('session/set_config_option', { sessionId: this.sessionId, configId, value });
    if (r && Array.isArray(r.configOptions)) this.configOptions = r.configOptions;
    return r;
  }

  setModel(value) { return this.setConfig((this.option('model') || { id: 'model' }).id, value); }
  setEffort(level) { return this.setConfig((this.option('thought_level') || { id: 'thought_level' }).id, level); }
  setMode(mode) { return this.request('session/set_mode', { sessionId: this.sessionId, modeId: mode }); }

  stop() {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    this.rejectPending('Session stopped');
    try { p.stdin.end(); } catch { /* ignore */ }
    try { p.kill(); } catch { /* ignore */ }
  }
}

function terminalArgs({ sessionId, mode }) {
  const args = sessionId ? ['--conversation', sessionId] : [];
  if (MODE_FLAGS[mode]) args.push('--mode', MODE_FLAGS[mode]);
  return args;
}

module.exports = {
  id: 'antigravity',
  label: 'Antigravity',
  shortLabel: 'agy',
  configKeys: { command: 'agyCommand', model: 'agyModel', effort: 'agyEffort', mode: 'agyMode' },
  defaultCommand: 'agy',
  newSessionId: () => null, // agy assigns ids (session/new)
  Chat: AntigravityChat,
  terminalArgs,
  detectSession: null,      // done on chat start via session/list
};
