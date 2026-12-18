import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { InstallerApi } from '@tauri-custom-installer/client';
import { useInstaller } from '@tauri-custom-installer/client/react';
import { CompletedStep } from './components/CompletedStep';
import { DestinationStep } from './components/DestinationStep';
import { InstallingStep } from './components/InstallingStep';
import { LicenseStep } from './components/LicenseStep';
import { OptionsStep } from './components/OptionsStep';
import { RunningWarningStep } from './components/RunningWarningStep';
import { TitleBar } from './components/TitleBar';
import { AuroraBackground } from './components/ui/AuroraBackground';
import { ClickSpark } from './components/ui/ClickSpark';
import { ElectricBorder } from './components/ui/ElectricBorder';
import { SpotlightCard } from './components/ui/SpotlightCard';
import { StepIndicator } from './components/ui/StepIndicator';
import { UninstallView } from './components/UninstallView';
import { WelcomeStep } from './components/WelcomeStep';
import installerConfig from './installer.config.json';

const APP_NAME = installerConfig.appName;
const APP_ID = installerConfig.appId;
const APP_VERSION = installerConfig.appVersion;
const PUBLISHER = installerConfig.publisher;
const EXECUTABLE_NAME = installerConfig.executableName;
const REQUIRED_BYTES = installerConfig.requiredBytes;

