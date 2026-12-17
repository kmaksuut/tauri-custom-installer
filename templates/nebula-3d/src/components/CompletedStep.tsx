import { CheckCircle2, FolderCheck, Rocket, Sparkles } from 'lucide-react';
import type { FC } from 'react';
import { sound } from './SoundEffects';

interface CompletedStepProps {
  appName: string;
  installPath: string;
  launchAfterInstall: boolean;
  onToggleLaunchAfterInstall: (val: boolean) => void;
  onFinish: () => void;
}

export const CompletedStep: FC<CompletedStepProps> = ({
  appName,
  installPath,
  launchAfterInstall,
  onToggleLaunchAfterInstall,
  onFinish,
}) => {
  return (
    <div className="flex flex-col justify-between h-full px-5 py-4 pointer-events-auto">
      <div className="space-y-3.5 my-auto">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-[10px] font-mono tracking-wider">
          <Sparkles size={11} />
          <span>INSTALLATION COMPLETE</span>
        </div>

        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0 shadow-[0_0_24px_rgba(16,185,129,0.25)]">
            <CheckCircle2 size={24} />
          </div>
          <div>
            <h2 className="text-xl font-bold text-white leading-tight">{appName} Is Ready</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Verified, registered, and ready to launch.
            </p>
          </div>
        </div>

        <div className="px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center gap-2 text-[11px] text-slate-300 font-mono">
          <FolderCheck size={14} className="text-emerald-400 shrink-0" />
          <span className="truncate">{installPath}</span>
        </div>

        <button
          type="button"
          onClick={() => {
            sound.click();
            onToggleLaunchAfterInstall(!launchAfterInstall);
          }}
          className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.07] border border-white/10 transition-colors"
        >
          <span className="text-xs font-medium text-slate-200 flex items-center gap-2">
            <Rocket size={14} className="text-emerald-400" />
            <span>Launch {appName} now</span>
          </span>
          <span
            className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center ${
              launchAfterInstall ? 'bg-emerald-400 justify-end' : 'bg-slate-700 justify-start'
            }`}
          >
            <span className="w-4 h-4 rounded-full bg-slate-950 shadow" />
          </span>
        </button>
      </div>

      <div className="pt-3 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={() => {
            sound.click();
            onFinish();
          }}
          onMouseEnter={() => sound.hover()}
          className="nebula-shimmer w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 hover:brightness-110 text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_24px_rgba(16,185,129,0.3)]"
        >
          {launchAfterInstall ? `Launch ${appName} & Finish` : 'Finish'}
        </button>
      </div>
    </div>
  );
};
