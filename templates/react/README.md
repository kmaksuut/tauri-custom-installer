# React Electric Border Installer Template (React 19 + Tailwind CSS + Lucide)

The default modern installer template powered by **Tauri v2**, **React 19**, **Tailwind CSS**, and `@tauri-custom-installer/client/react` — featuring ReactBits-inspired animated visual primitives engineered for strict Tauri CSP compatibility.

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

## Included UI Primitives (`src/components/ui/`)

- `ElectricBorder.tsx`: 60fps HTML5 Canvas animated electric arc border tracing the window perimeter, shifting color & surge intensity dynamically by installer state (`cyan/emerald` ready, high-speed surge while installing, `emerald` completed, `amber` running-app warning, `rose` error/uninstall). Respects `prefers-reduced-motion`.
- `SpotlightCard.tsx`: Cursor-tracking radial spotlight card surface (`#0d1424`, crisp opaque dark UI without desktop glass bleed-through).
- `AuroraBackground.tsx`: Drifting soft atmospheric aurora glow & micro-dot matrix.
- `ShinyText.tsx`: Specular shimmer highlight across titles.
- `ClickSpark.tsx`: Subtle radial electric micro-sparks on pointer clicks.
- `StepIndicator.tsx`: Vertical sidebar showing brand icon, version/action badge (`UPGRADE`/`REPAIR`), 4-step progress rail, and cryptographic trust indicator.
