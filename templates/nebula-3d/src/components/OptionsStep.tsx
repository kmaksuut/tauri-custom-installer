import { ArrowLeft, ArrowRight, Folder, FolderOpen, HardDrive, ShieldAlert } from 'lucide-react';
import type { FC } from 'react';
import type { PathValidation } from '@tauri-custom-installer/client';
import { sound } from './SoundEffects';

interface OptionsStepProps {
  installPath: string;
  onPathChange: (path: string) => void;
  onBrowse: () => void;
  installScope: 'perUser' | 'perMachine';
  canChooseScope: boolean;
  onScopeChange: (scope: 'perUser' | 'perMachine') => void;
  validation: PathValidation | null;
  requiredBytes: number;
  desktopShortcut: boolean;
  onToggleDesktopShortcut: () => void;
  startMenuShortcut: boolean;
  onToggleStartMenuShortcut: () => void;
  autostart: boolean;
  onToggleAutostart: () => void;
  onBack: () => void;
  onInstall: () => void;
}

function ToggleRow({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        sound.click();
        onToggle();
      }}
      onMouseEnter={() => sound.hover()}
      className="w-full flex items-center justify-between px-3 py-1.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] transition-colors text-left"
    >
      <span className="text-[11px] text-slate-200">{label}</span>
      <span
        className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center ${
          checked ? 'bg-cyan-400/90 justify-end' : 'bg-slate-700 justify-start'
        }`}
      >
        <span className="w-3.5 h-3.5 rounded-full bg-slate-950 shadow-sm" />
      </span>
    </button>
  );
}

export const OptionsStep: FC<OptionsStepProps> = ({
  installPath,
  onPathChange,
  onBrowse,
  installScope,
  canChooseScope,
  onScopeChange,
  validation,
  requiredBytes,
  desktopShortcut,
  onToggleDesktopShortcut,
  startMenuShortcut,
  onToggleStartMenuShortcut,
  autostart,
  onToggleAutostart,
  onBack,
  onInstall,
}) => {
  const isValid = validation ? validation.is_valid : true;
  const availBytes = validation?.available_bytes ?? 0;
  const availGb = (availBytes / (1024 * 1024 * 1024)).toFixed(1);
  const reqMb = Math.max(1, Math.ceil(requiredBytes / (1024 * 1024)));
  const ratioPct = availBytes > 0 ? Math.min(100, Math.max(4, (requiredBytes / availBytes) * 100)) : 100;

  return (
    <div className="flex flex-col justify-between h-full px-5 py-3.5 pointer-events-auto">
      <div className="space-y-3 my-auto">
        <div>
          <h2 className="text-base font-bold text-white tracking-tight">Install Configuration</h2>
          <p className="text-[11px] text-slate-400">
            Choose destination directory and desktop integration.
          </p>
        </div>

        {/* Scope switcher when manifest.installMode === 'both' */}
        {canChooseScope && (
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white/[0.03] border border-white/[0.08]">
            {(['perUser', 'perMachine'] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                onClick={() => {
                  sound.click();
                  onScopeChange(scope);
                }}
                className={`py-1 rounded-lg text-[11px] font-medium transition-all ${
                  installScope === scope
                    ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {scope === 'perUser' ? 'Only for me (User)' : 'All users (Admin)'}
              </button>
            ))}
          </div>
        )}

        {/* Path Input */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div className="flex-1 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-white/10 focus-within:border-cyan-400/60 transition-colors">
              <Folder size={13} className="text-cyan-400 shrink-0" />
              <input
                type="text"
                value={installPath}
                onChange={(e) => onPathChange(e.target.value)}
                className="w-full bg-transparent text-[11px] font-mono text-slate-200 outline-none"
                aria-label="Destination folder"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                sound.click();
                onBrowse();
              }}
              onMouseEnter={() => sound.hover()}
              className="px-2.5 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px] font-medium text-cyan-200 transition-colors flex items-center gap-1 shrink-0"
            >
              <FolderOpen size={13} />
              <span>Browse</span>
            </button>
          </div>

          {/* Visual Capacity Bar */}
          <div className="px-0.5 space-y-1">
            <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
              <span className="flex items-center gap-1">
                <HardDrive size={11} className="text-cyan-400" />
                <span>{availGb} GB free</span>
              </span>
              <span>Need {reqMb} MB</span>
            </div>
            <div className="w-full h-1 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  isValid ? 'bg-gradient-to-r from-cyan-400 to-emerald-400' : 'bg-rose-500'
                }`}
                style={{ width: `${ratioPct}%` }}
              />
            </div>
          </div>

          {!isValid && (
            <div
              role="alert"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300"
            >
              <ShieldAlert size={13} className="shrink-0" />
              <span className="truncate">{validation?.error_message || 'Invalid install path.'}</span>
            </div>
          )}
        </div>

        {/* Toggles */}
        <div className="space-y-1.5">
          <ToggleRow
            label="Create Desktop shortcut"
            checked={desktopShortcut}
            onToggle={onToggleDesktopShortcut}
          />
          <ToggleRow
            label="Create Start Menu shortcut"
            checked={startMenuShortcut}
            onToggle={onToggleStartMenuShortcut}
          />
          <ToggleRow
            label="Launch automatically with Windows"
            checked={autostart}
            onToggle={onToggleAutostart}
          />
        </div>
      </div>

      <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={() => {
            sound.click();
            onBack();
          }}
          onMouseEnter={() => sound.hover()}
          className="px-3 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.07] text-slate-300 text-xs font-medium transition-colors flex items-center gap-1"
        >
          <ArrowLeft size={13} />
          <span>Back</span>
        </button>

        <button
          type="button"
          disabled={!isValid}
          onClick={() => {
            sound.warp();
            onInstall();
          }}
          onMouseEnter={() => sound.hover()}
          className="nebula-shimmer flex-1 py-2 px-4 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 hover:brightness-110 disabled:opacity-40 disabled:pointer-events-none text-slate-950 font-bold text-xs tracking-wide transition-all flex items-center justify-center gap-1.5"
        >
          <span>Install Now</span>
          <ArrowRight size={14} />
        </button>
      </div>
    </div>
  );
};
