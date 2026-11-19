'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args));

contextBridge.exposeInMainWorld('api', {
  // terminal
  start: (cols, rows, runStartup = true) => ipcRenderer.send('pty:start', { cols, rows, runStartup }),
  input: (data) => ipcRenderer.send('pty:input', data),
  resize: (cols, rows) => ipcRenderer.send('pty:resize', { cols, rows }),
  onData: (fn) => on('pty:data', fn),
  onExit: (fn) => on('pty:exit', fn),

  // clipboard / links
  copy: (text) => ipcRenderer.send('clipboard:write', text),
  paste: () => ipcRenderer.invoke('clipboard:read'),
  openExternal: (url) => ipcRenderer.send('open-external', url),

  // window
  getConfig: () => ipcRenderer.invoke('get-config'),
  requestState: () => ipcRenderer.send('get-state'),
  onState: (fn) => on('state', fn),
  onFocus: (fn) => on('focus-terminal', fn),
  onShowHelp: (fn) => on('show-help', fn),
  onRestartShell: (fn) => on('restart-shell', fn),
  hide: () => ipcRenderer.send('win:hide'),
  quit: () => ipcRenderer.send('win:quit'),
  opacity: (delta) => ipcRenderer.send('win:opacity', delta),
  toggleCapture: () => ipcRenderer.send('win:toggle-capture'),
  toggleTop: () => ipcRenderer.send('win:toggle-top'),
});
