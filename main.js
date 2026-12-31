const { app, BrowserWindow, ipcMain, dialog } = require("electron")
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const path = require("node:path")
const crypto = require("node:crypto")
const { spawn } = require("node:child_process")
const { prepareHandoff: runHandoff } = require("./handoff")

let win
let activeJob
let mountedIso
const args = parseArgs(process.argv.slice(app.isPackaged ? 1 : 2))
const requiredNames = [".ANTIPIRACY_KEY", ".METADATA", ".STARTSEQ", "ANTIPIRACY.ODV", "ASSETS.PAK", "GAME.ODV"]

function parseArgs(argv) {
  const result = { drive: null, iso: null, manifest: null, report: null, verifyOnly: false, exitAfterVerify: false, windowed: false }
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]
    if (value === "--drive" && argv[i + 1]) result.drive = normalizeDrive(argv[++i])
    else if (value === "--iso" && argv[i + 1]) result.iso = path.resolve(argv[++i])
    else if (value === "--manifest" && argv[i + 1]) result.manifest = path.resolve(argv[++i])
    else if (value === "--report" && argv[i + 1]) result.report = path.resolve(argv[++i])
    else if (value === "--verify-only") result.verifyOnly = true
    else if (value === "--exit-after-verify") result.exitAfterVerify = true
    else if (value === "--windowed") result.windowed = true
  }
  return result
}

