# OXOP-DV Dashboard

A local-only Electron dashboard for optical media telemetry, root-file inspection, SHA-256 verification, bounded text parsing, and a cancellable tail read. It does not implement a game engine, emulator, or disc burner.

## Requirements

- Windows 10 64-bit
- Node.js 20.19+ or 22.12+
- npm
- PowerShell available as `powershell.exe`

## Run

```powershell
npm install
npm start
```

The default launch is borderless fullscreen. Press F11 to toggle fullscreen. Esc closes an open dialog or toggles fullscreen. Use QUIT to exit.

## CLI

```powershell
npm start -- --drive E:
npm start -- --iso "D:\Images\disc.iso"
npm start -- --verify-only --report "D:\Reports\oxop-report.json" --exit-after-verify
npm start -- --windowed
npm start -- --manifest "D:\Manifests\disc.json"
```

Supported flags:

- `--drive <LETTER>` selects an optical drive. E: is preferred when present.
- `--iso <PATH>` mounts and inspects a local ISO using Windows Mount-DiskImage. Optical hardware remains independently enumerated.
- `--verify-only` starts verification on launch.
- `--report <PATH>` writes a JSON report in verify-only mode.
- `--exit-after-verify` exits after verify-only completes.
- `--windowed` starts in a resizable window.
- `--manifest <PATH>` loads an expected file manifest.

## OXOP-DV-HANDOFF

The hand-off utility is a real Node.js CLI. It validates that both input paths point to regular files, calculates their SHA-256 digests, and emits a prepared hand-off result. It is intentionally dry-run only: it does not launch an emulator, write to the source files, or change the disc.

Run it from the project directory:

```powershell
npm run handoff -- --game "E:\\GAME.ODV" --assets "E:\\ASSETS.PAK" --dry-run
npm run handoff -- --game "E:\\GAME.ODV" --assets "E:\\ASSETS.PAK" --dry-run --json
```

To make the `OXOP-DV-HANDOFF` command available in the current Node.js global command path:

```powershell
npm link
OXOP-DV-HANDOFF --game "E:\\GAME.ODV" --assets "E:\\ASSETS.PAK" --dry-run
```

Use `OXOP-DV-HANDOFF --help` for command usage.

## Manifest format

```json
{
  "files": [
    {
      "name": "ASSETS.PAK",
      "required": true,
      "expectedSize": 2516582400,
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  ]
}
```

The `expectedSize` and `sha256` fields are optional. The built-in manifest requires the six OXOP-DV root files but does not invent expected sizes or hashes. ASSETS.PAK and GAME.ODV are hashed even when no expected digest is supplied.

## Implementation notes

- The renderer has no Node.js access and communicates through a narrow contextBridge API.
- PowerShell/CIM is used for optical drive discovery and Windows ISO mounting.
- File hashing and tail reads stream in bounded chunks and report progress over IPC.
- Text parsing is capped at 64 KiB; the UI preview is bounded.
- OXOP-DV-HANDOFF is a standalone CLI that validates GAME.ODV and ASSETS.PAK and calculates SHA-256 digests in dry-run mode.
- No analytics, telemetry upload, remote API, or external UI framework is used.

## Build

```powershell
npm run dist
```

The Windows installer is emitted under `dist`.
