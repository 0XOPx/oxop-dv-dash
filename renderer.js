const api = window.oxopDV
const $ = id => document.getElementById(id)
const state = { drives: [], sourceType: "drive", driveLetter: null, isoPath: null, inspection: null, report: null, running: false, jobId: null, fullscreen: true, manifestPath: null, logs: [], activeTab: "metadata", handoff: null }
const requiredNames = [".ANTIPIRACY_KEY", ".METADATA", ".STARTSEQ", "ANTIPIRACY.ODV", "ASSETS.PAK", "GAME.ODV"]

function formatBytes(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—"
  const bytes = Number(value)
  if (bytes < 1024) return `${bytes} B`
  const units = ["KB", "MB", "GB", "TB"]
  let amount = bytes
  let index = -1
  do { amount /= 1024; index++ } while (amount >= 1024 && index < units.length - 1)
  return `${amount.toFixed(amount >= 100 ? 0 : amount >= 10 ? 1 : 2)} ${units[index]}`
}

function setBadge(element, value) {
  element.textContent = value
  element.className = `status-badge ${value === "OK" || value === "READY" ? "ok" : value === "WARN" || value === "VERIFYING" ? "warn" : value === "FAIL" || value === "MISMATCH" || value === "READ ERROR" ? "fail" : "neutral"}`
}

function currentConfig() {
  const base = state.sourceType === "iso" ? { type: "iso", isoPath: state.isoPath } : { type: "drive", driveLetter: state.driveLetter }
  if (state.manifestPath) base.manifestPath = state.manifestPath
  return base
}

function addLog(entry) {
  state.logs.push(entry)
  if (state.logs.length > 1000) state.logs.shift()
  renderLogs()
}

function renderLogs() {
  const filter = $("severityFilter").value
  const visible = state.logs.filter(item => filter === "ALL" || item.severity === filter)
  $("logConsole").innerHTML = visible.map(item => `<div class="log-line"><span class="log-time">${escapeHtml(new Date(item.timestamp).toLocaleTimeString())}</span><span class="log-level ${escapeHtml(item.severity)}">${escapeHtml(item.severity)}</span><span class="log-message">${escapeHtml(item.message)}</span></div>`).join("")
  $("logConsole").scrollTop = $("logConsole").scrollHeight
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character])
}

function renderDrives(drives) {
  state.drives = drives
  const select = $("driveSelect")
  const selected = state.driveLetter
  select.innerHTML = drives.length ? drives.map(drive => `<option value="${escapeHtml(drive.driveLetter)}">${escapeHtml(drive.driveLetter)} · ${escapeHtml(drive.deviceName)}</option>`).join("") : `<option value="">No optical drives detected</option>`
  if (selected && drives.some(item => item.driveLetter === selected)) select.value = selected
  else if (!selected) state.driveLetter = drives.find(item => item.driveLetter === "E:")?.driveLetter || drives[0]?.driveLetter || null
  if (state.driveLetter) select.value = state.driveLetter
  renderTelemetry()
}

function renderTelemetry() {
  const drive = state.drives.find(item => item.driveLetter === state.driveLetter)
  const isoMode = state.sourceType === "iso"
  $("deviceName").textContent = isoMode ? "Windows mounted ISO" : drive?.deviceName || "No optical drive"
  $("mediaType").textContent = isoMode ? "ISO image" : drive?.mediaType || "Unknown"
  $("volumeLabel").textContent = isoMode ? "Mounted image" : drive?.volumeLabel || "—"
  $("filesystem").textContent = isoMode ? "Mounted filesystem" : drive?.filesystem || "—"
  $("hardwareId").textContent = drive?.deviceId || "—"
  $("readiness").textContent = isoMode ? state.isoPath ? "ISO selected" : "No ISO" : drive?.ready ? "READY" : drive?.mediaLoaded ? "MEDIA NOT MOUNTED" : "NO MEDIA"
  const total = drive?.totalBytes || 0
  const used = drive?.usedBytes || 0
  $("capacityText").textContent = total ? `${formatBytes(used)} used / ${formatBytes(total)}` : "—"
  $("capacityFill").style.width = total ? `${Math.min(100, used / total * 100)}%` : "0%"
  $("isoPathLabel").textContent = isoMode ? state.isoPath || "No ISO selected" : "Hardware availability monitored independently"
  $("ejectButton").disabled = !drive || !drive.mediaLoaded || isoMode
  $("driveSelect").disabled = isoMode || !state.drives.length
  $("footerSource").textContent = isoMode ? `SOURCE: ISO · ${state.isoPath || "NONE"}` : `SOURCE: DRIVE ${state.driveLetter || "NONE"}`
  const hardware = state.drives.find(item => item.driveLetter === "E:")
  $("hardwareLive").textContent = hardware?.mediaLoaded ? "● E: MEDIA PRESENT" : "● E: NO MEDIA"
  setBadge($("discBadge"), state.running ? "VERIFYING" : state.report ? state.report.overall === "OK" ? "READY" : state.report.overall === "WARN" ? "MISMATCH" : "READ ERROR" : drive?.ready ? "READY" : "NO DISC")
}

