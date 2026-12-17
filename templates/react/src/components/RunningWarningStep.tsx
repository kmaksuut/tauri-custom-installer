import { AlertTriangle, RefreshCw, XCircle } from 'lucide-react';
import type { FC } from 'react';
import { SpotlightCard } from './ui/SpotlightCard';

interface RunningWarningStepProps {
  appName: string;
  processNames?: string[];
  onTerminateAndContinue: () => void;
  onCancel: () => void;
}

export const RunningWarningStep: FC<RunningWarningStepProps> = ({
  appName,
  processNames = [],
  onTerminateAndContinue,
  onCancel,
}) => {
  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-5 h-full">
      <div className="my-auto space-y-4">
        <SpotlightCard className="p-5" spotlightColor="rgba(245, 158, 11, 0.2)">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 mb-3">
            <AlertTriangle size={22} />
          </div>
          <h2 className="text-lg font-bold text-white">{appName} is currently running</h2>
          <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
            Close the active instance inside the installation directory so files can be safely updated without lock conflicts.
          </p>
          {processNames.length > 0 && (
            <div className="mt-3 px-2.5 py-1.5 rounded-lg bg-amber-950/40 border border-amber-500/25 text-[11px] font-mono text-amber-200 truncate">
              Active: {processNames.join(', ')}
            </div>
          )}
        </SpotlightCard>
      </div>

      <div className="flex items-center justify-between pt-4 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-xs font-medium text-slate-300 hover:text-white flex items-center gap-1.5"
        >
          <XCircle size={13} />
          <span>Back</span>
        </button>

        <button
          type="button"
          onClick={onTerminateAndContinue}
          className="px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs transition-all shadow-[0_0_20px_rgba(245,158,11,0.28)] flex items-center gap-2"
        >
          <RefreshCw size={13} />
          <span>Close App & Continue</span>
        </button>
      </div>
    </div>
  );
};