export function App() {
  const {
    step,
    setStep,
    action,
    systemInfo,
    isUninstallMode,
    manifest,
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
    licenseAccepted,
    setLicenseAccepted,
    runningProcesses,
    validation,
    progress,
    errorMessage,
    structuredError,
    startInstall,
    cancelInstall,
    terminateRunningAndInstall,
    launchApp,
    minimize,
    exit,
  } = useInstaller({
    appName: APP_NAME,
    appId: APP_ID,
    appVersion: APP_VERSION,
    publisher: PUBLISHER,
    executableName: EXECUTABLE_NAME,
    requiredBytes: REQUIRED_BYTES,
  });

  const [optionsPage, setOptionsPage] = useState<'destination' | 'ready'>('destination');

  const resolvedName = manifest?.appName || APP_NAME;
  const resolvedVersion = manifest?.version || APP_VERSION;
  const resolvedPublisher = manifest?.publisher || PUBLISHER;

  const titleSubtitle = isUninstallMode
    ? 'UNINSTALL'
    : step === 'welcome'
      ? 'WELCOME'
      : step === 'license'
        ? 'LICENSE'
        : step === 'options'
          ? optionsPage === 'destination'
            ? 'DESTINATION'
            : 'READY'
          : step.toUpperCase();

  // Dynamic ElectricBorder & Aurora state palette
  const borderTheme = isUninstallMode
    ? { color: '#f43f5e', secondary: '#fb7185', speed: 1.0, intensity: 1.0, accent: 'rose' as const }
    : step === 'completed'
      ? { color: '#34d399', secondary: '#2dd4bf', speed: 0.9, intensity: 0.95, accent: 'emerald' as const }
      : step === 'running_warning'
        ? { color: '#f59e0b', secondary: '#fbbf24', speed: 1.4, intensity: 1.15, accent: 'amber' as const }
        : step === 'error' || step === 'cancelled'
          ? { color: '#f43f5e', secondary: '#fb7185', speed: 0.75, intensity: 0.9, accent: 'rose' as const }
          : step === 'installing'
            ? { color: '#22d3ee', secondary: '#34d399', speed: 2.15, intensity: 1.35, accent: 'cyan' as const }
            : { color: '#22d3ee', secondary: '#10b981', speed: 1.1, intensity: 1.0, accent: 'cyan' as const };

  return (
    <ElectricBorder
      color={borderTheme.color}
      secondaryColor={borderTheme.secondary}
      speed={borderTheme.speed}
      intensity={borderTheme.intensity}
      className="w-screen h-screen max-w-[680px] max-h-[450px] bg-transparent font-sans text-slate-100"
    >
      <ClickSpark color={borderTheme.color}>
        <AuroraBackground accent={borderTheme.accent} />

        <div className="relative z-10 flex-1 flex h-full overflow-hidden">
          {/* Left Vertical Brand & Step Sidebar */}
          <StepIndicator
            appName={resolvedName}
            version={resolvedVersion}
            action={action}
            step={step}
            optionsPage={optionsPage}
            isUninstallMode={isUninstallMode}
          />

          {/* Main Right Workspace */}
          <div className="flex-1 flex flex-col min-w-0 h-full">
            <TitleBar
              title={isUninstallMode ? `${resolvedName} Uninstaller` : `${resolvedName} Setup`}
              subtitle={titleSubtitle}
              onMinimize={minimize}
              onClose={exit}
            />

            <main className="flex-1 flex flex-col overflow-hidden" role="main">
              {isUninstallMode ? (
                <UninstallView
                  appName={resolvedName}
                  appId={manifest?.appId || APP_ID}
                  executableName={manifest?.executableName || EXECUTABLE_NAME}
                  installDir={installPath}
                />
              ) : (
                <>
                  {step === 'welcome' && (
                    <WelcomeStep
                      appName={resolvedName}
                      appVersion={resolvedVersion}
                      publisher={resolvedPublisher}
                      action={action}
                      existingVersion={systemInfo?.existing_version}
                      onCancel={() => void exit()}
                      onNext={() => setStep('license')}
                    />
                  )}

                  {step === 'license' && (
                    <LicenseStep
                      appName={resolvedName}
                      publisher={resolvedPublisher}
                      licenseText={manifest?.licenseText}
                      licenseAccepted={licenseAccepted}
                      setLicenseAccepted={setLicenseAccepted}
                      onBack={() => setStep('welcome')}
                      onNext={() => {
                        setOptionsPage('destination');
                        setStep('options');
                      }}
                    />
                  )}

                  {step === 'options' && optionsPage === 'destination' && (
                    <DestinationStep
                      installPath={installPath}
                      setInstallPath={(p) => void setInstallPath(p)}
                      onBrowse={() => void browseInstallPath()}
                      installScope={installScope}
                      canChooseScope={manifest?.installMode === 'both'}
                      onScopeChange={(scope) => void setInstallScope(scope)}
                      validation={validation}
                      requiredBytes={manifest?.uncompressedSizeBytes || REQUIRED_BYTES}
                      onBack={() => setStep('license')}
                      onNext={() => setOptionsPage('ready')}
                    />
                  )}

                  {step === 'options' && optionsPage === 'ready' && (
                    <OptionsStep
                      appName={resolvedName}
                      installPath={installPath}
                      installScope={installScope}
                      requiredBytes={manifest?.uncompressedSizeBytes || REQUIRED_BYTES}
                      action={action}
                      createDesktopShortcut={createDesktopShortcut}
                      setCreateDesktopShortcut={setCreateDesktopShortcut}
                      createStartMenuShortcut={createStartMenuShortcut}
                      setCreateStartMenuShortcut={setCreateStartMenuShortcut}
                      autoLaunchOnStartup={autoLaunchOnStartup}
                      setAutoLaunchOnStartup={setAutoLaunchOnStartup}
                      onBack={() => setOptionsPage('destination')}
                      onInstall={() => void startInstall()}
                    />
                  )}

                  {step === 'running_warning' && (
                    <RunningWarningStep
                      appName={resolvedName}
                      processNames={runningProcesses.process_names}
                      onTerminateAndContinue={() => void terminateRunningAndInstall()}
                      onCancel={() => {
                        setOptionsPage('ready');
                        setStep('options');
                      }}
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
                      setLaunchAfterInstall={setLaunchAfterInstall}
                      onFinish={launchAfterInstall ? () => void launchApp() : () => void exit()}
                    />
                  )}

                  {(step === 'error' || step === 'cancelled') && (
                    <div
                      className="flex-1 flex flex-col justify-between px-6 py-5 h-full"
                      role="alert"
                    >
                      <div className="my-auto space-y-3">
                        <SpotlightCard className="p-4" spotlightColor="rgba(244, 63, 94, 0.2)">
                          <span className="inline-block px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[10px] font-mono mb-2">
                            {structuredError?.code || (step === 'cancelled' ? 'CANCELLED' : 'ERROR')}
                          </span>
                          <h2 className="text-lg font-bold text-white">
                            {step === 'cancelled'
                              ? 'Installation Cancelled'
                              : 'Installation Stopped'}
                          </h2>
                          <p className="text-xs font-mono text-rose-200/90 mt-1.5 leading-relaxed break-words">
                            {errorMessage || 'Installation was safely rolled back.'}
                          </p>
                        </SpotlightCard>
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
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setOptionsPage('ready');
                              setStep('options');
                            }}
                            className="flex-1 py-2 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs"
                          >
                            Return to Setup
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
            </main>
          </div>
        </div>
      </ClickSpark>
    </ElectricBorder>
  );
}

export default App;