function normalizeDrive(value) {
  const letter = String(value || "").replace(/[^a-z]/gi, "").slice(0, 1).toUpperCase()
  return letter ? letter + ":" : null
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function log(message, severity = "INFO", details = null) {
  send("log", { timestamp: new Date().toISOString(), severity, message, details })
}

function runPowerShell(script, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, "utf16le").toString("base64")
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { windowsHide: true })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error("PowerShell query timed out"))
    }, timeout)
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", chunk => stdout += chunk)
    child.stderr.on("data", chunk => stderr += chunk)
    child.on("error", error => { clearTimeout(timer); reject(error) })
    child.on("close", code => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`))
    })
  })
}

async function listOpticalDrives() {
  const script = "$ErrorActionPreference='SilentlyContinue'; $items=@(Get-CimInstance Win32_CDROMDrive | ForEach-Object { $letter=$_.Drive; $vol=$null; if($letter){$vol=Get-Volume -DriveLetter $letter.TrimEnd(':')}; [pscustomobject]@{driveLetter=$letter;deviceName=$_.Name;deviceId=$_.DeviceID;mediaLoaded=[bool]$_.MediaLoaded;mediaType=$_.MediaType;volumeLabel=if($vol){$vol.FileSystemLabel}else{''};filesystem=if($vol){$vol.FileSystem}else{''};totalBytes=if($vol){[int64]$vol.Size}else{0};freeBytes=if($vol){[int64]$vol.SizeRemaining}else{0};ready=[bool]($vol -and $vol.Size -gt 0)} }); ConvertTo-Json -InputObject $items -Compress"
  const output = await runPowerShell(script)
  let items = output ? JSON.parse(output) : []
  if (!Array.isArray(items)) items = [items]
  const drives = items.filter(item => normalizeDrive(item.driveLetter)).map(item => ({
    driveLetter: normalizeDrive(item.driveLetter),
    deviceName: item.deviceName || "Optical Drive",
    deviceId: item.deviceId || "",
    mediaLoaded: Boolean(item.mediaLoaded),
    mediaType: item.mediaType || "Unknown",
    volumeLabel: item.volumeLabel || "",
    filesystem: item.filesystem || "",
    totalBytes: Number(item.totalBytes || 0),
    freeBytes: Number(item.freeBytes || 0),
    usedBytes: Math.max(0, Number(item.totalBytes || 0) - Number(item.freeBytes || 0)),
    ready: Boolean(item.ready)
  }))
  send("drive-event", { drives, timestamp: new Date().toISOString() })
  return drives
}

async function mountIso(isoPath) {
  const resolved = path.resolve(isoPath)
  const stat = await fsp.stat(resolved)
  if (!stat.isFile()) throw new Error("ISO path is not a file")
  if (mountedIso && mountedIso.path.toLowerCase() === resolved.toLowerCase()) return mountedIso.driveLetter
  if (mountedIso) await dismountIso()
  const escaped = resolved.replace(/'/g, "''")
  const output = await runPowerShell(`$ErrorActionPreference='Stop'; $image=Mount-DiskImage -ImagePath '${escaped}' -PassThru; $letter=($image | Get-Volume | Where-Object DriveLetter | Select-Object -First 1 -ExpandProperty DriveLetter); if(-not $letter){throw 'Mounted ISO has no drive letter'}; Write-Output ($letter+':')`, 30000)
  const driveLetter = normalizeDrive(output)
  if (!driveLetter) throw new Error("Windows did not assign a drive letter to the ISO")
  mountedIso = { path: resolved, driveLetter }
  log(`Mounted ISO at ${driveLetter}`, "OK")
  return driveLetter
}

async function dismountIso() {
  if (!mountedIso) return
  const escaped = mountedIso.path.replace(/'/g, "''")
  try {
    await runPowerShell(`Dismount-DiskImage -ImagePath '${escaped}' -ErrorAction Stop`, 20000)
    log("Local ISO unmounted")
  } finally {
    mountedIso = null
  }
}

async function loadManifest(filePath) {
  if (!filePath) return { files: requiredNames.map(name => ({ name, required: true, expectedSize: null, sha256: null })) }
  const raw = await fsp.readFile(filePath, "utf8")
  if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error("Manifest exceeds the 1 MiB size cap")
  const data = JSON.parse(raw)
  if (!Array.isArray(data.files)) throw new Error("Manifest must contain a files array")
  const seen = new Set()
  const files = data.files.map(item => {
    const name = String(item.name || "").trim()
    if (!name || /[\\/]/.test(name) || name === "." || name === "..") throw new Error(`Invalid manifest filename: ${name}`)
    if (seen.has(name.toUpperCase())) throw new Error(`Duplicate manifest filename: ${name}`)
    seen.add(name.toUpperCase())
    const expectedSize = item.expectedSize === undefined ? null : Number(item.expectedSize)
    const sha256 = item.sha256 ? String(item.sha256).toLowerCase() : null
    if (expectedSize !== null && (!Number.isSafeInteger(expectedSize) || expectedSize < 0)) throw new Error(`Invalid expected size for ${name}`)
    if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`Invalid SHA-256 for ${name}`)
    return { name, required: item.required !== false, expectedSize, sha256 }
  })
  return { files }
}

function parseTextFile(buffer) {
  const preview = buffer.toString("utf8").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "�").slice(0, 12000)
  const trimmed = preview.trim()
  let fields = {}
  let format = "plain text"
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const value = JSON.parse(trimmed)
      fields = value && typeof value === "object" ? value : { value }
      format = "JSON"
    } catch {}
  }
  if (format !== "JSON") {
    let section = "default"
    const sections = {}
    for (const line of trimmed.split(/\r?\n/).slice(0, 1000)) {
      const heading = line.trim().match(/^\[([^\]]{1,100})\]$/)
      if (heading) {
        section = heading[1]
        sections[section] ||= {}
        format = "INI"
      } else {
        const pair = line.trim().match(/^([^=:]{1,120})\s*[=:]\s*(.*)$/)
        if (pair) {
          sections[section] ||= {}
          sections[section][pair[1].trim()] = pair[2].trim().slice(0, 1000)
          if (format === "plain text") format = "key=value"
        }
      }
    }
    fields = Object.keys(sections).length ? sections : { text: trimmed.slice(0, 4000) }
  }
  return { format, fields, preview, truncated: buffer.length >= 65536 }
}

function checkCancelled(job) {
  if (job.cancelled) throw Object.assign(new Error("Verification cancelled"), { code: "CANCELLED" })
}

async function hashFile(filePath, job, onBytes) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256")
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 })
    let bytes = 0
    stream.on("data", chunk => {
      if (job.cancelled) {
        stream.destroy(Object.assign(new Error("Verification cancelled"), { code: "CANCELLED" }))
        return
      }
      bytes += chunk.length
      hash.update(chunk)
      onBytes(bytes)
    })
    stream.on("error", reject)
    stream.on("end", () => resolve({ sha256: hash.digest("hex"), bytes }))
  })
}

async function readTail(filePath, job, emit) {
  const stat = await fsp.stat(filePath)
  const totalBytes = Math.min(stat.size, 8 * 1024 * 1024)
  const start = stat.size - totalBytes
  const handle = await fsp.open(filePath, "r")
  const started = Date.now()
  let bytesRead = 0
  try {
    while (bytesRead < totalBytes) {
      checkCancelled(job)
      const length = Math.min(1024 * 1024, totalBytes - bytesRead)
      const buffer = Buffer.allocUnsafe(length)
      const result = await handle.read(buffer, 0, length, start + bytesRead)
      if (result.bytesRead !== length) throw new Error("Short read during tail-sector check")
      bytesRead += result.bytesRead
      const elapsedMs = Math.max(1, Date.now() - started)
      emit({ bytesRead, totalBytes, offset: start + bytesRead, elapsedMs, throughputMBps: bytesRead / 1048576 / (elapsedMs / 1000) })
    }
    return { ok: true, bytesRead, totalBytes, startOffset: start, endOffset: start + bytesRead }
  } finally {
    await handle.close()
  }
}

async function inspectSource(config = {}) {
  const drives = await listOpticalDrives()
  let driveLetter
  let source
  if (config.type === "iso") {
    driveLetter = await mountIso(config.isoPath)
    source = { type: "iso", driveLetter, isoPath: path.resolve(config.isoPath) }
  } else {
    driveLetter = normalizeDrive(config.driveLetter) || normalizeDrive(args.drive) || drives.find(item => item.driveLetter === "E:")?.driveLetter || drives[0]?.driveLetter
    source = { type: "drive", driveLetter }
  }
  if (!driveLetter) throw new Error("No optical drive is available. Insert media or choose an ISO.")
  const rootPath = driveLetter + "\\"
  const entries = await fsp.readdir(rootPath, { withFileTypes: true })
  const rootFiles = entries.filter(entry => entry.isFile()).map(entry => entry.name)
  return { source, rootPath, rootFiles, manifest: await loadManifest(config.manifestPath || args.manifest), drive: drives.find(item => item.driveLetter === driveLetter) || null }
}

async function startVerification(config = {}) {
  if (activeJob && !activeJob.cancelled) throw new Error("A verification job is already running")
  const job = { id: crypto.randomUUID(), cancelled: false, startedAt: Date.now() }
  activeJob = job
  const report = { schemaVersion: 1, application: "OXOP-DV Dashboard 2026", jobId: job.id, startedAt: new Date().toISOString(), source: null, files: [], issues: [], metadata: null, startseq: null, tailRead: null, summary: { ok: 0, warn: 0, fail: 0 } }
  const progress = payload => send("progress", { jobId: job.id, ...payload })
  log(`Verification started (${job.id})`)
  try {
    const inspection = await inspectSource(config)
    report.source = inspection.source
    const rootMap = new Map(inspection.rootFiles.map(name => [name.toUpperCase(), name]))
    const expectedSet = new Set(inspection.manifest.files.map(item => item.name.toUpperCase()))
    for (const extra of inspection.rootFiles.filter(name => !expectedSet.has(name.toUpperCase()))) report.issues.push({ severity: "WARN", code: "UNEXPECTED_FILE", message: `Unexpected root file: ${extra}` })
    for (let index = 0; index < inspection.manifest.files.length; index++) {
      checkCancelled(job)
      const expected = inspection.manifest.files[index]
      const actualName = rootMap.get(expected.name.toUpperCase())
      const entry = { name: expected.name, required: expected.required, status: "FAIL", actualSize: null, expectedSize: expected.expectedSize, delta: null, modifiedAt: null, sha256: null, expectedSha256: expected.sha256, verification: "NOT_CHECKED" }
      if (!actualName) {
        entry.status = expected.required ? "FAIL" : "WARN"
        entry.verification = "MISSING"
        report.issues.push({ severity: entry.status, code: "MISSING_FILE", message: `Missing ${expected.name}` })
      } else {
        const filePath = path.join(inspection.rootPath, actualName)
        try {
          const stat = await fsp.stat(filePath)
          entry.actualSize = stat.size
          entry.modifiedAt = stat.mtime.toISOString()
          entry.delta = expected.expectedSize === null ? null : stat.size - expected.expectedSize
          entry.status = expected.expectedSize !== null && stat.size !== expected.expectedSize ? "FAIL" : "OK"
          if (entry.status === "FAIL") report.issues.push({ severity: "FAIL", code: "SIZE_MISMATCH", message: `${expected.name}: expected ${expected.expectedSize} bytes, found ${stat.size}` })
          if (expected.sha256 || ["ASSETS.PAK", "GAME.ODV"].includes(expected.name.toUpperCase())) {
            entry.verification = "HASHING"
            const hashed = await hashFile(filePath, job, bytesRead => progress({ phase: "hash", completed: index, total: inspection.manifest.files.length, currentFile: expected.name, bytesRead, fileSize: stat.size }))
            entry.sha256 = hashed.sha256
            entry.verification = "HASHED"
            if (expected.sha256 && hashed.sha256 !== expected.sha256) {
              entry.status = "FAIL"
              report.issues.push({ severity: "FAIL", code: "HASH_MISMATCH", message: `${expected.name}: SHA-256 mismatch` })
            }
          } else entry.verification = "SIZE_CHECKED"
          if ([".METADATA", ".STARTSEQ"].includes(expected.name)) {
            if (stat.size > 65536) {
              entry.status = entry.status === "FAIL" ? "FAIL" : "WARN"
              report.issues.push({ severity: "WARN", code: "TEXT_SIZE_CAP", message: `${expected.name} exceeds 64 KiB parse cap` })
            } else report[expected.name === ".METADATA" ? "metadata" : "startseq"] = parseTextFile(await fsp.readFile(filePath))
          }
        } catch (error) {
          entry.status = "FAIL"
          entry.verification = error.code === "CANCELLED" ? "CANCELLED" : "READ_ERROR"
          report.issues.push({ severity: "FAIL", code: error.code || "READ_ERROR", message: `${expected.name}: ${error.message}` })
          if (error.code === "CANCELLED") throw error
        }
      }
      report.files.push(entry)
      progress({ phase: "manifest", completed: index + 1, total: inspection.manifest.files.length, currentFile: expected.name })
    }
    const assets = report.files.find(file => file.name.toUpperCase() === "ASSETS.PAK")
    if (assets?.actualSize !== null && assets?.actualSize !== undefined) {
      try {
        report.tailRead = await readTail(path.join(inspection.rootPath, rootMap.get("ASSETS.PAK")), job, data => progress({ phase: "tail", ...data }))
        log(`Tail-sector read completed: ${report.tailRead.bytesRead} bytes`, "OK")
      } catch (error) {
        report.tailRead = { ok: false, error: error.message, code: error.code || "READ_ERROR" }
        report.issues.push({ severity: "FAIL", code: error.code || "TAIL_READ_ERROR", message: error.message })
      }
    }
    for (const file of report.files) report.summary[file.status.toLowerCase()]++
    for (const issue of report.issues) report.summary[issue.severity.toLowerCase()]++
    report.completedAt = new Date().toISOString()
    report.durationMs = Date.now() - job.startedAt
    report.overall = report.issues.some(issue => issue.severity === "FAIL") || report.files.some(file => file.status === "FAIL") ? "FAIL" : report.issues.length ? "WARN" : "OK"
    progress({ phase: "complete", completed: inspection.manifest.files.length, total: inspection.manifest.files.length, report })
    log(`Verification finished: ${report.overall}`, report.overall)
    return report
  } catch (error) {
    report.cancelled = error.code === "CANCELLED"
    report.error = error.message
    report.completedAt = new Date().toISOString()
    log(error.message, report.cancelled ? "WARN" : "FAIL")
    throw error
  } finally {
    if (activeJob?.id === job.id) activeJob = null
  }
}

async function ejectDrive(driveLetter) {
  const letter = normalizeDrive(driveLetter)
  if (!letter) throw new Error("Invalid drive letter")
  const script = `$ErrorActionPreference='Stop'; $shell=New-Object -ComObject Shell.Application; $item=$shell.Namespace(17).ParseName('${letter}'); if(-not $item){throw 'Drive not found'}; $item.InvokeVerb('Eject'); Write-Output 'Eject command sent'`
  const output = await runPowerShell(script)
  log(`Eject requested for ${letter}: ${output}`)
  return { ok: true, message: output }
}

async function exportReport(payload) {
  const report = payload?.report || payload
  if (!report || typeof report !== "object") throw new Error("No report is available")
  const result = await dialog.showSaveDialog(win, { title: "Export OXOP-DV verification report", defaultPath: "OXOP-DV-report.json", filters: [{ name: "JSON report", extensions: ["json"] }] })
  if (result.canceled || !result.filePath) return { cancelled: true }
  await fsp.writeFile(result.filePath, JSON.stringify(report, null, 2), "utf8")
  log(`Report exported: ${result.filePath}`, "OK")
  return { cancelled: false, path: result.filePath }
}

async function prepareHandoff(payload) {
  const report = payload?.report
  const source = payload?.source
  if (!report || !Array.isArray(report.files)) throw new Error("Run verification before preparing hand-off")
  const blockers = report.files.filter(file => file.required && file.status === "FAIL")
  if (blockers.length) throw new Error(`Required files failed verification: ${blockers.map(item => item.name).join(", ")}`)
  if (report.overall !== "OK" && !payload.overrideWarnings) throw new Error("Warnings require explicit override confirmation")
  const base = source?.type === "iso" ? source.isoPath : normalizeDrive(source?.driveLetter) + "\\"
  if (!base || base.toLowerCase() === "null:\\") throw new Error("The verified source path is unavailable")
  const gamePath = path.join(base, "GAME.ODV")
  const assetsPath = path.join(base, "ASSETS.PAK")
  const execution = await runHandoff({ game: gamePath, assets: assetsPath, dryRun: true })
  const command = `OXOP-DV-HANDOFF --game "${gamePath}" --assets "${assetsPath}" --dry-run`
  const result = { command, gamePath, assetsPath, dryRun: true, generatedAt: new Date().toISOString(), verification: report.overall, execution }
  log("Dry-run hand-off validated", "OK", result)
  return result
}

function createWindow(windowed) {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    fullscreen: !windowed,
    resizable: true,
    backgroundColor: "#070a10",
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  })
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  win.webContents.on("will-navigate", event => event.preventDefault())
  win.once("ready-to-show", () => win.show())
  win.on("closed", () => { win = null })
  win.loadFile("index.html")
}

function registerIpc() {
  ipcMain.handle("dv:get-startup-config", () => ({ driveLetter: args.drive, isoPath: args.iso, manifestPath: args.manifest, windowed: args.windowed || args.verifyOnly }))
  ipcMain.handle("dv:list-optical-drives", () => listOpticalDrives())
  ipcMain.handle("dv:inspect-source", (_, config) => inspectSource(config || {}))
  ipcMain.handle("dv:start-verification", (_, config) => startVerification(config || {}))
  ipcMain.handle("dv:cancel-verification", (_, jobId) => {
    if (activeJob && (!jobId || activeJob.id === jobId)) {
      activeJob.cancelled = true
      log("Cancellation requested", "WARN")
      return { ok: true }
    }
    return { ok: false, message: "No matching verification job" }
  })
  ipcMain.handle("dv:eject-drive", (_, letter) => ejectDrive(letter))
  ipcMain.handle("dv:pick-iso-file", async () => {
    const result = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "ISO images", extensions: ["iso", "img"] }] })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle("dv:export-report", (_, payload) => exportReport(payload))
  ipcMain.handle("dv:prepare-handoff", (_, payload) => prepareHandoff(payload))
  ipcMain.handle("dv:set-fullscreen", (_, enabled) => {
    if (win && !win.isDestroyed()) win.setFullScreen(Boolean(enabled))
    return Boolean(win && win.isFullScreen())
  })
  ipcMain.handle("dv:quit-app", () => app.quit())
}

app.whenReady().then(async () => {
  registerIpc()
  createWindow(args.windowed || args.verifyOnly)
  if (args.verifyOnly) {
    try {
      const report = await startVerification(args.iso ? { type: "iso", isoPath: args.iso, manifestPath: args.manifest } : { type: "drive", driveLetter: args.drive, manifestPath: args.manifest })
      if (args.report) await fsp.writeFile(args.report, JSON.stringify(report, null, 2), "utf8")
      if (args.exitAfterVerify) app.quit()
    } catch (error) {
      if (args.report) await fsp.writeFile(args.report, JSON.stringify({ error: error.message }, null, 2), "utf8").catch(() => {})
      if (args.exitAfterVerify) app.exit(1)
    }
  }
  setInterval(() => listOpticalDrives().catch(error => log(`Drive poll failed: ${error.message}`, "WARN")), 5000)
})

app.on("before-quit", () => {
  if (activeJob) activeJob.cancelled = true
  if (mountedIso) dismountIso().catch(() => {})
})
app.on("window-all-closed", () => app.quit())
