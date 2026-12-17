import { useEffect, useRef } from 'react';
import type { FC, ReactNode } from 'react';

interface ClickSparkProps {
  color?: string;
  children: ReactNode;
}

interface Spark {
  x: number;
  y: number;
  angle: number;
  birth: number;
}

/**
 * ReactBits-inspired ClickSpark canvas emitter adding crisp radial micro-sparks on pointer clicks.
 */
export const ClickSpark: FC<ClickSparkProps> = ({ color = '#67e8f9', children }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sparksRef = useRef<Spark[]>([]);
  const colorRef = useRef(color);
  colorRef.current = color;

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sync = () => {
      const w = wrap.clientWidth || 680;
      const h = wrap.clientHeight || 450;
      canvas.width = w;
      canvas.height = h;
    };
    sync();

    let rafId = 0;
    const duration = 360;

    const render = (now: number) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const alive: Spark[] = [];
      for (const sp of sparksRef.current) {
        const elapsed = now - sp.birth;
        if (elapsed >= duration) continue;
        alive.push(sp);
        const t = elapsed / duration;
        const ease = 1 - Math.pow(1 - t, 3);
        const dist = ease * 20;
        const len = (1 - t) * 7;

        const x1 = sp.x + Math.cos(sp.angle) * dist;
        const y1 = sp.y + Math.sin(sp.angle) * dist;
        const x2 = sp.x + Math.cos(sp.angle) * (dist + len);
        const y2 = sp.y + Math.sin(sp.angle) * (dist + len);

        ctx.strokeStyle = colorRef.current;
        ctx.globalAlpha = 1 - t;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      sparksRef.current = alive;
      if (alive.length > 0) {
        rafId = requestAnimationFrame(render);
      } else {
        rafId = 0;
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = wrap.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const now = performance.now();
      for (let i = 0; i < 8; i++) {
        sparksRef.current.push({
          x,
          y,
          angle: (i / 8) * Math.PI * 2,
          birth: now,
        });
      }
      if (!rafId) {
        rafId = requestAnimationFrame(render);
      }
    };

    wrap.addEventListener('pointerdown', onPointerDown);
    return () => {
      wrap.removeEventListener('pointerdown', onPointerDown);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div ref={wrapRef} className="relative w-full h-full flex flex-col">
      {children}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 z-20"
        aria-hidden="true"
      />
    </div>
  );
};
