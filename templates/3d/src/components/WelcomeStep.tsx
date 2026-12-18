import { useState } from 'react';
import { ArrowRight, CheckCircle2, FileText, RotateCcw, ShieldCheck, SlidersHorizontal, Sparkles } from 'lucide-react';
import type { FC } from 'react';
import type { InstallAction } from '@tauri-custom-installer/client';
import { AppLogo } from './AppLogo';
import { sound } from './SoundEffects';

interface WelcomeStepProps {
  appName: string;
  version: string;
  publisher: string;
  action: InstallAction | string;
  existingVersion?: string | null;
  licenseText?: string | null;
  onNext: () => void;
  onFastInstall: () => void;
}

export const WelcomeStep: FC<WelcomeStepProps> = ({
  appName,
  version,
  publisher,
  action,
  existingVersion,
  licenseText,
  onNext,
  onFastInstall,
}) => {
  const [showLicense, setShowLicense] = useState(false);

  return (
    <div className="flex flex-col justify-between h-full px-5 py-4 pointer-events-auto">
      <div className="space-y-3.5 my-auto">
        <div className="flex items-start gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-cyan-500/25 via-violet-500/20 to-slate-900 border border-cyan-400/35 flex items-center justify-center shrink-0 shadow-[0_0_24px_rgba(34,211,238,0.2)] overflow-hidden">
            <AppLogo
              className="w-8 h-8 object-contain"
              fallback={<Sparkles className="w-6 h-6 text-cyan-300" />}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center flex-wrap gap-1.5">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-cyan-500/15 text-cyan-300 border border-cyan-400/30">
                v{version}
              </span>
              {action === 'upgrade' && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-400/30">
                  UPGRADE{existingVersion ? ` FROM v${existingVersion}` : ''}
                </span>
              )}
              {action === 'repair' && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
                  REPAIR
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight bg-gradient-to-r from-white via-cyan-100 to-violet-200 bg-clip-text text-transparent truncate mt-1">
              {appName}
            </h1>
            <p className="text-[11px] text-slate-400 truncate">Published by {publisher}</p>
          </div>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">
          Install <span className="text-white font-medium">{appName}</span> into an isolated workspace
          with verified cryptographic integrity and automatic rollback protection.
        </p>

        {showLicense && licenseText ? (
          <div className="rounded-xl border border-white/10 bg-slate-950/70 p-2.5">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-300">
                End-User License
              </span>
              <button
                type="button"
                onClick={() => setShowLicense(false)}
                className="text-[10px] text-slate-400 hover:text-white"
              >
                Hide
              </button>
            </div>
            <div className="max-h-24 overflow-y-auto text-[11px] text-slate-300 leading-relaxed pr-1">
              {licenseText}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex flex-col gap-1">
              <ShieldCheck size={14} className="text-cyan-400" />
              <span className="text-[11px] font-semibold text-slate-200">Signed SFX</span>
              <span className="text-[10px] text-slate-400 leading-tight">SHA-256 & pin checked</span>
            </div>
            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex flex-col gap-1">
              <RotateCcw size={14} className="text-violet-400" />
              <span className="text-[11px] font-semibold text-slate-200">Atomic Undo</span>
              <span className="text-[10px] text-slate-400 leading-tight">Safe transaction journal</span>
            </div>
            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex flex-col gap-1">
              <CheckCircle2 size={14} className="text-emerald-400" />
              <span className="text-[11px] font-semibold text-slate-200">Clean Setup</span>
              <span className="text-[10px] text-slate-400 leading-tight">Zero leftover junk</span>
            </div>
          </div>
        )}

        {licenseText && !showLicense && (
          <button
            type="button"
            onClick={() => setShowLicense(true)}
            className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-cyan-300 transition-colors"
          >
            <FileText size={12} />
            <span>View license terms</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={() => {
            sound.click();
            onNext();
          }}
          onMouseEnter={() => sound.hover()}
          className="px-3.5 py-2.5 rounded-xl border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] hover:border-cyan-400/35 text-slate-200 text-xs font-medium transition-all flex items-center gap-1.5"
        >
          <SlidersHorizontal size={13} className="text-cyan-300" />
          <span>Customize</span>
        </button>

        <button
          type="button"
          onClick={() => {
            sound.warp();
            onFastInstall();
          }}
          onMouseEnter={() => sound.hover()}
          className="nebula-shimmer flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-400 to-violet-400 hover:brightness-110 text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_24px_rgba(34,211,238,0.3)] flex items-center justify-center gap-2 group"
        >
          <span>{action === 'upgrade' ? 'Upgrade Now' : 'Install Now'}</span>
          <ArrowRight size={14} className="group-hover:translate-x-0.5 transition-transform" />
        </button>
      </div>
    </div>
  );
};
