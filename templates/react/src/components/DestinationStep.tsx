import { ArrowLeft, ArrowRight, Folder, FolderOpen, HardDrive, Info } from 'lucide-react';
import type { FC } from 'react';
import type { PathValidation } from '@tauri-custom-installer/client';
import { SpotlightCard } from './ui/SpotlightCard';

interface DestinationStepProps {
  installPath: string;
  setInstallPath: (path: string) => void;
  onBrowse: () => void;
  installScope?: 'perUser' | 'perMachine';
  canChooseScope?: boolean;
  onScopeChange?: (scope: 'perUser' | 'perMachine') => void;
  validation: PathValidation | null;
  requiredBytes: number;
  onBack: () => void;
  onNext: () => void;
}

export const DestinationStep: FC<DestinationStepProps> = ({
  installPath,
  setInstallPath,
  onBrowse,
  installScope = 'perUser',
  canChooseScope = false,
  onScopeChange,
  validation,
  requiredBytes,
  onBack,
  onNext,
}) => {
  const isValid = validation ? validation.is_valid : true;
  const availBytes = validation?.available_bytes ?? 0;
  const availMb = Math.floor(availBytes / (1024 * 1024));
  const requiredMb = Math.max(1, Math.ceil(requiredBytes / (1024 * 1024)));
  const ratioPct =
    availBytes > 0 ? Math.min(100, Math.max(4, (requiredBytes / availBytes) * 100)) : 100;

  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-4 h-full">
      <div className="space-y-3.5 my-auto">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Folder size={16} className="text-cyan-400 shrink-0" />
              <span>Choose Install Location</span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Select the folder and scope where files will be installed.
            </p>
          </div>
          <span className="text-[10px] font-mono text-slate-500">Step 3 / 4</span>
        </div>

        {canChooseScope && onScopeChange && (
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white/[0.03] border border-white/[0.08]">
            {(['perUser', 'perMachine'] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                onClick={() => onScopeChange(scope)}
                className={`py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                  installScope === scope
                    ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {scope === 'perUser' ? 'Current user (Recommended)' : 'All users (Admin)'}
              </button>
            ))}
          </div>
        )}

        <SpotlightCard className="p-3.5 space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex-1 flex items-center px-3 py-2 rounded-xl bg-slate-900/90 border border-white/10 focus-within:border-cyan-400/60 transition-colors">
              <Folder size={14} className="text-cyan-400 mr-2 shrink-0" />
              <input
                type="text"
                value={installPath}
                onChange={(e) => setInstallPath(e.target.value)}
                aria-label="Destination folder"
                className="w-full bg-transparent outline-none font-mono text-[11px] text-slate-200"
              />
            </div>
            <button
              type="button"
              onClick={onBrowse}
              className="px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-medium text-cyan-200 transition-colors flex items-center gap-1.5 shrink-0"
            >
              <FolderOpen size={14} />
              <span>Browse</span>
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span className="flex items-center gap-1.5">
                <HardDrive size={12} className="text-cyan-400" />
                <span>
                  Available:{' '}
                  {availMb > 1024 ? `${(availMb / 1024).toFixed(1)} GB` : `${availMb} MB`}
                </span>
              </span>
              <span>Required: {requiredMb} MB</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  isValid ? 'bg-gradient-to-r from-cyan-400 to-emerald-400' : 'bg-rose-500'
                }`}
                style={{ width: `${ratioPct}%` }}
              />
            </div>
          </div>
        </SpotlightCard>

        {!isValid && (
          <div
            role="alert"
            className="text-[11px] text-rose-300 flex items-center gap-1.5 bg-rose-500/10 border border-rose-500/25 px-3 py-2 rounded-xl"
          >
            <Info size={13} className="shrink-0" />
            <span className="truncate">
              {validation?.error_message || 'Selected path is invalid or unwritable.'}
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-3.5 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.07] text-xs font-medium text-slate-300 hover:text-white transition-colors flex items-center gap-1.5"
        >
          <ArrowLeft size={13} />
          <span>Back</span>
        </button>

        <button
          type="button"
          onClick={onNext}
          disabled={!isValid}
          className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 hover:brightness-110 disabled:opacity-40 disabled:pointer-events-none text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_20px_rgba(34,211,238,0.28)] flex items-center gap-1.5 group"
        >
          <span>Next</span>
          <ArrowRight size={14} className="group-hover:translate-x-0.5 transition-transform" />
        </button>
      </div>
    </div>
  );
};
