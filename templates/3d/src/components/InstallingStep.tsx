import { Activity, Check, Cpu, XCircle } from 'lucide-react';
import type { FC } from 'react';
import type { InstallProgress } from '@tauri-custom-installer/client';
import { sound } from './SoundEffects';

interface InstallingStepProps {
  appName: string;
  progress: InstallProgress;
  onCancel: () => void;
}

const PIPELINE = [
  { key: 'verifying', label: 'Verify' },
  { key: 'extracting', label: 'Extract' },
  { key: 'creating_shortcuts', label: 'Shortcuts' },
  { key: 'registering', label: 'Register' },
] as const;

function getStageRank(stage: string): number {
  if (stage === 'verifying' || stage === 'idle') return 0;
  if (stage === 'extracting') return 1;
  if (stage === 'creating_shortcuts') return 2;
  if (stage === 'registering') return 3;
  return 4;
}

export const InstallingStep: FC<InstallingStepProps> = ({ appName, progress, onCancel }) => {
  const pct = Math.min(100, Math.max(0, Math.round(progress.percent || 0)));
  const speedMb = ((progress.speed_bps || 0) / (1024 * 1024)).toFixed(1);
  const etaSec = progress.eta_seconds ?? 0;
  const rank = getStageRank(progress.stage);

  return (
    <div className="flex flex-col justify-between h-full px-5 py-4 pointer-events-auto">
      <div className="space-y-3.5 my-auto">
        <div className="flex items-end justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-widest text-cyan-300">
              <Cpu size={11} className="animate-spin" />
              <span>Deploying Package</span>
            </div>
            <h2 className="text-lg font-bold text-white truncate max-w-[240px] mt-0.5">
              Installing {appName}
            </h2>
          </div>
          <div className="text-3xl font-black font-mono tabular-nums bg-gradient-to-b from-white to-cyan-300 bg-clip-text text-transparent">
            {pct}%
          </div>
        </div>

        {/* Glowing Plasma Progress Bar */}
        <div className="w-full h-2.5 rounded-full bg-slate-950/90 border border-white/10 p-0.5 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-400 to-emerald-400 transition-all duration-200 shadow-[0_0_14px_rgba(34,211,238,0.65)]"
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Live Telemetry Cards */}
        <div className="grid grid-cols-3 gap-2">
          <div className="px-2.5 py-2 rounded-xl bg-white/[0.03] border border-white/[0.07]">
            <div className="text-[9px] font-mono uppercase text-slate-400">Speed</div>
            <div className="text-xs font-mono font-bold text-cyan-200 tabular-nums mt-0.5">
              {speedMb} MB/s
            </div>
          </div>
          <div className="px-2.5 py-2 rounded-xl bg-white/[0.03] border border-white/[0.07]">
            <div className="text-[9px] font-mono uppercase text-slate-400">ETA</div>
            <div className="text-xs font-mono font-bold text-slate-100 tabular-nums mt-0.5">
              {etaSec > 0 ? `${etaSec}s` : '--'}
            </div>
          </div>
          <div className="px-2.5 py-2 rounded-xl bg-white/[0.03] border border-white/[0.07]">
            <div className="text-[9px] font-mono uppercase text-slate-400">Files</div>
            <div className="text-xs font-mono font-bold text-emerald-300 tabular-nums mt-0.5">
              {progress.files_completed}
              {progress.total_files > 0 ? `/${progress.total_files}` : ''}
            </div>
          </div>
        </div>

        {/* 4-Stage Pipeline */}
        <div className="grid grid-cols-4 gap-1.5">
          {PIPELINE.map((item, idx) => {
            const done = idx < rank;
            const active = idx === rank;
            return (
              <div
                key={item.key}
                className={`px-2 py-1.5 rounded-lg border text-[10px] font-mono flex items-center justify-center gap-1 transition-colors ${
                  done
                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                    : active
                      ? 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
                      : 'bg-white/[0.02] border-white/[0.05] text-slate-500'
                }`}
              >
                {done ? <Check size={10} /> : <Activity size={10} />}
                <span>{item.label}</span>
              </div>
            );
          })}
        </div>

        {/* Current File Readout */}
        <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/60 border border-white/[0.06] text-[10px] font-mono text-slate-400 truncate">
          {progress.current_file || 'Preparing payload stream...'}
        </div>
      </div>

      <div className="flex justify-end pt-3 border-t border-white/[0.08]">
        <button
          type="button"
          onClick={() => {
            sound.click();
            onCancel();
          }}
          className="px-3.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-rose-500/15 hover:border-rose-400/35 text-slate-300 hover:text-rose-200 text-xs font-medium transition-colors flex items-center gap-1.5"
        >
          <XCircle size={13} />
          <span>Cancel & Rollback</span>
        </button>
      </div>
    </div>
  );
};
