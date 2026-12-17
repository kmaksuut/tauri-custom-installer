import { Loader2, XCircle } from 'lucide-react';
import type { FC } from 'react';
import type { InstallProgress } from '@tauri-custom-installer/client';
import { SpotlightCard } from './ui/SpotlightCard';

interface InstallingStepProps {
  appName: string;
  progress: InstallProgress;
  onCancel?: () => void;
}

export const InstallingStep: FC<InstallingStepProps> = ({ appName, progress, onCancel }) => {
  const percent = Math.min(100, Math.max(0, Math.round(progress.percent || 0)));
  const speedMb = ((progress.speed_bps || 0) / (1024 * 1024)).toFixed(1);
  const eta = progress.eta_seconds ?? 0;

  const stageLabel =
    progress.stage === 'verifying'
      ? 'Verifying cryptographic package integrity...'
      : progress.stage === 'extracting'
        ? 'Streaming and extracting components...'
        : progress.stage === 'creating_shortcuts'
          ? 'Creating Windows Desktop & Start Menu shortcuts...'
          : progress.stage === 'registering'
            ? 'Writing installation & uninstaller metadata...'
            : 'Finalizing installation...';

  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-5 h-full">
      <div className="my-auto space-y-4">
        <div className="flex items-end justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-cyan-300">
              <Loader2 size={11} className="animate-spin" />
              <span>Deploying</span>
            </div>
            <h2 className="text-lg font-bold text-white mt-0.5 truncate max-w-[280px]">
              Installing {appName}
            </h2>
          </div>
          <span className="text-3xl font-black font-mono tabular-nums text-cyan-300">
            {percent}%
          </span>
        </div>

        {/* Dual-Shimmer Glowing Progress Bar */}
        <div className="space-y-1.5">
          <div className="w-full h-3 rounded-full bg-slate-900 border border-white/10 p-0.5 overflow-hidden relative">
            <div
              className="tci-progress-sheen relative h-full rounded-full bg-gradient-to-r from-cyan-400 via-teal-400 to-emerald-400 transition-all duration-200 shadow-[0_0_16px_rgba(34,211,238,0.5)] overflow-hidden"
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-300">{stageLabel}</p>
        </div>

        {/* Live Telemetry Chips */}
        <div className="grid grid-cols-3 gap-2.5">
          <SpotlightCard className="px-3 py-2">
            <div className="text-[9px] font-mono uppercase text-slate-400">Speed</div>
            <div className="text-xs font-mono font-bold text-cyan-200 tabular-nums mt-0.5">
              {speedMb} MB/s
            </div>
          </SpotlightCard>
          <SpotlightCard className="px-3 py-2">
            <div className="text-[9px] font-mono uppercase text-slate-400">ETA</div>
            <div className="text-xs font-mono font-bold text-slate-100 tabular-nums mt-0.5">
              {eta > 0 ? `${eta}s` : '--'}
            </div>
          </SpotlightCard>
          <SpotlightCard className="px-3 py-2">
            <div className="text-[9px] font-mono uppercase text-slate-400">Files</div>
            <div className="text-xs font-mono font-bold text-emerald-300 tabular-nums mt-0.5">
              {progress.files_completed}
              {progress.total_files > 0 ? `/${progress.total_files}` : ''}
            </div>
          </SpotlightCard>
        </div>

        <div className="px-3 py-1.5 rounded-lg bg-slate-950/70 border border-white/[0.06] text-[11px] text-slate-400 font-mono truncate">
          {progress.current_file || 'Preparing extraction pipeline...'}
        </div>
      </div>

      <div className="flex items-center justify-end pt-4 border-t border-white/[0.08]">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-rose-500/15 hover:border-rose-400/35 text-xs font-medium text-slate-300 hover:text-rose-200 transition-colors flex items-center gap-1.5"
          >
            <XCircle size={13} />
            <span>Cancel</span>
          </button>
        )}
      </div>
    </div>
  );
};
