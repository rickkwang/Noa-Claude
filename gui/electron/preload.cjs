const { contextBridge, ipcRenderer, webUtils } = require('electron')

ipcRenderer.on('noa:preview-shortcut', (_event, input) => window.dispatchEvent(new KeyboardEvent('keydown', input)))

contextBridge.exposeInMainWorld('noaDesktop', {
  selectProjectDirectories: () => ipcRenderer.invoke('noa:select-project-directories'),
  selectProjectDirectory: () => ipcRenderer.invoke('noa:select-project-directory'),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  fileInfo: (path) => ipcRenderer.invoke('noa:file-info', path),
  openPath: (path) => ipcRenderer.invoke('noa:open-path', path),
  logins: (request) => ipcRenderer.invoke('noa:logins', request),
  prefs: {
    get: () => ipcRenderer.invoke('noa:desktop-prefs-get'),
    set: (patch) => ipcRenderer.invoke('noa:desktop-prefs-set', patch),
    subscribe: (listener) => {
      const receive = (_event, prefs) => listener(prefs)
      ipcRenderer.on('noa:desktop-prefs-changed', receive)
      return () => ipcRenderer.removeListener('noa:desktop-prefs-changed', receive)
    },
  },
  updates: {
    getState: () => ipcRenderer.invoke('noa:update-state'),
    checkNow: () => ipcRenderer.invoke('noa:update-check'),
    install: () => ipcRenderer.invoke('noa:update-install'),
    confirmLaunch: () => ipcRenderer.send('noa:confirm-update-launch'),
    subscribe: (listener) => {
      const receive = (_event, state) => listener(state)
      ipcRenderer.on('noa:update-state', receive)
      return () => ipcRenderer.removeListener('noa:update-state', receive)
    },
  },
  preview: {
    command: (message) => ipcRenderer.invoke('noa:preview', message),
    subscribe: (listener) => {
      const receive = (_event, state) => listener(state)
      ipcRenderer.on('noa:preview-state', receive)
      return () => ipcRenderer.removeListener('noa:preview-state', receive)
    },
    onAgentOpen: (listener) => {
      const receive = (_event, payload) => listener(payload)
      ipcRenderer.on('noa:preview-agent-open', receive)
      return () => ipcRenderer.removeListener('noa:preview-agent-open', receive)
    },
  },
  app: {
    getInfo: () => ipcRenderer.invoke('noa:app-info'),
    onNewPersonalChat: (listener) => {
      const receive = () => listener()
      ipcRenderer.on('noa:new-personal-chat', receive)
      return () => ipcRenderer.removeListener('noa:new-personal-chat', receive)
    },
    onOpenBriefings: (listener) => {
      const receive = () => listener()
      ipcRenderer.on('noa:open-briefings', receive)
      return () => ipcRenderer.removeListener('noa:open-briefings', receive)
    },
  },
  appearance: {
    zoom: {
      getState: () => ipcRenderer.invoke('noa:get-zoom'),
      set: (percent) => ipcRenderer.invoke('noa:set-zoom', percent),
      subscribe: (listener) => {
        const receive = (_event, percent) => listener(percent)
        ipcRenderer.on('noa:zoom-changed', receive)
        return () => ipcRenderer.removeListener('noa:zoom-changed', receive)
      },
    },
    // Keep in step with applySidebarTranslucency() in main.cjs.
    supportsSidebarTranslucency: process.platform === 'darwin',
    setSidebarTranslucency: (enabled, surfaceColor, theme) =>
      ipcRenderer.invoke('noa:set-sidebar-translucency', enabled, surfaceColor, theme),
    setSquareWindow: (square) => ipcRenderer.invoke('noa:set-square-window', square),
    windowControl: (action) => ipcRenderer.invoke('noa:window-control', action),
  },
  notifications: {
    configure: (settings) => ipcRenderer.invoke('noa:configure-notifications', settings),
    previewSound: (sound) => ipcRenderer.invoke('noa:preview-notification-sound', sound),
  },
})
