import { useEffect, useState } from 'react';
import { ShieldAlert, Sparkles } from 'lucide-react';
import { InstallerApi } from '@tauri-custom-installer/client';
import { useInstaller } from '@tauri-custom-installer/client/react';
import { CompletedStep } from './components/CompletedStep';
import { InstallingStep } from './components/InstallingStep';
import { OptionsStep } from './components/OptionsStep';
import { RunningWarningStep } from './components/RunningWarningStep';
import { sound } from './components/SoundEffects';
import { StepRail } from './components/StepRail';
import { ThreeCanvas } from './components/ThreeCanvas';
import { TitleBar } from './components/TitleBar';
import { UninstallView } from './components/UninstallView';
import { WelcomeStep } from './components/WelcomeStep';
import defaultConfig from './installer.config.json';

export function App() {
  const {
    step,
    setStep,
    action,
    systemInfo,
    manifest,
    isUninstallMode,
    installPath,
    setInstallPath,
    browseInstallPath,
    installScope,
    setInstallScope,
    createDesktopShortcut,
    setCreateDesktopShortcut,
    createStartMenuShortcut,
    setCreateStartMenuShortcut,
    autoLaunchOnStartup,
    setAutoLaunchOnStartup,
    launchAfterInstall,
    setLaunchAfterInstall,
    runningProcesses,
    errorMessage,
    structuredError,
    progress,
    validation,
    startInstall,
    cancelInstall,
    terminateRunningAndInstall,
    launchApp,
    minimize,
    exit,
  } = useInstaller({
    appName: defaultConfig.appName,
    appId: defaultConfig.appId,
    appVersion: defaultConfig.appVersion,
    publisher: defaultConfig.publisher,
    executableName: defaultConfig.executableName,
    requiredBytes: defaultConfig.requiredBytes,
  });

  const [soundOn, setSoundOn] = useState(sound.isEnabled());
  const [pulseCount, setPulseCount] = useState(0);

  useEffect(() => {
    if (step === 'completed') {
      sound.success();
      setPulseCount((c) => c + 1);
    } else if (step === 'error' || step === 'cancelled') {
      sound.error();
    }
  }, [step]);

  const resolvedName = manifest?.appName || defaultConfig.appName;
  const resolvedVersion = manifest?.version || defaultConfig.appVersion;
  const resolvedPublisher = manifest?.publisher || defaultConfig.publisher;
  const activeStage = isUninstallMode
    ? 'uninstall'
    : step === 'installing'
      ? progress.stage || 'installing'
      : step;

  const statusBadge = isUninstallMode
    ? 'UNINSTALL'
    : step === 'completed'
      ? 'VERIFIED'
      : step === 'installing'
        ? 'DEPLOYING'
        : step === 'error' || step === 'cancelled'
          ? 'HALTED'
          : action === 'upgrade'
            ? 'UPGRADE'
            : action === 'repair'
              ? 'REPAIR'
              : 'READY';

  return (
    <div className="w-screen h-screen max-w-[680px] max-h-[450px] bg-transparent p-[6px]">
      <div className="relative w-full h-full bg-[#040711] border border-cyan-400/30 rounded-[18px] overflow-hidden flex flex-col font-sans select-none text-slate-100">
        {/* Real-time Shader & Crystal WebGL Scene */}
      <ThreeCanvas
        stage={activeStage}
        percent={progress.percent}
        pulseCount={pulseCount}
        onPulseTriggered={() => sound.pulse()}
      />

      {/* Frameless Top Bar */}
      <TitleBar
        appName={resolvedName}
        isUninstallMode={isUninstallMode}
        statusBadge={statusBadge}
        soundOn={soundOn}
        onToggleSound={() => setSoundOn(sound.toggle())}
        onMinimize={minimize}
        onExit={exit}
      />

      {/* Asymmetric Spatial Split Layout: Frosted Glass Console (Left) + Open 3D Stage (Right) */}
      <div className="relative z-10 flex-1 flex overflow-hidden">
        {/* Left Spatial Console (solid opaque surface — no glass bleed-through) */}
        <div className="w-[408px] h-full flex flex-col bg-[#070b14] border-r border-white/[0.08]">
          {!isUninstallMode && <StepRail step={step} />}

          <div className="flex-1 overflow-hidden">
            {isUninstallMode ? (
              <UninstallView
                appName={resolvedName}
                appId={manifest?.appId || defaultConfig.appId}
                executableName={manifest?.executableName || defaultConfig.executableName}
                installDir={installPath}
              />
            ) : (
              <>
                {step === 'welcome' && (
                  <WelcomeStep
                    appName={resolvedName}
                    version={resolvedVersion}
                    publisher={resolvedPublisher}
                    action={action}
                    existingVersion={systemInfo?.existing_version}
                    licenseText={manifest?.licenseText}
                    onNext={() => setStep('options')}
                    onFastInstall={() => void startInstall()}
                  />
                )}

                {step === 'options' && (
                  <OptionsStep
                    installPath={installPath}
                    onPathChange={(p) => void setInstallPath(p)}
                    onBrowse={() => void browseInstallPath()}
                    installScope={installScope}
                    canChooseScope={manifest?.installMode === 'both'}
                    onScopeChange={(scope) => void setInstallScope(scope)}
                    validation={validation}
                    requiredBytes={manifest?.uncompressedSizeBytes || defaultConfig.requiredBytes}
                    desktopShortcut={createDesktopShortcut}
                    onToggleDesktopShortcut={() => setCreateDesktopShortcut(!createDesktopShortcut)}
                    startMenuShortcut={createStartMenuShortcut}
                    onToggleStartMenuShortcut={() =>
                      setCreateStartMenuShortcut(!createStartMenuShortcut)
                    }
                    autostart={autoLaunchOnStartup}
                    onToggleAutostart={() => setAutoLaunchOnStartup(!autoLaunchOnStartup)}
                    onBack={() => setStep('welcome')}
                    onInstall={() => void startInstall()}
                  />
                )}

                {step === 'running_warning' && (
                  <RunningWarningStep
                    appName={resolvedName}
                    processNames={runningProcesses.process_names}
                    onTerminateAndInstall={() => void terminateRunningAndInstall()}
                    onBack={() => setStep('options')}
                  />
                )}

                {step === 'installing' && (
                  <InstallingStep
                    appName={resolvedName}
                    progress={progress}
                    onCancel={() => void cancelInstall()}
                  />
                )}

                {step === 'completed' && (
                  <CompletedStep
                    appName={resolvedName}
                    installPath={installPath}
                    launchAfterInstall={launchAfterInstall}
                    onToggleLaunchAfterInstall={setLaunchAfterInstall}
                    onFinish={launchAfterInstall ? () => void launchApp() : () => void exit()}
                  />
                )}

                {(step === 'error' || step === 'cancelled') && (
                  <div
                    className="flex flex-col justify-between h-full px-5 py-4 pointer-events-auto"
                    role="alert"
                  >
                    <div className="space-y-3 my-auto">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[10px] font-mono">
                        {structuredError?.code || (step === 'cancelled' ? 'CANCELLED' : 'ERROR')}
                      </span>
                      <h2 className="text-lg font-bold text-white">
                        {step === 'cancelled' ? 'Installation Cancelled' : 'Installation Stopped'}
                      </h2>
                      <p className="text-xs font-mono text-rose-200/90 leading-relaxed break-words">
                        {errorMessage || 'Installation was cancelled and rolled back safely.'}
                      </p>
                    </div>

                    <div className="space-y-2 pt-3 border-t border-white/[0.08]">
                      {structuredError?.code === 'ELEVATION_REQUIRED' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await InstallerApi.requestElevation();
                            await exit();
                          }}
                          className="w-full py-2 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5"
                        >
                          <ShieldAlert size={13} />
                          <span>Restart as Administrator (UAC)</span>
                        </button>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setStep('options')}
                          className="flex-1 py-2 px-3 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs"
                        >
                          Back to Options
                        </button>
                        <button
                          type="button"
                          onClick={() => void exit()}
                          className="py-2 px-4 rounded-xl border border-white/10 bg-white/[0.04] text-slate-300 hover:text-white text-xs"
                        >
                          Exit
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right Interactive 3D Showcase HUD Overlay */}
        <div className="flex-1 relative pointer-events-none flex flex-col justify-between p-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                sound.pulse();
                setPulseCount((c) => c + 1);
              }}
              className="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#0a1220] hover:bg-cyan-500/15 border border-white/10 hover:border-cyan-400/35 text-[10px] font-mono text-slate-300 hover:text-cyan-200 transition-all"
            >
              <Sparkles size={10} className="text-cyan-300" />
              <span>PULSE CORE</span>
            </button>
          </div>

          <div className="flex items-center justify-between text-[9px] font-mono tracking-wider text-slate-400/80">
            <span>DRAG OR CLICK CRYSTAL</span>
            {step === 'installing' && (
              <span className="text-cyan-300 tabular-nums">
                {Math.round(progress.percent || 0)}%
              </span>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

export default App;
