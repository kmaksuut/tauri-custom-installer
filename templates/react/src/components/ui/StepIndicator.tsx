import { Check, Lock, Sparkles } from 'lucide-react';
import type { FC } from 'react';
import type { InstallAction, InstallerStep } from '@tauri-custom-installer/client';
import { AppLogo } from '../AppLogo';

interface StepIndicatorProps {
  appName: string;
  version: string;
  action: InstallAction | string;
  step: InstallerStep;
  optionsPage?: 'destination' | 'ready';
  isUninstallMode?: boolean;
}

const STEPS = [
  { id: 'welcome', num: '01', label: 'Welcome', sub: 'Wizard start' },
  { id: 'license', num: '02', label: 'License', sub: 'Terms & notice' },
  { id: 'destination', num: '03', label: 'Destination', sub: 'Folder & scope' },
  { id: 'ready', num: '04', label: 'Ready', sub: 'Shortcuts & install' },
  { id: 'installing', num: '05', label: 'Install', sub: 'Extract & register' },
  { id: 'completed', num: '06', label: 'Finish', sub: 'Ready to launch' },
] as const;

function resolveRank(step: InstallerStep, optionsPage: 'destination' | 'ready' = 'destination'): number {
  if (step === 'welcome') return 0;
  if (step === 'license') return 1;
  if (step === 'options') return optionsPage === 'ready' ? 3 : 2;
  if (step === 'running_warning') return 3;
  if (step === 'installing') return 4;
  if (step === 'completed') return 5;
  return optionsPage === 'ready' ? 3 : 2;
}

export const StepIndicator: FC<StepIndicatorProps> = ({
  appName,
  version,
  action,
  step,
  optionsPage = 'destination',
  isUninstallMode,
}) => {
  const rank = resolveRank(step, optionsPage);
  const isError = step === 'error' || step === 'cancelled';

  return (
    <aside className="w-[186px] h-full shrink-0 border-r border-white/[0.08] bg-[#070c17] flex flex-col justify-between p-3.5 select-none">
      {/* Brand Header */}
      <div>
        <div
          data-tauri-drag-region
          className="flex items-center gap-2.5 pb-3 border-b border-white/[0.07]"
        >
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-cyan-500/20 via-emerald-500/15 to-slate-900 border border-cyan-400/35 flex items-center justify-center shrink-0 shadow-[0_0_18px_rgba(34,211,238,0.18)] overflow-hidden pointer-events-none">
            <AppLogo
              className="w-5 h-5 object-contain"
              fallback={<Sparkles size={15} className="text-cyan-300" />}
            />
          </div>
          <div className="min-w-0 pointer-events-none">
            <div className="text-xs font-bold text-white truncate">{appName}</div>
            <div className="flex items-center gap-1 mt-0.5">
              <span className="text-[10px] font-mono text-cyan-300">v{version}</span>
              {isUninstallMode ? (
                <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[9px] font-mono">
                  REMOVE
                </span>
              ) : action === 'upgrade' ? (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-mono">
                  UPGRADE
                </span>
              ) : action === 'repair' ? (
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[9px] font-mono">
                  REPAIR
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Step Rail */}
        {isUninstallMode ? (
          <div className="mt-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200 space-y-1">
            <div className="font-semibold">Uninstall Mode</div>
            <p className="text-[11px] text-rose-300/80 leading-relaxed">
              Verified ownership removal with zero orphaned entries.
            </p>
          </div>
        ) : (
          <nav className="mt-3 space-y-1" aria-label="Installation steps">
            {STEPS.map((item, idx) => {
              const done = idx < rank && !isError;
              const active = idx === rank;
              return (
                <div
                  key={item.id}
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-xl border transition-all ${
                    active
                      ? isError
                        ? 'bg-rose-500/15 border-rose-400/35 text-rose-200'
                        : 'bg-cyan-500/15 border-cyan-400/35 text-white shadow-[0_0_14px_rgba(34,211,238,0.12)]'
                      : done
                        ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-200'
                        : 'bg-transparent border-transparent text-slate-500'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-md flex items-center justify-center text-[9px] font-mono font-bold shrink-0 ${
                      done
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : active
                          ? isError
                            ? 'bg-rose-500/25 text-rose-200'
                            : 'bg-cyan-400/25 text-cyan-200'
                          : 'bg-white/[0.04] text-slate-500'
                    }`}
                  >
                    {done ? <Check size={11} /> : item.num}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold leading-tight">{item.label}</div>
                    <div className="text-[9px] opacity-65 truncate">{item.sub}</div>
                  </div>
                </div>
              );
            })}
          </nav>
        )}
      </div>

      {/* Bottom Cryptographic Trust Pill */}
      <div className="px-2.5 py-1.5 rounded-xl bg-white/[0.025] border border-white/[0.07] flex items-center gap-2 text-[10px] text-slate-400">
        <Lock size={11} className="text-emerald-400 shrink-0" />
        <span className="truncate font-mono">Signed • Rollback</span>
      </div>
    </aside>
  );
};
