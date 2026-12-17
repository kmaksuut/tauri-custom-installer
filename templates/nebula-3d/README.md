# Nebula 3D Installer Template (Three.js Shaders + Spatial Console UI)

An interactive spatial 3D installer built with **Tauri v2**, **React 19**, **Tailwind CSS**, and **Three.js** custom GLSL shaders + physical iridescent materials — complete with crisp opaque dark surfaces (zero OS chrome/glass bleed-through), zero-dependency procedural Web Audio SFX, and graceful software fallbacks.

## Quick Start

```bash
bunx @tauri-custom-installer/cli init --template nebula-3d
# or using npm / npx:
npx @tauri-custom-installer/cli init --template nebula-3d
# aliases: --template 3d | nebula | spatial | gaming | futuristic-3d
```

Then preview in the browser simulator (`http://localhost:1421`) or native Tauri sandbox:

```bash
bunx tci dev
bunx tci dev --tauri
```

## Architecture & Key Components

- `src/components/ThreeCanvas.tsx`: Real-time 3D WebGL stage featuring a custom GLSL volumetric plasma core, refractive iridescent crystal shell, dual gyroscopic telemetry rings with orbiting nodes, a 3D installation progress halo synced to `progress.percent`, 1,200 circular-shader spiral nebula particles, pointer drag-to-orbit + click-to-pulse shockwave physics, and an automatic CSS orb fallback when WebGL is unavailable.
- `src/components/StepRail.tsx`: Compact 4-step spatial indicator (`01 Overview` → `02 Configure` → `03 Deploy` → `04 Ready`).
- `src/components/TitleBar.tsx`: Frameless drag handle (`data-tauri-drag-region`) with status badge, audio mute toggle, minimize, and safe cancel-on-exit close control.
- `src/components/SoundEffects.ts`: Zero-asset Web Audio API synthesizer (`hover`, `click`, `pulse`, `warp`, `success`, `error`).
- `src/components/WelcomeStep.tsx`, `OptionsStep.tsx`, `RunningWarningStep.tsx`, `InstallingStep.tsx`, `CompletedStep.tsx`, `UninstallView.tsx`: Full install, upgrade, repair, running-process recovery, UAC elevation prompt (`ELEVATION_REQUIRED`), live telemetry (`MB/s`, `ETA`, stage pipeline), and verified uninstaller flows powered by `@tauri-custom-installer/client/react`.