function renderManifest(report) {
  if (!report?.files?.length) {
    $("manifestBody").innerHTML = `<tr><td colspan="5" class="empty">Select a source and run verification.</td></tr>`
    $("manifestCount").textContent = "0 entries"
    return
  }
  $("manifestCount").textContent = `${report.files.length} entries`
  $("manifestBody").innerHTML = report.files.map(file => `<tr><td>${escapeHtml(file.name)}</td><td><span class="file-status ${escapeHtml(file.status)}">${escapeHtml(file.status)}</span></td><td>${formatBytes(file.actualSize)}</td><td>${file.expectedSize === null ? "—" : `${formatBytes(file.expectedSize)} / ${file.delta >= 0 ? "+" : ""}${formatBytes(Math.abs(file.delta))}`}</td><td class="hash-cell" title="${escapeHtml(file.sha256 || "Not calculated")}" data-hash="${escapeHtml(file.sha256 || "")}">${file.sha256 ? `${file.sha256.slice(0, 16)}…` : "—"}</td></tr>`).join("")
  $("manifestBody").querySelectorAll("[data-hash]").forEach(cell => cell.addEventListener("click", async () => {
    if (cell.dataset.hash) {
      await navigator.clipboard.writeText(cell.dataset.hash)
      addLog({ timestamp: new Date().toISOString(), severity: "OK", message: `Copied full SHA-256 for ${cell.parentElement.children[0].textContent}` })
    }
  }))
}

function flattenFields(value, prefix = "") {
  if (value === null || value === undefined) return []
  if (typeof value !== "object") return [[prefix || "value", String(value)]]
  return Object.entries(value).flatMap(([key, child]) => flattenFields(child, prefix ? `${prefix}.${key}` : key))
}

function renderInspector() {
  const data = state.report?.[state.activeTab]
  document.querySelectorAll(".tab").forEach(tab => tab.classList.toggle("active", tab.dataset.tab === state.activeTab))
  if (!data) {
    $("parsedFields").innerHTML = `<div class="empty">No ${state.activeTab === "metadata" ? ".METADATA" : ".STARTSEQ"} data found.</div>`
    $("rawPreview").textContent = "No raw preview available."
    return
  }
  const fields = flattenFields(data.fields)
  $("parsedFields").innerHTML = fields.length ? fields.map(([key, value]) => `<div class="field-row"><span>${escapeHtml(key)}</span><strong>${escapeHtml(value)}</strong></div>`).join("") : `<div class="empty">No structured fields.</div>`
  $("rawPreview").textContent = `${data.format} · ${data.truncated ? "possibly truncated" : "bounded preview"}\n\n${data.preview}`
}

function renderSummary(report) {
  $("okCount").textContent = report?.summary?.ok || 0
  $("warnCount").textContent = report?.summary?.warn || 0
  $("failCount").textContent = report?.summary?.fail || 0
  $("exportButton").disabled = !report
  $("handoffButton").disabled = !report
  setBadge($("verifyBadge"), report?.overall || "IDLE")
  renderManifest(report)
  renderInspector()
  renderTelemetry()
}

function updateProgress(data) {
  if (data.phase === "complete") {
    state.running = false
    state.report = data.report
    $("progressFill").style.width = "100%"
    $("progressPercent").textContent = "100%"
    $("progressPhase").textContent = "Verification complete"
    $("cancelButton").disabled = true
    $("startButton").disabled = false
    $("etaText").textContent = `Completed in ${(data.report.durationMs / 1000).toFixed(1)} s`
    renderSummary(state.report)
    return
  }
  if (data.phase === "tail") {
    $("tailBytes").textContent = `${formatBytes(data.bytesRead)} / ${formatBytes(data.totalBytes)}`
    $("tailSpeed").textContent = `${data.throughputMBps.toFixed(2)} MB/s`
    $("tailOffset").textContent = `0x${data.offset.toString(16).toUpperCase()}`
    $("tailElapsed").textContent = `Elapsed ${(data.elapsedMs / 1000).toFixed(1)} s`
    $("tailFill").style.width = `${Math.min(100, data.bytesRead / Math.max(1, data.totalBytes) * 100)}%`
    setBadge($("tailBadge"), "VERIFYING")
    return
  }
  const percent = data.phase === "hash" && data.fileSize ? Math.min(99, data.bytesRead / data.fileSize * 100) : data.total ? data.completed / data.total * 100 : 0
  $("progressFill").style.width = `${percent}%`
  $("progressPercent").textContent = `${Math.floor(percent)}%`
  $("progressPhase").textContent = data.phase === "hash" ? `SHA-256 · ${data.currentFile} · ${formatBytes(data.bytesRead)} / ${formatBytes(data.fileSize)}` : `${data.phase.toUpperCase()} · ${data.currentFile || ""}`
}

