import { AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react';
import type { FC } from 'react';
import { useUninstall } from '@tauri-custom-installer/client/react';
import { sound } from './SoundEffects';

interface UninstallViewProps {
  appName: string;
  appId: string;
  executableName: string;
  installDir: string;
}

export const UninstallView: FC<UninstallViewProps> = ({
  appName,
  appId,
  executableName,
  installDir,
}) => {
  const {
    step,
    purgeUserData,
    setPurgeUserData,
    progress,
    errorMessage,
    startUninstall,
    terminateRunningAndUninstall,
    exit,
  } = useUninstall({ appName, appId, executableName, installDir });

  return (
    <div className="flex flex-col justify-between h-full px-5 py-4 pointer-events-auto">
      {step === 'confirm' && (
        <>
          <div className="space-y-3 my-auto">
            <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-400/35 flex items-center justify-center text-rose-300">
              <Trash2 size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Uninstall {appName}?</h2>
              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                Removes application binaries, shortcuts, and Windows Registry entries created by setup.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                sound.click();
                setPurgeUserData(!purgeUserData);
              }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-left"
            >
              <span className="text-[11px] text-slate-200">Delete user settings and cache files</span>
              <span
                className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center ${
                  purgeUserData ? 'bg-rose-400 justify-end' : 'bg-slate-700 justify-start'
                }`}
              >
                <span className="w-3.5 h-3.5 rounded-full bg-slate-950" />
              </span>
            </button>
          </div>
          <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-slate-300 text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                sound.warp();
                void startUninstall();
              }}
              className="flex-1 py-2 px-4 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs transition-all"
            >
              Uninstall {appName}
            </button>
          </div>
        </>
      )}

      {step === 'running_warning' && (
        <>
          <div className="space-y-3 my-auto">
            <AlertTriangle size={28} className="text-amber-400" />
            <h2 className="text-lg font-bold text-white">{appName} Is Running</h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Close the running instance before removing application files.
            </p>
          </div>
          <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-slate-300 text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                sound.warp();
                void terminateRunningAndUninstall();
              }}
              className="flex-1 py-2 px-4 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs"
            >
              Close App & Uninstall
            </button>
          </div>
        </>
      )}

      {step === 'uninstalling' && (
        <div className="space-y-3 my-auto">
          <h2 className="text-base font-bold text-white">Removing {appName}...</h2>
          <div className="w-full h-2.5 rounded-full bg-slate-950/90 border border-white/10 p-0.5 overflow-hidden">
            <div
              className="h-full rounded-full bg-rose-500 transition-all duration-200"
              style={{ width: `${Math.round(progress.percent || 0)}%` }}
            />
          </div>
          <p className="text-[11px] font-mono text-slate-400">{progress.message || 'Cleaning up...'}</p>
        </div>
      )}

      {step === 'completed' && (
        <>
          <div className="space-y-2.5 my-auto">
            <CheckCircle2 size={30} className="text-emerald-400" />
            <h2 className="text-lg font-bold text-white">Uninstallation Complete</h2>
            <p className="text-xs text-slate-300">{appName} has been removed from this computer.</p>
          </div>
          <div className="pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="w-full py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-xs"
            >
              Close
            </button>
          </div>
        </>
      )}

      {step === 'error' && (
        <>
          <div className="space-y-2 my-auto" role="alert">
            <h2 className="text-lg font-bold text-rose-300">Uninstall Failed</h2>
            <p className="text-xs font-mono text-rose-200/90 break-words">{errorMessage}</p>
          </div>
          <div className="pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="w-full py-2.5 px-4 rounded-xl bg-white/10 text-white text-xs font-semibold"
            >
              Close
            </button>
          </div>
        </>
      )}
    </div>
  );
};
