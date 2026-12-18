# React Wizard Installer Template (Next → Next → Next → Install)

The default installer template powered by **Tauri v2**, **React 19**, **Tailwind CSS v4**, and `@tauri-custom-installer/client/react` — structured as a classic multi-step **Welcome → License → Destination → Shortcuts & Ready → Install → Finish** wizard wrapped in ReactBits-inspired animated visual primitives engineered for strict Tauri CSP compatibility.

## Quick Start

```bash
bunx @tauri-custom-installer/cli init --template react
# or:
npx @tauri-custom-installer/cli init --template react
```

Start browser preview (`http://localhost:1421`) or Tauri sandbox:

```bash
bunx tci dev
bunx tci dev --tauri
```

## Multi-Step Wizard Flow (`src/components/`)

1. **`WelcomeStep.tsx` (Next →)**: Displays version/action badge (`UPGRADING` / `REPAIRING` / `SETUP WIZARD`), publisher info, and security highlights.
2. **`LicenseStep.tsx` (← Back / Next →)**: Shows `manifest.licenseText` (or a default license notice) with a required acceptance checkbox.
3. **`DestinationStep.tsx` (← Back / Next →)**: Install scope (`perUser` / `perMachine` when configured as `both`), path input + native `Browse` picker, live disk space bar, and `validateInstallPath` error banner.
4. **`OptionsStep.tsx` (← Back / Install)**: Desktop shortcut, Start Menu shortcut, and autostart switches plus a final install summary before starting extraction.
5. **`InstallingStep.tsx` / `CompletedStep.tsx`**: Live speed/ETA/file telemetry with cancel support, `RunningWarningStep.tsx`, UAC elevation recovery (`ELEVATION_REQUIRED`), and `UninstallView.tsx`.

## Included UI Primitives (`src/components/ui/`)

- `ElectricBorder.tsx`: 60fps HTML5 Canvas animated electric arc border tracing the window perimeter, shifting color & surge intensity dynamically by installer state. Respects `prefers-reduced-motion`.
- `SpotlightCard.tsx`: Cursor-tracking radial spotlight card surface (`#0d1424`, crisp opaque dark UI without desktop glass bleed-through).
- `AuroraBackground.tsx`: Drifting soft atmospheric aurora glow & micro-dot matrix.
- `ShinyText.tsx`: Specular shimmer highlight across titles.
- `ClickSpark.tsx`: Subtle radial electric micro-sparks on pointer clicks.
- `StepIndicator.tsx`: Vertical sidebar showing brand icon, version/action badge, 6-step wizard rail, and cryptographic trust indicator.
