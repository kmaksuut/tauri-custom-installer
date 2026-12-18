import { ArrowRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import type { FC } from 'react';
import type { InstallAction } from '@tauri-custom-installer/client';
import { ShinyText } from './ui/ShinyText';
import { SpotlightCard } from './ui/SpotlightCard';

interface WelcomeStepProps {
  appName: string;
  appVersion: string;
  publisher: string;
  action?: InstallAction | string;
  existingVersion?: string | null;
  onCancel: () => void;
  onNext: () => void;
}

export const WelcomeStep: FC<WelcomeStepProps> = ({
  appName,
  appVersion,
  publisher,
  action = 'install',
  existingVersion,
  onCancel,
  onNext,
}) => {
  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-5 h-full">
      <div className="space-y-4 my-auto">
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/25 text-[10px] font-mono text-cyan-300">
              <span>
                {action === 'upgrade' && existingVersion
                  ? `UPGRADING v${existingVersion} → v${appVersion}`
                  : action === 'repair'
                    ? `REPAIRING v${appVersion}`
                    : `SETUP WIZARD • v${appVersion}`}
              </span>
            </div>
            <span className="text-[10px] font-mono text-slate-500">Step 1 / 4</span>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-white leading-tight">
            <ShinyText>Welcome to {appName} Setup</ShinyText>
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Published by <span className="text-slate-200 font-medium">{publisher}</span>
          </p>
          <p className="text-xs text-slate-300 mt-3 leading-relaxed">
            This wizard will guide you through reviewing the license agreement, choosing an install folder, and configuring Windows shortcuts for {appName}.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <SpotlightCard className="p-3.5" spotlightColor="rgba(34, 211, 238, 0.2)">
            <div className="flex items-start gap-2.5">
              <div className="p-1.5 rounded-lg bg-cyan-500/15 text-cyan-300 shrink-0">
                <ShieldCheck size={16} />
              </div>
              <div className="text-xs">
                <div className="font-semibold text-slate-100">Verified Package</div>
                <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                  Signed SFX integrity &amp; path containment
                </p>
              </div>
            </div>
          </SpotlightCard>

          <SpotlightCard className="p-3.5" spotlightColor="rgba(16, 185, 129, 0.2)">
            <div className="flex items-start gap-2.5">
              <div className="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-300 shrink-0">
                <CheckCircle2 size={16} />
              </div>
              <div className="text-xs">
                <div className="font-semibold text-slate-100">Zero-Trace Uninstall</div>
                <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                  Transactional rollback &amp; clean removal
                </p>
              </div>
            </div>
          </SpotlightCard>
        </div>
      </div>

      <div className="flex items-center justify-between pt-4 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-xs font-medium text-slate-300 hover:text-white transition-colors"
        >
          Cancel
        </button>

        <button
          type="button"
          onClick={onNext}
          className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-400 via-teal-400 to-emerald-400 hover:brightness-110 text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_24px_rgba(34,211,238,0.3)] flex items-center gap-2 group"
        >
          <span>Next</span>
          <ArrowRight size={15} className="group-hover:translate-x-0.5 transition-transform" />
        </button>
      </div>
    </div>
  );
};
