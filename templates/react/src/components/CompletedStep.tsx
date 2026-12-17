import { Check, FolderCheck, Rocket, Sparkles } from 'lucide-react';
import type { FC } from 'react';
import { ShinyText } from './ui/ShinyText';
import { SpotlightCard } from './ui/SpotlightCard';

interface CompletedStepProps {
  appName: string;
  installPath: string;
  launchAfterInstall: boolean;
  setLaunchAfterInstall: (val: boolean) => void;
  onFinish: () => void;
}

export const CompletedStep: FC<CompletedStepProps> = ({
  appName,
  installPath,
  launchAfterInstall,
  setLaunchAfterInstall,
  onFinish,
}) => {
  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-5 h-full">
      <div className="space-y-4 my-auto">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0 shadow-[0_0_24px_rgba(16,185,129,0.28)]">
            <Check size={26} />
          </div>
          <div>
            <div className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-emerald-300">
              <Sparkles size={11} />
              <span>Setup Completed</span>
            </div>
            <h2 className="text-xl font-extrabold text-white">
              <ShinyText>{appName} is ready!</ShinyText>
            </h2>
          </div>
        </div>

        <div className="px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center gap-2 text-[11px] font-mono text-slate-300">
          <FolderCheck size={14} className="text-emerald-400 shrink-0" />
          <span className="truncate">{installPath}</span>
        </div>

        <SpotlightCard className="px-3.5 py-2.5" spotlightColor="rgba(16, 185, 129, 0.2)">
          <button
            type="button"
            onClick={() => setLaunchAfterInstall(!launchAfterInstall)}
            className="w-full flex items-center justify-between text-left"
          >
            <span className="flex items-center gap-2 text-xs font-medium text-slate-200">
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
        </SpotlightCard>
      </div>

      <div className="flex items-center justify-end pt-4 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={onFinish}
          className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 hover:brightness-110 text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_24px_rgba(16,185,129,0.3)]"
        >
          {launchAfterInstall ? `Launch & Finish` : 'Finish'}
        </button>
      </div>
    </div>
  );
};
