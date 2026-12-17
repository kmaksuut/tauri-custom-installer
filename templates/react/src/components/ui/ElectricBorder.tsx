import { useEffect, useRef } from 'react';
import type { FC, ReactNode } from 'react';

interface ElectricBorderProps {
  color?: string;
  secondaryColor?: string;
  speed?: number;
  intensity?: number;
  radius?: number;
  className?: string;
  children: ReactNode;
}

function roundedRectPoint(
  dist: number,
  w: number,
  h: number,
  r: number
): { x: number; y: number; nx: number; ny: number } {
  const straightW = Math.max(0, w - 2 * r);
  const straightH = Math.max(0, h - 2 * r);
  const arcLen = 0.5 * Math.PI * r;
  const total = 2 * straightW + 2 * straightH + 4 * arcLen;
  let d = ((dist % total) + total) % total;

  // Top straight
  if (d < straightW) {
    return { x: r + d, y: 0, nx: 0, ny: -1 };
  }
  d -= straightW;

  // Top-right corner
  if (d < arcLen) {
    const a = -Math.PI / 2 + (d / arcLen) * (Math.PI / 2);
    return {
      x: w - r + Math.cos(a) * r,
      y: r + Math.sin(a) * r,
      nx: Math.cos(a),
      ny: Math.sin(a),
    };
  }
  d -= arcLen;

  // Right straight
  if (d < straightH) {
    return { x: w, y: r + d, nx: 1, ny: 0 };
  }
  d -= straightH;

  // Bottom-right corner
  if (d < arcLen) {
    const a = (d / arcLen) * (Math.PI / 2);
    return {
      x: w - r + Math.cos(a) * r,
      y: h - r + Math.sin(a) * r,
      nx: Math.cos(a),
      ny: Math.sin(a),
    };
  }
  d -= arcLen;

  // Bottom straight
  if (d < straightW) {
    return { x: w - r - d, y: h, nx: 0, ny: 1 };
  }
  d -= straightW;

  // Bottom-left corner
  if (d < arcLen) {
    const a = Math.PI / 2 + (d / arcLen) * (Math.PI / 2);
    return {
      x: r + Math.cos(a) * r,
      y: h - r + Math.sin(a) * r,
      nx: Math.cos(a),
      ny: Math.sin(a),
    };
  }
  d -= arcLen;

  // Left straight
  if (d < straightH) {
    return { x: 0, y: h - r - d, nx: -1, ny: 0 };
  }
  d -= straightH;

  // Top-left corner
  const a = Math.PI + (d / arcLen) * (Math.PI / 2);
  return {
    x: r + Math.cos(a) * r,
    y: r + Math.sin(a) * r,
    nx: Math.cos(a),
    ny: Math.sin(a),
  };
}

/**
 * ReactBits-inspired animated Electric Border rendered at 60fps on HTML5 Canvas
 * around the installer window without external SVG/script dependencies.
 */
export const ElectricBorder: FC<ElectricBorderProps> = ({
  color = '#22d3ee',
  secondaryColor = '#10b981',
  speed = 1.15,
  intensity = 1.0,
  radius = 18,
  className = '',
  children,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cfgRef = useRef({ color, secondaryColor, speed, intensity, radius });
  cfgRef.current = { color, secondaryColor, speed, intensity, radius };

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let animId = 0;
    let time = 0;
    let lastTs = performance.now();

    const syncSize = () => {
      const w = container.clientWidth || 680;
      const h = container.clientHeight || 450;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };

    let dims = syncSize();
    const ro = new ResizeObserver(() => {
      dims = syncSize();
    });
    ro.observe(container);

    const draw = (now: number) => {
      const dt = Math.min((now - lastTs) / 1000, 0.05);
      lastTs = now;
      const { color: col1, secondaryColor: col2, speed: spd, intensity: amp, radius: rad } =
        cfgRef.current;
      if (!reducedMotion) {
        time += dt * spd;
      }

      const w = dims.w;
      const h = dims.h;
      const pad = 6;
      const bw = Math.max(40, w - pad * 2);
      const bh = Math.max(40, h - pad * 2);
      const r = Math.min(rad, bw / 2, bh / 2);

      ctx.clearRect(0, 0, w, h);

      const perimeter = 2 * (bw - 2 * r) + 2 * (bh - 2 * r) + 2 * Math.PI * r;
      const samples = 220;

      const buildElectricPath = (phaseOffset: number, jitterScale: number) => {
        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const frac = i / samples;
          const dist = frac * perimeter;
          const pt = roundedRectPoint(dist, bw, bh, r);
          const n1 = Math.sin(frac * 44 + time * 5.2 + phaseOffset);
          const n2 = Math.cos(frac * 92 - time * 7.8 + phaseOffset * 1.7) * 0.55;
          const n3 = Math.sin(frac * 156 + time * 11.4 - phaseOffset * 0.8) * 0.3;
          // Traveling energy pulse around the border, clamped cleanly inside pad margin
          const pulsePos = (time * 0.22 + phaseOffset * 0.15) % 1;
          const arcDist = Math.min(Math.abs(frac - pulsePos), 1 - Math.abs(frac - pulsePos));
          const boost = Math.exp(-Math.pow(arcDist * 10, 2)) * 1.25 + 0.45;
          const rawOffset = (n1 + n2 + n3) * jitterScale * amp * boost;
          const offset = Math.max(-2.2, Math.min(2.2, rawOffset));

          const px = pad + pt.x + pt.nx * offset;
          const py = pad + pt.y + pt.ny * offset;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      };

      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, col1);
      grad.addColorStop(0.5, col2);
      grad.addColorStop(1, col1);

      // Outer atmospheric arc (kept crisp inside transparent margin, zero drop-shadow smear)
      ctx.save();
      buildElectricPath(0, reducedMotion ? 0 : 1.2);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.0;
      ctx.shadowColor = col1;
      ctx.shadowBlur = 3.5;
      ctx.globalAlpha = 0.55;
      ctx.stroke();

      // Secondary counter-phase filament
      if (!reducedMotion) {
        buildElectricPath(2.4, 0.85);
        ctx.strokeStyle = col2;
        ctx.lineWidth = 1.25;
        ctx.shadowColor = col2;
        ctx.shadowBlur = 2.0;
        ctx.globalAlpha = 0.75;
        ctx.stroke();
      }

      // Crisp white-hot core line
      buildElectricPath(0.6, reducedMotion ? 0 : 0.45);
      ctx.strokeStyle = '#ecfeff';
      ctx.lineWidth = 1.0;
      ctx.shadowColor = col1;
      ctx.shadowBlur = 1.0;
      ctx.globalAlpha = 0.9;
      ctx.stroke();
      ctx.restore();

      if (!reducedMotion) {
        animId = requestAnimationFrame(draw);
      }
    };

    animId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
    };
  }, []);

  return (
    <div ref={containerRef} className={`relative bg-transparent p-[6px] ${className}`}>
      {/* Inner clipped dark shell aligned flush with pad=6 electric border (zero corner overhang) */}
      <div
        className="relative w-full h-full overflow-hidden bg-[#060911] flex flex-col"
        style={{ borderRadius: `${radius}px` }}
      >
        {children}
      </div>

      {/* Animated Electric Border Canvas Overlay */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 pointer-events-none z-30"
        aria-hidden="true"
      />
    </div>
  );
};