async function refreshDrives() {
  try {
    const drives = await api.listOpticalDrives()
    renderDrives(drives)
  } catch (error) {
    addLog({ timestamp: new Date().toISOString(), severity: "FAIL", message: `Drive scan failed: ${error.message}` })
  }
}

async function inspect() {
  try {
    const result = await api.inspectSource(currentConfig())
    state.inspection = result
    state.driveLetter = result.source.driveLetter
    addLog({ timestamp: new Date().toISOString(), severity: "OK", message: `Source root inspected: ${result.rootPath}` })
    renderTelemetry()
  } catch (error) {
    addLog({ timestamp: new Date().toISOString(), severity: "FAIL", message: error.message })
    setBadge($("discBadge"), "READ ERROR")
  }
}

async function startVerification() {
  if (state.running) return
  state.running = true
  state.report = null
  $("startButton").disabled = true
  $("cancelButton").disabled = false
  $("progressFill").style.width = "0%"
  $("progressPercent").textContent = "0%"
  $("progressPhase").textContent = "Starting verification"
  $("tailFill").style.width = "0%"
  $("tailBytes").textContent = "0 B"
  setBadge($("tailBadge"), "VERIFYING")
  renderTelemetry()
  try {
    const report = await api.startVerification(currentConfig())
    state.report = report
    renderSummary(report)
  } catch (error) {
    addLog({ timestamp: new Date().toISOString(), severity: "FAIL", message: error.message })
    setBadge($("verifyBadge"), error.message.includes("cancelled") ? "WARN" : "FAIL")
  } finally {
    state.running = false
    $("startButton").disabled = false
    $("cancelButton").disabled = true
    renderTelemetry()
  }
}

async function cancelVerification() {
  const result = await api.cancelVerification(state.jobId)
  addLog({ timestamp: new Date().toISOString(), severity: result.ok ? "WARN" : "INFO", message: result.message || "Cancellation requested" })
}

async function browseIso() {
  const file = await api.pickIsoFile()
  if (!file) return
  state.isoPath = file
  state.sourceType = "iso"
  $("sourceSelect").value = "iso"
  renderTelemetry()
  await inspect()
}

async function switchSource() {
  state.sourceType = $("sourceSelect").value
  if (state.sourceType === "iso" && !state.isoPath) {
    const file = await api.pickIsoFile()
    if (!file) {
      state.sourceType = "drive"
      $("sourceSelect").value = "drive"
      renderTelemetry()
      return
    }
    state.isoPath = file
  }
  renderTelemetry()
  await inspect()
}

async function eject() {
  try {
    const result = await api.ejectDrive(state.driveLetter)
    addLog({ timestamp: new Date().toISOString(), severity: "OK", message: result.message })
    await refreshDrives()
  } catch (error) {
    addLog({ timestamp: new Date().toISOString(), severity: "FAIL", message: error.message })
  }
}

async function openHandoff() {
  if (!state.report) return
  const warnings = state.report.overall !== "OK"
  $("overrideWarnings").checked = false
  $("overrideWarnings").disabled = !warnings
  $("modalMessage").textContent = warnings ? "Verification contains warnings or failures. Required-file failures cannot be overridden. Acknowledge warnings to create a dry-run command." : "All boot-gate checks passed. Review the resolved paths and confirm the dry-run hand-off."
  try {
    const result = await api.prepareHandoff({ report: state.report, source: state.report.source, overrideWarnings: !warnings })
    state.handoff = result
    $("handoffCommand").textContent = result.command
    $("gamePath").textContent = result.gamePath
    $("assetsPath").textContent = result.assetsPath
    $("confirmHandoffButton").disabled = false
  } catch (error) {
    $("handoffCommand").textContent = "Confirmation required"
    $("gamePath").textContent = "—"
    $("assetsPath").textContent = "—"
    $("confirmHandoffButton").disabled = true
  }
  $("modalBackdrop").classList.remove("hidden")
  $("closeModalButton").focus()
}

