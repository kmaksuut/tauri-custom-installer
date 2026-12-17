import { Minus, X } from 'lucide-react';
import type { FC } from 'react';

interface TitleBarProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  onMinimize?: () => void;
}

export const TitleBar: FC<TitleBarProps> = ({ title, subtitle, onClose, onMinimize }) => {
  return (
    <div
      data-tauri-drag-region
      className="h-10 w-full flex items-center justify-between px-5 border-b border-white/[0.06] bg-slate-950/35 backdrop-blur-md select-none"
    >
      <div className="flex items-center gap-2 text-xs text-slate-300 pointer-events-none">
        <span className="font-medium text-slate-100">{title}</span>
        {subtitle && (
          <span className="text-[10px] font-mono text-slate-400 px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.06]">
            {subtitle}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1">
        {onMinimize && (
          <button
            type="button"
            onClick={onMinimize}
            aria-label="Minimize"
            title="Minimize"
            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] transition-colors"
          >
            <Minus size={14} />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          title="Close"
          className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/20 transition-colors"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
