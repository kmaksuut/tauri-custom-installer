import { useState } from 'react';
import { ArrowRight, CheckCircle2, FileText, ShieldCheck, SlidersHorizontal } from 'lucide-react';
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
  licenseText?: string | null;
  onExpressInstall: () => void;
  onCustomInstall: () => void;
}

export const WelcomeStep: FC<WelcomeStepProps> = ({
  appName,
  appVersion,
  publisher,
  action = 'install',
  existingVersion,
  licenseText,
  onExpressInstall,
  onCustomInstall,
}) => {
  const [showLicense, setShowLicense] = useState(false);

  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-5 h-full">
      <div className="space-y-4 my-auto">
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/25 text-[10px] font-mono text-cyan-300 mb-2">
            <span>
              {action === 'upgrade' && existingVersion
                ? `UPGRADING v${existingVersion} → v${appVersion}`
                : action === 'repair'
                  ? `REPAIRING v${appVersion}`
                  : `READY TO INSTALL • v${appVersion}`}
            </span>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-white leading-tight">
            <ShinyText>Welcome to {appName}</ShinyText>
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Published by <span className="text-slate-200 font-medium">{publisher}</span>
          </p>
          <p className="text-xs text-slate-300 mt-3 leading-relaxed">
            Fast, self-contained installation with verified package signatures, isolated folder handling, and full rollback safety.
          </p>
        </div>

        {showLicense && licenseText ? (
          <SpotlightCard className="p-3">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-300">
                License Agreement
              </span>
              <button
                type="button"
                onClick={() => setShowLicense(false)}
                className="text-[11px] text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
            <div className="max-h-24 overflow-y-auto text-[11px] text-slate-300 leading-relaxed pr-1">
              {licenseText}
            </div>
          </SpotlightCard>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <SpotlightCard className="p-3.5" spotlightColor="rgba(34, 211, 238, 0.2)">
              <div className="flex items-start gap-2.5">
                <div className="p-1.5 rounded-lg bg-cyan-500/15 text-cyan-300 shrink-0">
                  <ShieldCheck size={16} />
                </div>
                <div className="text-xs">
                  <div className="font-semibold text-slate-100">Verified Package</div>
                  <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                    SHA-256 & signed SFX integrity checks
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
                    Clean registry & shortcut rollback
                  </p>
                </div>
              </div>
            </SpotlightCard>
          </div>
        )}

        {licenseText && !showLicense && (
          <button
            type="button"
            onClick={() => setShowLicense(true)}
            className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-cyan-300 transition-colors"
          >
            <FileText size={12} />
            <span>Read license agreement</span>
          </button>
        )}
      </div>

      <div className="flex items-center justify-between pt-4 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={onCustomInstall}
          className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] hover:border-cyan-400/35 text-xs font-medium text-slate-200 transition-all flex items-center gap-1.5"
        >
          <SlidersHorizontal size={13} className="text-cyan-300" />
          <span>Customize</span>
        </button>

        <button
          type="button"
          onClick={onExpressInstall}
          className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-400 via-teal-400 to-emerald-400 hover:brightness-110 text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_24px_rgba(34,211,238,0.3)] flex items-center gap-2 group"
        >
          <span>{action === 'upgrade' ? 'Upgrade Now' : 'Install Now'}</span>
          <ArrowRight size={15} className="group-hover:translate-x-0.5 transition-transform" />
        </button>
      </div>
    </div>
  );
};
