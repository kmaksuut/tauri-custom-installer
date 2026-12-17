import { Minus, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import type { FC } from 'react';
import { AppLogo } from './AppLogo';
import { sound } from './SoundEffects';

interface TitleBarProps {
  appName: string;
  isUninstallMode?: boolean;
  statusBadge?: string;
  soundOn: boolean;
  onToggleSound: () => void;
  onMinimize: () => void;
  onExit: () => void;
}

export const TitleBar: FC<TitleBarProps> = ({
  appName,
  isUninstallMode,
  statusBadge = 'READY',
  soundOn,
  onToggleSound,
  onMinimize,
  onExit,
}) => {
  return (
    <div
      data-tauri-drag-region
      className="relative z-20 h-10 w-full flex items-center justify-between px-4 border-b border-white/[0.08] bg-[#070b14]/65 backdrop-blur-xl select-none"
    >
      <div className="flex items-center gap-2.5 pointer-events-none">
        <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-cyan-500/20 to-violet-500/20 border border-cyan-400/30 flex items-center justify-center overflow-hidden">
          <AppLogo
            className="w-4 h-4 object-contain"
            fallback={<Sparkles size={13} className="text-cyan-300" />}
          />
        </div>
        <span className="text-xs font-semibold tracking-wide text-slate-100">
          {appName}{' '}
          <span className="text-slate-400 font-normal">
            {isUninstallMode ? 'Uninstaller' : 'Setup'}
          </span>
        </span>
        <span
          className={`px-1.5 py-0.5 rounded text-[9px] font-mono tracking-wider border ${
            isUninstallMode || statusBadge === 'HALTED'
              ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
              : statusBadge === 'VERIFIED'
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : 'bg-cyan-500/10 text-cyan-300 border-cyan-400/25'
          }`}
        >
          {statusBadge}
        </span>
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onToggleSound}
          onMouseEnter={() => sound.hover()}
          title={soundOn ? 'Mute spatial audio' : 'Enable spatial audio'}
          className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-white/[0.06] transition-colors"
        >
          {soundOn ? <Volume2 size={13} /> : <VolumeX size={13} />}
        </button>

        <button
          type="button"
          onClick={() => {
            sound.click();
            onMinimize();
          }}
          onMouseEnter={() => sound.hover()}
          aria-label="Minimize"
          className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
        >
          <Minus size={14} />
        </button>

        <button
          type="button"
          onClick={() => {
            sound.click();
            onExit();
          }}
          onMouseEnter={() => sound.hover()}
          aria-label="Close"
          className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/20 transition-colors"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
