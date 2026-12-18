import { ArrowLeft, ArrowRight, FolderCheck, SlidersHorizontal } from 'lucide-react';
import type { FC } from 'react';
import type { InstallAction } from '@tauri-custom-installer/client';
import { SpotlightCard } from './ui/SpotlightCard';

interface OptionsStepProps {
  appName: string;
  installPath: string;
  installScope?: 'perUser' | 'perMachine';
  requiredBytes: number;
  action?: InstallAction | string;
  createDesktopShortcut: boolean;
  setCreateDesktopShortcut: (val: boolean) => void;
  createStartMenuShortcut: boolean;
  setCreateStartMenuShortcut: (val: boolean) => void;
  autoLaunchOnStartup: boolean;
  setAutoLaunchOnStartup: (val: boolean) => void;
  onBack: () => void;
  onInstall: () => void;
}

function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
}) {
  return (
    <SpotlightCard className="px-3 py-2">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="w-full flex items-center justify-between text-left"
      >
        <span className="text-xs text-slate-200">{label}</span>
        <span
          className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center ${
            checked ? 'bg-cyan-400 justify-end' : 'bg-slate-700 justify-start'
          }`}
        >
          <span className="w-4 h-4 rounded-full bg-slate-950 shadow-sm" />
        </span>
      </button>
    </SpotlightCard>
  );
}

export const OptionsStep: FC<OptionsStepProps> = ({
  appName,
  installPath,
  installScope = 'perUser',
  requiredBytes,
  action = 'install',
  createDesktopShortcut,
  setCreateDesktopShortcut,
  createStartMenuShortcut,
  setCreateStartMenuShortcut,
  autoLaunchOnStartup,
  setAutoLaunchOnStartup,
  onBack,
  onInstall,
}) => {
  const requiredMb = Math.max(1, Math.ceil(requiredBytes / (1024 * 1024)));
  const ctaLabel =
    action === 'upgrade'
      ? 'Upgrade'
      : action === 'repair'
        ? 'Repair'
        : 'Install';

  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-4 h-full">
      <div className="space-y-3 my-auto">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <SlidersHorizontal size={16} className="text-cyan-400 shrink-0" />
              <span>Shortcuts &amp; Ready to Install</span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Choose integration options and click {ctaLabel} to begin setting up {appName}.
            </p>
          </div>
          <span className="text-[10px] font-mono text-slate-500">Step 4 / 4</span>
        </div>

        <div className="space-y-1.5">
          <SwitchRow
            label="Create Desktop shortcut"
            checked={createDesktopShortcut}
            onChange={setCreateDesktopShortcut}
          />
          <SwitchRow
            label="Create Start Menu shortcut"
            checked={createStartMenuShortcut}
            onChange={setCreateStartMenuShortcut}
          />
          <SwitchRow
            label="Launch automatically with Windows"
            checked={autoLaunchOnStartup}
            onChange={setAutoLaunchOnStartup}
          />
        </div>

        <div className="px-3 py-2.5 rounded-xl bg-slate-950/75 border border-white/[0.08] space-y-1">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5 text-emerald-300">
              <FolderCheck size={12} />
              <span>Install Summary</span>
            </span>
            <span>
              {installScope === 'perMachine' ? 'All users' : 'Current user'} • {requiredMb} MB
            </span>
          </div>
          <div className="text-[11px] font-mono text-slate-200 truncate" title={installPath}>
            {installPath}
          </div>
        </div>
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
          onClick={onInstall}
          className="px-6 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 hover:brightness-110 text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_20px_rgba(34,211,238,0.28)] flex items-center gap-1.5 group"
        >
          <span>{ctaLabel}</span>
          <ArrowRight size={14} className="group-hover:translate-x-0.5 transition-transform" />
        </button>
      </div>
    </div>
  );
};
