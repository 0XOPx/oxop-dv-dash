const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { spawnSync } = require("node:child_process")

const root = path.resolve(__dirname, "..")
const sourceFiles = ["main.js", "preload.js", "renderer.js"]

test("all application JavaScript parses", () => {
  for (const file of sourceFiles) {
    const result = spawnSync(process.execPath, ["--check", path.join(root, file)], { encoding: "utf8" })
    assert.equal(result.status, 0, `${file} failed syntax validation:\n${result.stderr}`)
  }
})

test("package metadata and build configuration are valid", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
  assert.equal(pkg.main, "main.js")
  assert.equal(typeof pkg.scripts.start, "string")
  assert.equal(typeof pkg.scripts.test, "string")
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
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]))
  const references = [...renderer.matchAll(/\$\(["']([^"']+)["']\)/g)].map(match => match[1])
  const missing = [...new Set(references.filter(id => !ids.has(id)))]
  assert.deepEqual(missing, [], `Renderer references missing HTML IDs: ${missing.join(", ")}`)
})

test("Electron renderer isolation remains enabled", () => {
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8")
  assert.match(main, /contextIsolation:\s*true/)
  assert.match(main, /nodeIntegration:\s*false/)
  assert.match(main, /sandbox:\s*true/)
})