async function confirmHandoff() {
  try {
    const result = await api.prepareHandoff({ report: state.report, source: state.report.source, overrideWarnings: $("overrideWarnings").checked })
    state.handoff = result
    $("handoffCommand").textContent = result.command
    $("gamePath").textContent = result.gamePath
    $("assetsPath").textContent = result.assetsPath
    addLog({ timestamp: new Date().toISOString(), severity: "OK", message: `DRY-RUN: ${result.command}` })
    $("modalBackdrop").classList.add("hidden")
  } catch (error) {
    $("modalMessage").textContent = error.message
  }
}

function toggleFullscreen() {
  api.setFullscreen(!state.fullscreen).then(value => {
    state.fullscreen = value
    $("fullscreenState").textContent = value ? "FULLSCREEN" : "WINDOWED"
  }).catch(error => addLog({ timestamp: new Date().toISOString(), severity: "FAIL", message: error.message }))
}

function bindEvents() {
  $("rescanButton").addEventListener("click", refreshDrives)
  $("driveSelect").addEventListener("change", async event => {
    state.driveLetter = event.target.value
    state.sourceType = "drive"
    $("sourceSelect").value = "drive"
    renderTelemetry()
    await inspect()
  })
  $("sourceSelect").addEventListener("change", switchSource)
  $("browseIsoButton").addEventListener("click", browseIso)
  $("ejectButton").addEventListener("click", eject)
  $("startButton").addEventListener("click", startVerification)
  $("cancelButton").addEventListener("click", cancelVerification)
  $("exportButton").addEventListener("click", async () => {
    try {
      const result = await api.exportReport({ report: state.report })
      if (!result.cancelled) addLog({ timestamp: new Date().toISOString(), severity: "OK", message: `Report exported to ${result.path}` })
    } catch (error) { addLog({ timestamp: new Date().toISOString(), severity: "FAIL", message: error.message }) }
  })
  $("handoffButton").addEventListener("click", openHandoff)
  $("confirmHandoffButton").addEventListener("click", confirmHandoff)
  $("closeModalButton").addEventListener("click", () => $("modalBackdrop").classList.add("hidden"))
  $("cancelModalButton").addEventListener("click", () => $("modalBackdrop").classList.add("hidden"))
  $("quitButton").addEventListener("click", () => api.quitApp())
  $("severityFilter").addEventListener("change", renderLogs)
  $("clearLogButton").addEventListener("click", () => { state.logs = []; renderLogs() })
  $("copyLogButton").addEventListener("click", async () => {
    await navigator.clipboard.writeText(state.logs.map(item => `${item.timestamp} [${item.severity}] ${item.message}`).join("\n"))
    addLog({ timestamp: new Date().toISOString(), severity: "OK", message: "Event log copied to clipboard" })
  })
  document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => { state.activeTab = tab.dataset.tab; renderInspector() }))
  document.addEventListener("keydown", event => {
    if (event.key === "F11") { event.preventDefault(); toggleFullscreen(); return }
    if (event.key === "Escape") {
      if (!$("modalBackdrop").classList.contains("hidden")) $("modalBackdrop").classList.add("hidden")
      else toggleFullscreen()
      return
    }
    if (event.ctrlKey || event.altKey || event.metaKey || ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return
    const key = event.key.toLowerCase()
    if (key === "r") refreshDrives()
    if (key === "v") state.running ? cancelVerification() : startVerification()
    if (key === "x") cancelVerification()
    if (key === "e") eject()
  })
}

async function initialize() {
  bindEvents()
  try {
    const startup = await api.getStartupConfig()
    state.driveLetter = startup.driveLetter || null
    state.isoPath = startup.isoPath || null
    state.manifestPath = startup.manifestPath || null
    state.sourceType = state.isoPath ? "iso" : "drive"
    state.fullscreen = !startup.windowed
    $("sourceSelect").value = state.sourceType
    $("fullscreenState").textContent = state.fullscreen ? "FULLSCREEN" : "WINDOWED"
  } catch (error) {
    addLog({ timestamp: new Date().toISOString(), severity: "WARN", message: `Startup configuration unavailable: ${error.message}` })
  }
  api.onProgress(data => updateProgress(data))
  api.onLog(entry => addLog(entry))
  api.onDriveEvent(data => renderDrives(data.drives))
  setInterval(() => $("clock").textContent = new Date().toLocaleTimeString(), 1000)
  $("clock").textContent = new Date().toLocaleTimeString()
  refreshDrives().then(inspect)
  addLog({ timestamp: new Date().toISOString(), severity: "OK", message: "OXOP-DV Dashboard initialized" })
}

initialize()
