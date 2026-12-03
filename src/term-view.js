'use strict';

// Terminal view for one tab: an xterm.js terminal wired to the tab's PTY in the
// main process. Exposed as window.TermView.

(() => {
  let monochrome = false;
  const accentColors = (mono) => (mono
    ? { cursor: '#e8e6e3', selectionBackground: '#e8e6e355' }
    : { cursor: '#d97757', selectionBackground: '#d9775766' });

  class TermView {
    // tab: { id, kind }, parent: element, cfg: { fontFamily, fontSize, monochrome }
    constructor(tab, parent, { cfg }) {
      this.tab = tab;
      this.cfg = cfg;
      this.el = document.createElement('section');
      this.el.className = 'view terminal';
      parent.appendChild(this.el);

      const term = new Terminal({
        fontFamily: cfg.fontFamily,
        fontSize: cfg.fontSize,
        cursorBlink: true,
        allowProposedApi: true,
        scrollback: 10000,
        theme: { background: '#1a1a1a', foreground: '#e8e6e3', ...accentColors(monochrome) },
      });
      this.term = term;
      this.fit = new FitAddon.FitAddon();
      term.loadAddon(this.fit);
      term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, url) => window.api.openExternal(url)));
      term.open(this.el);

      this.alive = false;
      this.started = false;

      term.onData((data) => {
        if (!this.alive) {
          if (data === '\r' && this.started) this.restart();
          return;
        }
        window.api.ptyInput(tab.id, data);
      });
      term.onResize(({ cols, rows }) => window.api.ptyResize(tab.id, cols, rows));
      this.resizeObserver = new ResizeObserver(() => this.refit());
      this.resizeObserver.observe(this.el);

      term.attachCustomKeyEventHandler((e) => this.key(e));
      // Right-click: copy if there is a selection, otherwise paste.
      this.el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!this.copySelection()) this.paste();
      });
    }

    refit() {
      if (!this.el.isConnected || this.el.offsetParent === null) return;
      try { this.fit.fit(); } catch { /* not laid out yet */ }
    }

    // Starts the PTY the first time the view is visible (xterm can only
    // measure itself then).
    start() {
      this.refit();
      this.started = true;
      this.alive = true;
      window.api.ptyStart(this.tab.id, this.term.cols, this.term.rows);
    }

    restart() {
      this.term.reset();
      this.start();
    }

    data(d) { this.term.write(d); }

    exited(code) {
      this.alive = false;
      this.term.write(`\r\n\x1b[90m[process exited with code ${code} — press Enter to start again]\x1b[0m\r\n`);
    }

    focus() { this.refit(); this.term.focus(); }

    dispose() {
      this.resizeObserver.disconnect();
      this.term.dispose();
      this.el.remove();
    }

    copySelection() {
      const sel = this.term.getSelection();
      if (sel) window.api.copy(sel);
      this.term.clearSelection();
      return !!sel;
    }

    async paste() {
      const text = await window.api.paste();
      if (text) this.term.paste(text);
    }

    setFont(size) {
      this.term.options.fontSize = Math.min(32, Math.max(8, size));
      this.refit();
    }

    // Returns false for keys xterm must not handle; window-wide keys bubble on
    // to the document listener in renderer.js.
    key(e) {
      if (e.type !== 'keydown') return true;
      const key = e.key.toLowerCase();
      if (window.isAppKey && window.isAppKey(e)) return false;
      // Ctrl+C copies when there is a selection, otherwise sends ^C as usual.
      if (e.ctrlKey && !e.shiftKey && !e.altKey && key === 'c' && this.term.hasSelection()) {
        this.copySelection();
        return false;
      }
      if (e.ctrlKey && e.shiftKey && key === 'c') { this.copySelection(); return false; }
      if (e.ctrlKey && !e.altKey && key === 'v') {
        e.preventDefault();
        this.paste();
        return false;
      }
      if (e.ctrlKey && (key === '=' || key === '+')) { this.setFont(this.term.options.fontSize + 1); return false; }
      if (e.ctrlKey && key === '-') { this.setFont(this.term.options.fontSize - 1); return false; }
      if (e.ctrlKey && key === '0') { this.setFont(this.cfg.fontSize); return false; }
      return true;
    }

    applyTheme() {
      this.term.options.theme = { ...this.term.options.theme, ...accentColors(monochrome) };
    }
  }

  TermView.setMonochrome = (on) => { monochrome = !!on; };

  window.TermView = TermView;
})();
