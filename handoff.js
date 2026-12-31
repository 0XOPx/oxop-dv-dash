#!/usr/bin/env node
const fs = require("node:fs/promises")
const path = require("node:path")
const crypto = require("node:crypto")

function parseArgs(argv) {
  const values = { game: null, assets: null, dryRun: false, json: false }
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index]
    if (value === "--game" && argv[index + 1]) values.game = argv[++index]
    else if (value === "--assets" && argv[index + 1]) values.assets = argv[++index]
    else if (value === "--dry-run") values.dryRun = true
    else if (value === "--json") values.json = true
    else if (value === "--help" || value === "-h") values.help = true
    else throw new Error(`Unknown or incomplete argument: ${value}`)
  }
  return values
}

async function inspectFile(label, inputPath) {
  if (!inputPath) throw new Error(`Missing --${label.toLowerCase()} path`)
  const resolvedPath = path.resolve(inputPath)
  const stat = await fs.stat(resolvedPath)
  if (!stat.isFile()) throw new Error(`${label} path is not a regular file: ${resolvedPath}`)
  const hash = crypto.createHash("sha256")
  const handle = await fs.open(resolvedPath, "r")
  const buffer = Buffer.allocUnsafe(4 * 1024 * 1024)
  try {
    let position = 0
    while (position < stat.size) {
      const result = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - position), position)
      if (!result.bytesRead) throw new Error(`Unexpected end of file while reading ${label}`)
      hash.update(buffer.subarray(0, result.bytesRead))
      position += result.bytesRead
    }
  } finally {
    await handle.close()
  }
  return { path: resolvedPath, size: stat.size, sha256: hash.digest("hex") }
}

async function prepareHandoff(options) {
  if (!options.dryRun) throw new Error("This build supports dry-run hand-off only. Specify --dry-run.")
  const [game, assets] = await Promise.all([
    inspectFile("GAME", options.game),
    inspectFile("ASSETS", options.assets)
  ])
  return {
    application: "OXOP-DV-HANDOFF",
    version: 1,
    status: "PREPARED",
    dryRun: true,
    generatedAt: new Date().toISOString(),
    game,
    assets,
    actions: ["Validate GAME.ODV", "Validate ASSETS.PAK", "Calculate SHA-256 digests", "Prepare hand-off manifest"],
    executedActions: [],
    emulatorLaunched: false,
    sourceModified: false
  }
}

function printHelp() {
  process.stdout.write("OXOP-DV-HANDOFF\n\nUsage: OXOP-DV-HANDOFF --game <GAME.ODV> --assets <ASSETS.PAK> --dry-run [--json]\n\nValidates both files, calculates SHA-256 digests, and prepares a hand-off result. It does not launch an emulator or modify source files.\n")
}

async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv)
    if (options.help) {
      printHelp()
      return 0
    }
    const result = await prepareHandoff(options)
    if (options.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n")
    else {
      process.stdout.write("OXOP-DV-HANDOFF: PREPARED\n")
      process.stdout.write(`GAME.ODV: ${result.game.path}\n`)
      process.stdout.write(`GAME.ODV SHA-256: ${result.game.sha256}\n`)
      process.stdout.write(`ASSETS.PAK: ${result.assets.path}\n`)
      process.stdout.write(`ASSETS.PAK SHA-256: ${result.assets.sha256}\n`)
      process.stdout.write("DRY-RUN: no emulator launched; source files unchanged\n")
    }
    return 0
  } catch (error) {
    process.stderr.write(`OXOP-DV-HANDOFF: FAILED: ${error.message}\n`)
    return 1
  }
}

if (require.main === module) main().then(code => { process.exitCode = code })

module.exports = { parseArgs, inspectFile, prepareHandoff, main }
