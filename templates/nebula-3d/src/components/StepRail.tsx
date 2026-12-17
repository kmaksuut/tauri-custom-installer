import type { FC } from 'react';
import type { InstallerStep } from '@tauri-custom-installer/client';

interface StepRailProps {
  step: InstallerStep;
}

const STEPS = [
  { id: 'welcome', num: '01', label: 'Overview' },
  { id: 'options', num: '02', label: 'Configure' },
  { id: 'installing', num: '03', label: 'Deploy' },
  { id: 'completed', num: '04', label: 'Ready' },
] as const;

function getActiveIndex(step: InstallerStep): number {
  if (step === 'welcome' || step === 'license') return 0;
  if (step === 'options' || step === 'running_warning') return 1;
  if (step === 'installing') return 2;
  if (step === 'completed') return 3;
  return 1;
}

export const StepRail: FC<StepRailProps> = ({ step }) => {
  const activeIdx = getActiveIndex(step);
  const isError = step === 'error' || step === 'cancelled';

  return (
    <div className="flex items-center gap-1.5 px-5 pt-2.5 pb-1">
      {STEPS.map((item, idx) => {
        const isDone = idx < activeIdx && !isError;
        const isCurrent = idx === activeIdx;
        return (
          <div key={item.id} className="flex items-center flex-1 last:flex-none gap-1.5">
            <div
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium tracking-wide transition-all border ${
                isCurrent
                  ? isError
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    : 'bg-cyan-500/15 text-cyan-300 border-cyan-400/40 shadow-[0_0_12px_rgba(34,211,238,0.18)]'
                  : isDone
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                    : 'bg-white/[0.02] text-slate-500 border-white/[0.06]'
              }`}
            >
              <span className="font-mono text-[9px] opacity-80">{item.num}</span>
              <span>{item.label}</span>
            </div>
            {idx < STEPS.length - 1 && (
              <div
                className={`h-px flex-1 transition-colors ${
                  idx < activeIdx ? 'bg-emerald-400/40' : 'bg-white/[0.08]'
                }`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
