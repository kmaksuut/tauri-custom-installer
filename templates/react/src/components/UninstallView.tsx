import { AlertCircle, CheckCircle, Trash2 } from 'lucide-react';
import type { FC } from 'react';
import { useUninstall } from '@tauri-custom-installer/client/react';
import { SpotlightCard } from './ui/SpotlightCard';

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
  } = useUninstall({
    appName,
    appId,
    executableName,
    installDir,
  });

  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-5 h-full">
      {step === 'confirm' && (
        <>
          <div className="space-y-4 my-auto">
            <SpotlightCard className="p-4" spotlightColor="rgba(244, 63, 94, 0.2)">
              <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-400/35 flex items-center justify-center text-rose-300 mb-3">
                <Trash2 size={22} />
              </div>
              <h2 className="text-lg font-bold text-white">Uninstall {appName}?</h2>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                This safely removes installed binaries, Desktop/Start Menu shortcuts, and Windows Registry records.
              </p>
            </SpotlightCard>

            <SpotlightCard className="px-3.5 py-2.5" spotlightColor="rgba(244, 63, 94, 0.16)">
              <button
                type="button"
                onClick={() => setPurgeUserData(!purgeUserData)}
                className="w-full flex items-center justify-between text-left"
              >
                <span className="text-xs text-slate-200">Delete application settings and cache</span>
                <span
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center ${
                    purgeUserData ? 'bg-rose-400 justify-end' : 'bg-slate-700 justify-start'
                  }`}
                >
                  <span className="w-3.5 h-3.5 rounded-full bg-slate-950" />
                </span>
              </button>
            </SpotlightCard>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-xs font-medium text-slate-300 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void startUninstall()}
              className="px-5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs transition-all shadow-[0_0_20px_rgba(244,63,94,0.28)]"
            >
              Uninstall Application
            </button>
          </div>
        </>
      )}

      {step === 'running_warning' && (
        <>
          <div className="my-auto space-y-3">
            <AlertCircle size={32} className="text-amber-400" />
            <h2 className="text-lg font-bold text-white">{appName} is still running</h2>
            <p className="text-xs text-slate-300">
              Close the running process to proceed cleanly with uninstallation.
            </p>
          </div>
          <div className="flex items-center justify-between pt-4 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="px-4 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void terminateRunningAndUninstall()}
              className="px-5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs"
            >
              Close & Uninstall
            </button>
          </div>
        </>
      )}

      {step === 'uninstalling' && (
        <div className="my-auto space-y-3">
          <h2 className="text-base font-bold text-white">Uninstalling {appName}...</h2>
          <div className="w-full h-3 rounded-full bg-slate-900 border border-white/10 p-0.5 overflow-hidden">
            <div
              className="h-full rounded-full bg-rose-500 transition-all duration-200"
              style={{ width: `${Math.round(progress.percent || 0)}%` }}
            />
          </div>
          <p className="text-xs text-slate-400 font-mono">{progress.message}</p>
        </div>
      )}

      {step === 'completed' && (
        <>
          <div className="my-auto space-y-3">
            <CheckCircle size={34} className="text-emerald-400" />
            <h2 className="text-lg font-bold text-white">Uninstallation Complete</h2>
            <p className="text-xs text-slate-300">
              {appName} was removed cleanly from your computer.
            </p>
          </div>
          <div className="flex justify-end pt-4 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="px-5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
            >
              Close
            </button>
          </div>
        </>
      )}

      {step === 'error' && (
        <>
          <div className="my-auto space-y-2" role="alert">
            <h2 className="text-lg font-bold text-rose-300">Uninstall Failed</h2>
            <p className="text-xs font-mono text-rose-200 break-words">{errorMessage}</p>
          </div>
          <div className="flex justify-end pt-4 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => exit()}
              className="px-5 py-2 rounded-xl bg-white/10 text-white text-xs font-semibold"
            >
              Close
            </button>
          </div>
        </>
      )}
    </div>
  );
};
