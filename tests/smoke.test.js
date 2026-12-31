const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { spawnSync } = require("node:child_process")
const { prepareHandoff } = require("../handoff")

const root = path.resolve(__dirname, "..")
const sourceFiles = ["main.js", "preload.js", "renderer.js", "handoff.js"]

test("all application JavaScript parses", () => {
  for (const file of sourceFiles) {
    const result = spawnSync(process.execPath, ["--check", path.join(root, file)], { encoding: "utf8" })
    assert.equal(result.status, 0, `${file} failed syntax validation:\n${result.stderr}`)
  }
})

test("package metadata and build configuration are valid", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
  assert.equal(pkg.main, "main.js")
  assert.equal(pkg.bin["OXOP-DV-HANDOFF"], "handoff.js")
  assert.equal(typeof pkg.scripts.start, "string")
  assert.equal(typeof pkg.scripts.test, "string")
  assert.ok(pkg.build.files.includes("handoff.js"))
  assert.ok(pkg.build.win.target.some(target => target === "nsis"))
})

test("all runtime entry files exist", () => {
  for (const file of [...sourceFiles, "index.html", "styles.css", "README.md"]) {
    assert.ok(fs.statSync(path.join(root, file)).isFile(), `Missing ${file}`)
  }
})

test("renderer element references exist in the HTML", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8")
  const renderer = fs.readFileSync(path.join(root, "renderer.js"), "utf8")
  const ids = new Set([...html.matchAll(/\\bid=["']([^"']+)["']/g)].map(match => match[1]))
  const references = [...renderer.matchAll(/\\$\\(["']([^"']+)["']\\)/g)].map(match => match[1])
  const missing = [...new Set(references.filter(id => !ids.has(id)))]
  assert.deepEqual(missing, [], `Renderer references missing HTML IDs: ${missing.join(", ")}`)
})

test("Electron renderer isolation remains enabled", () => {
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8")
  assert.match(main, /contextIsolation:\\s*true/)
  assert.match(main, /nodeIntegration:\\s*false/)
  assert.match(main, /sandbox:\\s*true/)
})

test("handoff validates both files and returns SHA-256 without launching anything", async () => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "oxop-handoff-"))
  try {
    const gamePath = path.join(directory, "GAME.ODV")
    const assetsPath = path.join(directory, "ASSETS.PAK")
    await fsp.writeFile(gamePath, "game-data")
    await fsp.writeFile(assetsPath, "asset-data")
    const result = await prepareHandoff({ game: gamePath, assets: assetsPath, dryRun: true })
    assert.equal(result.status, "PREPARED")
    assert.equal(result.dryRun, true)
    assert.equal(result.emulatorLaunched, false)
    assert.equal(result.sourceModified, false)
    assert.equal(result.game.size, 9)
    assert.equal(result.assets.size, 10)
    assert.match(result.game.sha256, /^[a-f0-9]{64}$/)
    assert.match(result.assets.sha256, /^[a-f0-9]{64}$/)
    assert.deepEqual(result.executedActions, [])
  } finally {
    await fsp.rm(directory, { recursive: true, force: true })
  }
})

test("handoff refuses to run without dry-run mode", async () => {
  await assert.rejects(prepareHandoff({ game: "GAME.ODV", assets: "ASSETS.PAK" }), /dry-run.*only/)
})
