import { AlertTriangle, ArrowLeft, Power } from 'lucide-react';
import type { FC } from 'react';
import { sound } from './SoundEffects';

interface RunningWarningStepProps {
  appName: string;
  processNames?: string[];
  onTerminateAndInstall: () => void;
  onBack: () => void;
}

export const RunningWarningStep: FC<RunningWarningStepProps> = ({
  appName,
  processNames = [],
  onTerminateAndInstall,
  onBack,
}) => {
  return (
    <div className="flex flex-col justify-between h-full px-5 py-4 pointer-events-auto">
      <div className="space-y-3 my-auto">
        <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300">
          <AlertTriangle size={22} />
        </div>

        <div>
          <h2 className="text-lg font-bold text-white">{appName} Is Running</h2>
          <p className="text-xs text-slate-300 mt-1 leading-relaxed">
            Close the active instance so files inside the target directory can be safely replaced without corruption.
          </p>
        </div>

        {processNames.length > 0 && (
          <div className="px-3 py-2 rounded-xl bg-amber-950/30 border border-amber-500/25 text-[11px] font-mono text-amber-200 truncate">
            Active: {processNames.join(', ')}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={() => {
            sound.click();
            onBack();
          }}
          className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.07] text-slate-300 text-xs font-medium flex items-center gap-1"
        >
          <ArrowLeft size={13} />
          <span>Back</span>
        </button>

        <button
          type="button"
          onClick={() => {
            sound.warp();
            onTerminateAndInstall();
          }}
          className="flex-1 py-2 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs tracking-wide transition-all flex items-center justify-center gap-1.5"
        >
          <Power size={13} />
          <span>Close App & Continue</span>
        </button>
      </div>
    </div>
  );
};
