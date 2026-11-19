'use strict';

(async () => {
  const cfg = await window.api.getConfig();

  const term = new Terminal({
    fontFamily: cfg.fontFamily,
    fontSize: cfg.fontSize,
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 10000,
    theme: {
      background: '#1a1a1a',
      foreground: '#e8e6e3',
      ...accentColors(cfg.monochrome),
    },
  });

  function accentColors(monochrome) {
    return monochrome
      ? { cursor: '#e8e6e3', selectionBackground: '#e8e6e355' }
      : { cursor: '#d97757', selectionBackground: '#d9775766' };
  }

  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, url) => window.api.openExternal(url)));

  const el = document.getElementById('terminal');
  term.open(el);
  fit.fit();

  // ---- PTY wiring ---------------------------------------------------------
  let alive = true;
  window.api.onData((data) => term.write(data));
  window.api.onExit((code) => {
    alive = false;
    term.write(`\r\n\x1b[90m[process exited with code ${code} — press Enter to start a new shell]\x1b[0m\r\n`);
  });

  term.onData((data) => {
    if (!alive) {
      if (data === '\r') {
        alive = true;
        term.clear();
        window.api.start(term.cols, term.rows, false);
      }
      return;
    }
    window.api.input(data);
  });

  term.onResize(({ cols, rows }) => window.api.resize(cols, rows));
  new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } }).observe(el);

  window.api.start(term.cols, term.rows, true);
  term.focus();

  // Tray → Monochrome: new colours only apply to a fresh session.
  window.api.onRestartShell(({ monochrome }) => {
    term.options.theme = { ...term.options.theme, ...accentColors(monochrome) };
    term.reset();
    alive = true;
    window.api.start(term.cols, term.rows, true);
    term.focus();
  });

  // ---- Clipboard ----------------------------------------------------------
  const copySelection = () => {
    const sel = term.getSelection();
    if (sel) window.api.copy(sel);
    term.clearSelection();
    return !!sel;
  };
  const pasteClipboard = async () => {
    const text = await window.api.paste();
    if (text) term.paste(text);
  };

  // ---- Help overlay -------------------------------------------------------
  const help = document.getElementById('help');
  const toggleHelp = (show = help.hidden) => {
    help.hidden = !show;
    if (!show) term.focus();
  };
  document.getElementById('btn-help').onclick = () => toggleHelp();
  document.getElementById('help-close').onclick = () => toggleHelp(false);
  help.addEventListener('click', (e) => { if (e.target === help) toggleHelp(false); });
  window.api.onShowHelp(() => toggleHelp(true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F1') { e.preventDefault(); toggleHelp(); }
    else if (e.key === 'Escape' && !help.hidden) { e.preventDefault(); toggleHelp(false); }
  });

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const key = e.key.toLowerCase();

    if (e.key === 'F1') return false; // handled by the document listener
    if (e.key === 'Escape' && !help.hidden) return false;

    // Ctrl+C copies when there is a selection, otherwise sends ^C as usual.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && key === 'c' && term.hasSelection()) {
      copySelection();
      return false;
    }
    if (e.ctrlKey && e.shiftKey && key === 'c') { copySelection(); return false; }
    if (e.ctrlKey && !e.altKey && key === 'v') {
      e.preventDefault();
      pasteClipboard();
      return false;
    }
    if (e.ctrlKey && e.shiftKey && e.key === 'ArrowUp') { window.api.opacity(0.05); return false; }
    if (e.ctrlKey && e.shiftKey && e.key === 'ArrowDown') { window.api.opacity(-0.05); return false; }
    if (e.ctrlKey && (key === '=' || key === '+')) { setFont(term.options.fontSize + 1); return false; }
    if (e.ctrlKey && key === '-') { setFont(term.options.fontSize - 1); return false; }
    if (e.ctrlKey && key === '0') { setFont(cfg.fontSize); return false; }
    return true;
  });

  // Right-click: copy if there is a selection, otherwise paste.
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!copySelection()) pasteClipboard();
  });

  function setFont(size) {
    term.options.fontSize = Math.min(32, Math.max(8, size));
    fit.fit();
  }

  window.api.onFocus(() => { fit.fit(); term.focus(); });

  // ---- Title bar ----------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  $('btn-op-up').onclick = () => window.api.opacity(0.05);
  $('btn-op-down').onclick = () => window.api.opacity(-0.05);
  $('btn-hide').onclick = () => window.api.hide();
  $('btn-quit').onclick = () => window.api.quit();
  $('btn-capture').onclick = () => window.api.toggleCapture();
  $('btn-top').onclick = () => window.api.toggleTop();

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
    b.addEventListener('mouseup', () => setTimeout(() => term.focus(), 0)));
})();
