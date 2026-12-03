'use strict';

// Chat view for one agent tab. It draws the generic chat events produced by the
// agent adapters (see src/agents/index.js), so it works the same for every agent.
// Exposed as window.ChatView.

(() => {
  marked.setOptions({ gfm: true, breaks: false });
  // Show raw HTML in answers as text, the way the terminal does: otherwise
  // "Usage: /model <name>" loses "<name>" to the sanitizer.
  const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  marked.use({ renderer: { html: (token) => escapeHtml(typeof token === 'string' ? token : token.text) } });

  let baseFont = 13;
  const root = document.documentElement;
  const setFont = (px) => root.style.setProperty('--chat-font', `${Math.min(28, Math.max(9, px))}px`);
  const getFont = () => parseInt(getComputedStyle(root).getPropertyValue('--chat-font'), 10) || baseFont;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function option(value, label) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    return o;
  }

  class ChatView {
    // tab: { id, agent, fullLabel }, parent: element, cfg: { cwd }, command: CLI name
    constructor(tab, parent, { cfg, command }) {
      this.tab = tab;
      const frag = document.getElementById('chat-template').content.cloneNode(true);
      this.el = frag.querySelector('.chat');
      this.ref = {};
      this.el.querySelectorAll('[data-ref]').forEach((n) => { this.ref[n.dataset.ref] = n; });
      parent.appendChild(this.el);

      const r = this.ref;
      r['empty-title'].textContent = `Ask ${tab.fullLabel} anything.`;
      r['empty-cmd'].textContent = command;
      r.cwd.textContent = tab.dir || cfg.cwd || '~';
      r.prompt.placeholder = `Message ${tab.fullLabel}…  (Enter to send, Shift+Enter for a new line)`;

      this.busy = false;
      this.stopping = false;
      this.hasContent = false;
      this.textBlocks = new Map();
      this.toolCards = new Map();
      this.openPermissions = new Map(); // close callback -> primary button
      this.models = [];
      this.modes = [];
      this.mode = 'default';
      this.commands = [];
      this.termOnly = new Set();
      this.effortHasAuto = true;
      this.typedSetting = null;
      this.menuItems = [];
      this.menuIndex = 0;

      this.working = el('div', 'working');
      this.working.append(el('span', 'pulse'), el('span', 'working-text', 'Working…'));
      this.working.hidden = true;
      r.messages.appendChild(this.working);

      this.bind();
    }

    // ---- lifecycle -----------------------------------------------------------
    start() { window.api.chatStart(this.tab.id); }

    dispose() {
      this.el.remove();
    }

    focus() {
      const allow = this.pendingPrimary();
      if (allow) allow.focus(); else this.ref.prompt.focus();
    }

    // ---- rendering helpers -----------------------------------------------------
    nearBottom() {
      const m = this.ref.messages;
      return m.scrollHeight - m.scrollTop - m.clientHeight < 60;
    }

    scrollToBottom() { this.ref.messages.scrollTop = this.ref.messages.scrollHeight; }

    append(node) {
      const stick = this.nearBottom();
      this.ref.empty.hidden = true;
      this.hasContent = true;
      this.ref.messages.insertBefore(node, this.working);
      if (stick) this.scrollToBottom();
      return node;
    }

    renderMarkdown(block) {
      if (block.plain) {
        block.el.textContent = block.text;
        block.el.classList.add('plain');
        return;
      }
      block.el.innerHTML = DOMPurify.sanitize(marked.parse(block.text));
      block.el.querySelectorAll('pre').forEach((pre) => {
        const btn = el('button', 'copy-btn', 'Copy');
        btn.type = 'button';
        btn.addEventListener('click', () => {
          const code = pre.querySelector('code');
          window.api.copy(code ? code.innerText : pre.innerText);
          btn.textContent = 'Copied';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
        });
        pre.appendChild(btn);
      });
    }

    // Re-rendering markdown on every token is wasteful; batch to one per frame.
    scheduleRender(block) {
      if (!this.dirty) this.dirty = new Set();
      this.dirty.add(block);
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        const stick = this.nearBottom();
        this.dirty.forEach((b) => this.renderMarkdown(b));
        this.dirty.clear();
        if (stick) this.scrollToBottom();
      });
    }

    setWorkingText(t) { this.working.querySelector('.working-text').textContent = t; }

    setBusy(on) {
      this.busy = on;
      this.working.hidden = !on;
      if (on) this.setWorkingText('Working…');
      const send = this.ref.send;
      send.textContent = on ? '■' : '➤';
      send.title = on ? 'Stop (Esc)' : 'Send (Enter)';
      send.classList.toggle('stop', on);
      this.ref.status.className = 'dot ' + (on ? 'busy' : this.ready ? 'ready' : 'idle');
      if (!on) this.stopping = false;
    }

    addUser(text) {
      const row = el('div', 'msg user');
      row.appendChild(el('div', 'bubble', text));
      this.append(row);
    }

    addNote(text, kind = '') { this.append(el('div', 'note ' + kind, text)); }

    text(ev) {
      let b = this.textBlocks.get(ev.key);
      if (!b) {
        const row = el('div', 'msg assistant');
        const body = el('div', 'md');
        row.appendChild(body);
        this.append(row);
        b = { el: body, text: '', plain: !!ev.plain };
        this.textBlocks.set(ev.key, b);
      }
      if (ev.delta != null) b.text += ev.delta; else b.text = ev.text || '';
      this.scheduleRender(b);
    }

    tool(ev) {
      if (this.toolCards.has(ev.id)) return;
      const rootEl = el('details', 'tool running');
      const summary = el('summary');
      summary.append(el('span', 'tool-state'), el('span', 'tool-name', ev.name), el('span', 'tool-arg', ev.summary || ''));
      const body = el('div', 'tool-body');
      body.appendChild(el('pre', 'tool-input', JSON.stringify(ev.input || {}, null, 2)));
      rootEl.append(summary, body);
      this.append(rootEl);
      this.toolCards.set(ev.id, { root: rootEl, body });
    }

    toolResult(ev) {
      const card = this.toolCards.get(ev.id);
      if (!card) return;
      card.root.classList.remove('running');
      card.root.classList.add(ev.error ? 'failed' : 'done');
      let text = ev.output || '';
      if (text.length > 4000) text = text.slice(0, 4000) + `\n… (${text.length - 4000} more characters)`;
      if (text) card.body.appendChild(el('pre', 'tool-output', text));
    }

    permission(ev) {
      const card = el('div', 'permission');
      const head = el('div', 'perm-head');
      head.append(el('span', 'perm-icon', '?'), el('span', null, ev.title));
      card.appendChild(head);
      if (ev.detail) card.appendChild(el('pre', 'perm-detail', ev.detail));

      const actions = el('div', 'perm-actions');
      const close = () => actions.replaceWith(el('div', 'perm-result no', 'Cancelled'));
      let primary = null;
      ev.options.forEach((o) => {
        const b = el('button', o.primary ? 'primary' : o.kind === 'deny' ? 'danger' : null, o.label);
        b.type = 'button';
        if (o.primary) { primary = b; b.title = 'Enter'; }
        b.onclick = () => {
          window.api.chatPermission(this.tab.id, ev.requestId, o.id);
          this.openPermissions.delete(close);
          actions.replaceWith(el('div', 'perm-result ' + (o.kind === 'deny' ? 'no' : 'ok'), o.label));
          this.setWorkingText('Working…');
          this.ref.prompt.focus();
        };
        actions.appendChild(b);
      });
      if (!primary) primary = actions.querySelector('button');
      this.openPermissions.set(close, primary);
      card.appendChild(actions);
      this.append(card);
      this.scrollToBottom();
      this.setWorkingText('Waiting for your answer…');
      if (primary) primary.focus();
    }

    closePermissions() {
      this.openPermissions.forEach((_b, close) => close());
      this.openPermissions.clear();
    }

    pendingPrimary() { return [...this.openPermissions.values()].pop() || null; }

    // ---- events from the agent --------------------------------------------------
    handle(ev) {
      switch (ev.type) {
        case 'meta': this.applyMeta(ev); break;
        case 'history': this.history(ev.events || []); break;
        case 'user': this.addUser(ev.text); break;
        case 'text': this.text(ev); break;
        case 'status': if (this.busy) this.setWorkingText(ev.text); break;
        case 'tool':
          this.tool(ev);
          break;
        case 'tool_result': this.toolResult(ev); break;
        case 'permission': this.permission(ev); break;
        case 'mode': this.showMode(ev.mode); break;
        case 'model_resolved': this.syncModel(ev.resolved); break;
        case 'commands': this.commands = this.sortCommands(ev.commands); break;
        case 'term_only': this.termOnly = new Set(ev.names || []); break;
        case 'info':
          this.ready = true;
          this.ref.status.title = `${ev.model || this.tab.fullLabel} · ${ev.cwd || ''}`;
          if (!this.busy) this.ref.status.className = 'dot ready';
          break;
        case 'notice': this.addNote(ev.text, ev.error ? 'error' : ''); break;
        case 'turn_end':
          this.closePermissions();
          this.toolCards.forEach((c) => { if (c.root.classList.contains('running')) c.root.classList.replace('running', 'done'); });
          this.applyTypedSetting(!ev.error && !this.stopping && !ev.stopped);
          if (this.stopping || ev.stopped) this.addNote('Stopped.');
          else if (ev.error) this.addNote(ev.error, 'error');
          this.setBusy(false);
          break;
        case 'exit': this.exited(ev); break;
        default: break;
      }
    }

    // Earlier conversation of a resumed session. Skipped if this view already
    // shows it (e.g. the agent restarted after exiting).
    history(events) {
      if (this.hasContent || !events.length) return;
      events.forEach((e) => {
        if (e.type === 'user') this.addUser(e.text);
        else if (e.type === 'text') this.text(e);
        else if (e.type === 'tool') this.tool(e);
        else if (e.type === 'tool_result') this.toolResult(e);
      });
      this.toolCards.forEach((c) => { if (c.root.classList.contains('running')) c.root.classList.replace('running', 'done'); });
      this.append(el('div', 'history-mark', 'Continued from earlier in this conversation'));
      requestAnimationFrame(() => this.scrollToBottom());
    }

    exited({ code, error, stderr }) {
      this.closePermissions();
      this.ready = false;
      const wasBusy = this.busy;
      this.setBusy(false);
      this.ref.status.className = 'dot idle';
      if (error) this.addNote(error, 'error');
      else if (wasBusy || code) {
        const tail = stderr ? `\n${stderr.split('\n').slice(-4).join('\n')}` : '';
        this.addNote(`${this.tab.fullLabel} exited (code ${code}). Your next message continues the conversation.${tail}`, 'error');
      }
    }

    // ---- chat bar: model, effort, mode ---------------------------------------------
    currentModel() { return this.models.find((m) => m.value === this.ref.model.value) || null; }

    fillEffort(selected) {
      const m = this.currentModel();
      const sel = this.ref.effort;
      const levels = (m && m.efforts) || [];
      const opts = levels.map((l) => option(l, `effort: ${l}`));
      if (this.effortHasAuto) opts.unshift(option('', 'effort: auto'));
      sel.replaceChildren(...opts);
      sel.value = levels.includes(selected) ? selected : (this.effortHasAuto ? '' : levels[0] || '');
      sel.hidden = !levels.length;
    }

    showMode(id) {
      this.mode = id;
      const m = this.modes.find((x) => x.id === id) || { label: id, hint: '' };
      const b = this.ref.mode;
      b.textContent = m.label;
      b.className = `mode-btn mode-${id}`;
      b.title = `${m.hint} (Shift+Tab for next mode)`;
      b.hidden = !this.modes.length;
    }

    syncModel(resolved) {
      if (!resolved || !this.models.length) return;
      const cur = this.currentModel();
      if (cur && cur.resolved === resolved) return;
      const m = this.models.find((x) => x.resolved === resolved && x.value !== 'default')
        || this.models.find((x) => x.resolved === resolved);
      if (!m) return;
      this.ref.model.value = m.value;
      this.ref.model.title = `Model: ${m.description || m.label}`;
      this.fillEffort(this.ref.effort.value);
    }

    sortCommands(list) { return (list || []).slice().sort((a, b) => a.name.localeCompare(b.name)); }

    applyMeta(meta) {
      this.models = meta.models || [];
      this.modes = (meta.modes || []);
      this.effortHasAuto = meta.effortHasAuto !== false;
      if (meta.commands && meta.commands.length) this.commands = this.sortCommands(meta.commands);
      const sel = this.ref.model;
      const want = meta.model || (this.models[0] && this.models[0].value) || '';
      sel.replaceChildren(...this.models.map((m) => option(m.value, m.label)));
      if (want && !this.models.some((m) => m.value === want)) sel.appendChild(option(want, want));
      sel.value = want;
      sel.hidden = !sel.options.length;
      sel.title = `Model: ${(this.currentModel() || {}).description || want}`;
      this.fillEffort(meta.effort || '');
      this.showMode(meta.mode || 'default');
      this.ready = true;
      this.ref.status.className = 'dot ' + (this.busy ? 'busy' : 'ready');
    }

    async control(action, value, what) {
      const r = await window.api.chatControl(this.tab.id, action, value);
      // Without a running session the choice is saved for the next one.
      if (!r.ok && r.error) this.addNote(`Could not change ${what}: ${r.error}`, 'error');
      return r.ok;
    }

    cycleMode() {
      const m = this.currentModel();
      const list = this.modes.filter((x) => !x.hidden && (x.id !== 'auto' || !m || m.autoMode !== false));
      if (!list.length) return;
      const i = list.findIndex((x) => x.id === this.mode);
      const next = list[(i + 1) % list.length].id;
      this.showMode(next);
      this.control('mode', next, 'mode');
    }

    // `/model x` and `/effort x` typed by hand: mirror them in the bar once the
    // turn succeeds.
    noteTypedSetting(text) {
      const m = /^\/(model|effort)\s+(\S+)\s*$/i.exec(text);
      this.typedSetting = m ? { kind: m[1].toLowerCase(), value: m[2].toLowerCase() } : null;
    }

    applyTypedSetting(ok) {
      const t = this.typedSetting;
      this.typedSetting = null;
      if (!t || !ok) return;
      if (t.kind === 'model' && this.models.some((x) => x.value === t.value)) {
        this.ref.model.value = t.value;
        this.fillEffort(this.ref.effort.value);
      } else if (t.kind === 'effort') {
        const v = t.value === 'auto' ? '' : t.value;
        if ([...this.ref.effort.options].some((o) => o.value === v)) this.ref.effort.value = v;
      }
    }

    // ---- "/" menu ----------------------------------------------------------------
    slashQuery() {
      const p = this.ref.prompt;
      const m = /^\/(\S*)$/.exec(p.value.slice(0, p.selectionStart));
      return m ? m[1].toLowerCase() : null;
    }

    matchCommands(q) {
      if (!q) return this.commands;
      const starts = [];
      const alias = [];
      const contains = [];
      this.commands.forEach((c) => {
        const name = c.name.toLowerCase();
        if (name.startsWith(q) || name.split(':').pop().startsWith(q)) starts.push(c);
        else if ((c.aliases || []).some((a) => a.toLowerCase().startsWith(q))) alias.push(c);
        else if (name.includes(q)) contains.push(c);
      });
      return [...starts, ...alias, ...contains];
    }

    updateMenu() {
      const q = this.slashQuery();
      if (q === null || !this.commands.length) { this.closeMenu(); return; }
      const items = this.matchCommands(q).slice(0, 60);
      if (!items.length) { this.closeMenu(); return; }
      this.menuItems = items;
      this.menuIndex = Math.min(this.menuIndex, items.length - 1);
      const menu = this.ref.slash;
      menu.replaceChildren(...items.map((c, i) => {
        const row = el('div', 'slash-item' + (i === this.menuIndex ? ' active' : ''));
        row.setAttribute('role', 'option');
        const head = el('div', 'slash-head');
        head.appendChild(el('span', 'slash-name', `/${c.name}`));
        if (c.hint) head.appendChild(el('span', 'slash-arg', c.hint));
        if (this.termOnly.has(c.name)) head.appendChild(el('span', 'slash-badge', 'Term only'));
        else if (c.kind === 'skill') head.appendChild(el('span', 'slash-badge skill', 'skill'));
        row.append(head, el('div', 'slash-desc', c.description || ''));
        row.addEventListener('mousedown', (e) => { e.preventDefault(); this.menuIndex = i; this.acceptMenu(); });
        return row;
      }));
      menu.hidden = false;
      const active = menu.children[this.menuIndex];
      if (active) active.scrollIntoView({ block: 'nearest' });
    }

    closeMenu() {
      this.ref.slash.hidden = true;
      this.menuIndex = 0;
    }

    acceptMenu() {
      const c = this.menuItems[this.menuIndex];
      if (!c) return;
      const p = this.ref.prompt;
      const rest = p.value.slice(p.selectionStart).replace(/^\S*\s?/, '');
      p.value = `/${c.name} ${rest}`;
      const caret = c.name.length + 2;
      p.setSelectionRange(caret, caret);
      this.closeMenu();
      this.autosize();
      p.focus();
    }

    menuKey(e) {
      if (this.ref.slash.hidden) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const n = this.menuItems.length;
        this.menuIndex = (this.menuIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        this.updateMenu();
        return true;
      }
      if (e.key === 'Tab' && !e.shiftKey) { this.acceptMenu(); return true; }
      if (e.key === 'Escape') { this.closeMenu(); return true; }
      if (e.key === 'Enter' && !e.shiftKey) {
        // Already typed in full: let Enter send it. Otherwise complete first.
        const c = this.menuItems[this.menuIndex];
        if (c && this.ref.prompt.value.trim() === `/${c.name}`) { this.closeMenu(); return false; }
        this.acceptMenu();
        return true;
      }
      return false;
    }

    // ---- input -------------------------------------------------------------------
    send() {
      const p = this.ref.prompt;
      const text = p.value.trim();
      const allow = this.pendingPrimary();
      if (!text && allow) { allow.click(); return; }
      if (!text || this.busy) return;
      this.addUser(text);
      this.scrollToBottom();
      this.noteTypedSetting(text);
      p.value = '';
      this.autosize();
      this.setBusy(true);
      window.api.chatSend(this.tab.id, text);
    }

    stop() {
      if (!this.busy) return;
      this.stopping = true;
      this.closePermissions();
      this.setWorkingText('Stopping…');
      window.api.chatInterrupt(this.tab.id);
    }

    newChat() {
      this.closePermissions();
      window.api.newConversation(this.tab.id);
      this.textBlocks.clear();
      this.toolCards.clear();
      [...this.ref.messages.children].forEach((c) => {
        if (c !== this.ref.empty && c !== this.working) c.remove();
      });
      this.ref.empty.hidden = false;
      this.hasContent = false;
      this.ready = false;
      this.setBusy(false);
      this.start();
      this.ref.prompt.focus();
    }

    autosize() {
      const p = this.ref.prompt;
      p.style.height = 'auto';
      p.style.height = Math.min(p.scrollHeight, 180) + 'px';
    }

    bind() {
      const r = this.ref;
      r.composer.addEventListener('submit', (e) => {
        e.preventDefault();
        if (this.busy) this.stop(); else this.send();
      });
      r.prompt.addEventListener('input', () => { this.autosize(); this.updateMenu(); });
      r.prompt.addEventListener('click', () => this.updateMenu());
      r.prompt.addEventListener('blur', () => setTimeout(() => this.closeMenu(), 100));
      r.prompt.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (this.menuKey(e)) {
          e.preventDefault();
          e.stopPropagation(); // keep Esc from also stopping the agent
          return;
        }
        if (e.key === 'Tab' && e.shiftKey) {
          e.preventDefault();
          this.cycleMode();
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.send();
        }
      });
      r.new.onclick = () => this.newChat();
      r.mode.addEventListener('click', () => { this.cycleMode(); r.prompt.focus(); });
      r.model.addEventListener('change', async () => {
        const m = this.currentModel();
        r.model.title = `Model: ${(m && m.description) || r.model.value}`;
        this.fillEffort(r.effort.value);
        await this.control('model', r.model.value, 'model');
        r.prompt.focus();
      });
      r.effort.addEventListener('change', async () => {
        await this.control('effort', r.effort.value, 'effort');
        r.prompt.focus();
      });
      // Links in answers open in the default browser, never inside this window.
      r.messages.addEventListener('click', (e) => {
        const a = e.target.closest('a[href]');
        if (!a) return;
        e.preventDefault();
        window.api.openExternal(a.href);
      });
      r.model.hidden = true;
      r.effort.hidden = true;
      r.mode.hidden = true;
    }
  }

  ChatView.initFont = (cfg) => {
    baseFont = Math.max(11, Math.round((cfg.fontSize || 14) * 0.93));
    setFont(baseFont);
  };
  ChatView.fontBigger = () => setFont(getFont() + 1);
  ChatView.fontSmaller = () => setFont(getFont() - 1);
  ChatView.fontReset = () => setFont(baseFont);

  window.ChatView = ChatView;
})();
