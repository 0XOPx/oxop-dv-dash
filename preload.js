const { contextBridge, ipcRenderer } = require("electron")

function subscribe(channel, callback) {
  if (typeof callback !== "function") throw new TypeError("Callback must be a function")
  const listener = (_, payload) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld("oxopDV", Object.freeze({
  getStartupConfig: () => ipcRenderer.invoke("dv:get-startup-config"),
  listOpticalDrives: () => ipcRenderer.invoke("dv:list-optical-drives"),
  inspectSource: config => ipcRenderer.invoke("dv:inspect-source", config),
  startVerification: config => ipcRenderer.invoke("dv:start-verification", config),
  cancelVerification: jobId => ipcRenderer.invoke("dv:cancel-verification", jobId),
  ejectDrive: driveLetter => ipcRenderer.invoke("dv:eject-drive", driveLetter),
  pickIsoFile: () => ipcRenderer.invoke("dv:pick-iso-file"),
  exportReport: payload => ipcRenderer.invoke("dv:export-report", payload),
  prepareHandoff: payload => ipcRenderer.invoke("dv:prepare-handoff", payload),
  setFullscreen: enabled => ipcRenderer.invoke("dv:set-fullscreen", enabled),
  quitApp: () => ipcRenderer.invoke("dv:quit-app"),
  onProgress: callback => subscribe("progress", callback),
  onLog: callback => subscribe("log", callback),
  onDriveEvent: callback => subscribe("drive-event", callback)
}))
