'use strict';

// Window shell: title bar, tab bar, and one view per tab (ChatView for agent
// tabs shown as chat, TermView for terminals). Processes live in the main
// process (src/tabs.js); this file only mounts views and routes events.

(async () => {
  const $ = (id) => document.getElementById(id);
  const cfg = await window.api.getConfig();
  TermView.setMonochrome(cfg.monochrome);
  ChatView.initFont(cfg);

  const init = await window.api.tabsInit();
  const viewsEl = $('views');
  const tabsEl = $('tabs');
  const entries = new Map(); // tab id -> { tab, view, btn }
  let order = [];
  let activeId = null;

  const viewKind = (tab) => (tab.kind === 'shell' ? 'terminal' : tab.view);
  const active = () => entries.get(activeId) || null;

  // ---- views ------------------------------------------------------------------
  function mount(entry) {
    const { tab } = entry;
    if (viewKind(tab) === 'chat') {
      entry.view = new ChatView(tab, viewsEl, { cfg, command: tab.agent === 'antigravity' ? 'agy acp' : 'claude' });
      entry.view.start();
    } else {
      entry.view = new TermView(tab, viewsEl, { cfg });
    }
  }

  function unmount(entry) {
    if (entry.view) entry.view.dispose();
    entry.view = null;
  }

  function focusCurrent() {
    const e = active();
    if (e && e.view) e.view.focus();
  }

  function activate(id) {
    const entry = entries.get(id);
    if (!entry) return;
    activeId = id;
    entries.forEach((e) => {
      if (e.view) e.view.el.hidden = e !== entry;
      e.btn.classList.toggle('active', e === entry);
      e.btn.setAttribute('aria-selected', e === entry ? 'true' : 'false');
    });
    if (!entry.view) mount(entry);
    entry.view.el.hidden = false;
    if (entry.view instanceof TermView && !entry.view.started) entry.view.start();
    entry.btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateSwitch();
    window.api.activateTab(id);
    requestAnimationFrame(focusCurrent);
    $('no-tabs').hidden = true;
  }

  // Same conversation, other view: main stops one process, the new view starts
  // the other on the same session id.
  async function setView(id, view) {
    const entry = entries.get(id);
    if (!entry || entry.tab.kind !== 'agent' || entry.tab.view === view || entry.switching) return;
    entry.switching = true;
    try {
      const tab = await window.api.setTabView(id, view);
      unmount(entry);
      entry.tab = tab;
      renderTabButton(entry);
      if (activeId === id) activate(id); else mount(entry);
    } finally {
      entry.switching = false;
    }
  }

  const toggleView = () => {
    const e = active();
    if (e && e.tab.kind === 'agent') setView(e.tab.id, e.tab.view === 'chat' ? 'terminal' : 'chat');
  };

  function updateSwitch() {
    const e = active();
    const sw = $('view-switch');
    sw.hidden = !e || e.tab.kind !== 'agent';
    if (!e) return;
    $('view-chat').classList.toggle('active', viewKind(e.tab) === 'chat');
    $('view-term').classList.toggle('active', viewKind(e.tab) === 'terminal');
  }

  // ---- tab bar ------------------------------------------------------------------
  function renderTabButton(entry) {
    const { tab, btn } = entry;
    const isChat = viewKind(tab) === 'chat';
    btn.querySelector('.tab-icon').textContent = isChat ? '💬' : '▸';
    btn.querySelector('.tab-label').textContent = tab.label;
    const where = tab.kind === 'agent' ? (isChat ? 'chat' : 'terminal') : 'terminal';
    btn.title = [tab.fullLabel + ` (${where})`, tab.dir, tab.sessionTitle].filter(Boolean).join('\n');
    btn.classList.toggle('agent', tab.kind === 'agent');
  }

  function addEntry(tab, index = order.length) {
    const btn = document.createElement('div');
    btn.className = 'tab';
    btn.setAttribute('role', 'tab');
    btn.innerHTML = '<span class="tab-icon"></span><span class="tab-label"></span><button class="tab-close" title="Close tab (Ctrl+Shift+W)">×</button>';
    const entry = { tab, view: null, btn };
    entries.set(tab.id, entry);
    order.splice(index, 0, tab.id);
    btn.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(tab.id); }
    });
    btn.addEventListener('click', (e) => {
      if (e.target.classList.contains('tab-close')) closeTab(tab.id);
      else activate(tab.id);
    });
    btn.addEventListener('dblclick', (e) => {
      if (!e.target.classList.contains('tab-close') && entry.tab.kind === 'agent') toggleView();
    });
    tabsEl.insertBefore(btn, tabsEl.children[index] || null);
    renderTabButton(entry);
    return entry;
  }

  function closeTab(id) {
    const entry = entries.get(id);
    if (!entry) return;
    const i = order.indexOf(id);
    window.api.closeTab(id);
    unmount(entry);
    entry.btn.remove();
    entries.delete(id);
    order.splice(i, 1);
    if (activeId === id) {
      activeId = null;
      const next = order[i] || order[i - 1];
      if (next) activate(next);
      else { updateSwitch(); $('no-tabs').hidden = false; }
    }
  }

  async function newTab(spec) {
    hideMenu();
    const tab = await window.api.newTab(spec);
    addEntry(tab);
    activate(tab.id);
  }

  function cycleTab(step) {
    if (!order.length) return;
    const i = order.indexOf(activeId);
    activate(order[(i + step + order.length) % order.length]);
  }

  // ---- "+" menu -------------------------------------------------------------------
  const menu = $('new-menu');
  const menuSpecs = [
    { head: 'Chat' },
    ...init.agents.map((a) => ({ label: `💬  ${a.label}`, spec: { agent: a.id, view: 'chat' } })),
    { head: 'Terminal' },
    ...init.agents.map((a) => ({ label: `▸  ${a.label}`, spec: { agent: a.id, view: 'terminal' } })),
    ...init.profiles.map((p) => ({ label: `▸  ${p.name}`, spec: { profile: p.name } })),
  ];
  menu.replaceChildren(...menuSpecs.map((m) => {
    if (m.head) {
      const h = document.createElement('div');
      h.className = 'menu-head';
      h.textContent = m.head;
      return h;
    }
    const b = document.createElement('button');
    b.className = 'menu-item';
    b.setAttribute('role', 'menuitem');
    b.textContent = m.label;
    b.addEventListener('click', () => newTab(m.spec));
    return b;
  }));
  const menuButtons = () => [...menu.querySelectorAll('.menu-item')];

  function showMenu() {
    const r = $('tab-new').getBoundingClientRect();
    menu.style.top = `${r.bottom + 2}px`;
    menu.style.right = `${Math.max(4, window.innerWidth - r.right)}px`;
    menu.hidden = false;
    menuButtons()[0].focus();
  }
  function hideMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    focusCurrent();
  }
  $('tab-new').addEventListener('click', () => (menu.hidden ? showMenu() : hideMenu()));
  menu.addEventListener('keydown', (e) => {
    const items = menuButtons();
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenu(); }
  });
  document.addEventListener('mousedown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== $('tab-new')) hideMenu();
  });

  // ---- events from main ----------------------------------------------------------
  window.api.onPtyData((tabId, data) => {
    const e = entries.get(tabId);
    if (e && e.view instanceof TermView) e.view.data(data);
  });
  window.api.onPtyExit((tabId, code) => {
    const e = entries.get(tabId);
    if (e && e.view instanceof TermView) e.view.exited(code);
  });
  window.api.onPtyRestart((tabId) => {
    const e = entries.get(tabId);
    if (e && e.view instanceof TermView) { e.view.applyTheme(); e.view.restart(); }
  });
  window.api.onTerminalTheme(({ monochrome }) => {
    TermView.setMonochrome(monochrome);
    entries.forEach((e) => { if (e.view instanceof TermView) e.view.applyTheme(); });
  });
  window.api.onChatEvent((tabId, ev) => {
    const e = entries.get(tabId);
    if (e && e.view instanceof ChatView) e.view.handle(ev);
  });
  window.api.onTabAdded((tab) => {
    addEntry(tab);
    activate(tab.id);
  });
  window.api.onTabChanged((tab) => {
    const e = entries.get(tab.id);
    if (!e) return;
    e.tab = { ...e.tab, ...tab };
    if (e.view) e.view.tab = e.tab;
    renderTabButton(e);
  });
  window.api.onToggleView(toggleView);

  // ---- help overlay -----------------------------------------------------------------
  const help = $('help');
  const toggleHelp = (show = help.hidden) => {
    help.hidden = !show;
    if (!show) focusCurrent();
  };
  $('btn-help').onclick = () => toggleHelp();
  $('help-close').onclick = () => toggleHelp(false);
  help.addEventListener('click', (e) => { if (e.target === help) toggleHelp(false); });
  window.api.onShowHelp(() => toggleHelp(true));

  // ---- keys ---------------------------------------------------------------------------
  // Window-wide keys. Terminals pass these through (TermView.key asks isAppKey)
  // so they reach the document listener below.
  window.isAppKey = (e) => {
    const k = e.key;
    if (k === 'F1' || (k === 'Escape' && !help.hidden)) return true;
    if (!e.ctrlKey) return false;
    if (k === '`' || k === 'Tab') return true;
    if (e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) return true;
    if (e.shiftKey && /^[tw]$/i.test(k)) return true;
    if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(k)) return true;
    return false;
  };

  document.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    const cur = active();
    const chat = cur && cur.view instanceof ChatView ? cur.view : null;
    if (e.key === 'F1') { e.preventDefault(); toggleHelp(); }
    else if (e.key === 'Escape' && !help.hidden) { e.preventDefault(); toggleHelp(false); }
    else if (e.ctrlKey && e.key === '`') { e.preventDefault(); toggleView(); }
    else if (e.ctrlKey && e.shiftKey && e.key === 'ArrowUp') { e.preventDefault(); window.api.opacity(0.05); }
    else if (e.ctrlKey && e.shiftKey && e.key === 'ArrowDown') { e.preventDefault(); window.api.opacity(-0.05); }
    else if (e.ctrlKey && e.shiftKey && key === 't') { e.preventDefault(); showMenu(); }
    else if (e.ctrlKey && e.shiftKey && key === 'w') { e.preventDefault(); if (activeId) closeTab(activeId); }
    else if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
    else if (e.ctrlKey && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const id = order[Math.min(order.length, Number(e.key)) - 1];
      if (id) activate(id);
    }
    else if (!chat) { /* terminal keys are handled by xterm */ }
    else if (e.key === 'Escape' && chat.busy) { e.preventDefault(); chat.stop(); }
    else if (e.ctrlKey && key === 'n') { e.preventDefault(); chat.newChat(); }
    else if (e.ctrlKey && (key === '=' || key === '+')) { e.preventDefault(); ChatView.fontBigger(); }
    else if (e.ctrlKey && key === '-') { e.preventDefault(); ChatView.fontSmaller(); }
    else if (e.ctrlKey && key === '0') { e.preventDefault(); ChatView.fontReset(); }
  });

  window.api.onFocus(focusCurrent);

  // ---- title bar ------------------------------------------------------------------------
  $('btn-op-up').onclick = () => window.api.opacity(0.05);
  $('btn-op-down').onclick = () => window.api.opacity(-0.05);
  $('btn-hide').onclick = () => window.api.hide();
  $('btn-quit').onclick = () => window.api.quit();
  $('btn-capture').onclick = () => window.api.toggleCapture();
  $('btn-top').onclick = () => window.api.toggleTop();
  $('view-chat').onclick = () => { const e = active(); if (e) setView(e.tab.id, 'chat'); };
  $('view-term').onclick = () => { const e = active(); if (e) setView(e.tab.id, 'terminal'); };

  window.api.onState((s) => {
    $('opacity').textContent = `${Math.round(s.opacity * 100)}%`;
    const cap = $('btn-capture');
    cap.textContent = s.hideFromCapture ? '● hidden' : '○ VISIBLE';
    cap.title = s.hideFromCapture
      ? 'Hidden from screen share (click to make visible)'
      : 'VISIBLE in screen share (click to hide)';
    cap.className = 'badge ' + (s.hideFromCapture ? 'on' : 'off-state');
    $('btn-top').classList.toggle('off', !s.alwaysOnTop);
    const pretty = s.shortcut.replace(/CommandOrControl|CmdOrCtrl/g, 'Ctrl');
    $('btn-hide').title = `Hide (${pretty} brings it back)`;
    $('help-shortcut').textContent = pretty;
  });
  window.api.requestState();

  document.querySelectorAll('#titlebar button').forEach((b) =>
    b.addEventListener('mouseup', () => setTimeout(focusCurrent, 0)));

  // ---- start ------------------------------------------------------------------------------
  const empty = document.createElement('div');
  empty.id = 'no-tabs';
  empty.innerHTML = '<div class="empty-mark">▸</div><div>No tabs open.</div><div class="muted-text">Press <kbd>Ctrl+Shift+T</kbd> or ＋ to open one.</div>';
  empty.hidden = true;
  viewsEl.appendChild(empty);

  init.tabs.forEach((t) => addEntry(t));
  if (init.active && entries.has(init.active)) activate(init.active);
  else if (order.length) activate(order[0]);
  else { updateSwitch(); empty.hidden = false; }
})();
