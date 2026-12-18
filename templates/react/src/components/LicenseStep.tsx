import { ArrowLeft, ArrowRight, Check, FileText } from 'lucide-react';
import type { FC } from 'react';
import { SpotlightCard } from './ui/SpotlightCard';

interface LicenseStepProps {
  appName: string;
  publisher: string;
  licenseText?: string | null;
  licenseAccepted: boolean;
  setLicenseAccepted: (val: boolean) => void;
  onBack: () => void;
  onNext: () => void;
}

function buildDefaultLicense(appName: string, publisher: string): string {
  return [
    `End-User Software License Agreement — ${appName}`,
    `Copyright (c) ${new Date().getFullYear()} ${publisher}. All rights reserved.`,
    '',
    `Permission is hereby granted, free of charge, to any person obtaining a copy of ${appName} and associated documentation files (the "Software"), to deal in the Software cleanly in accordance with the terms provided by ${publisher}.`,
    '',
    '1. Installation & Updates',
    'This installer uses cryptographically verified Single-File SFX packaging with transactional rollback. Existing configuration files outside the application directory are preserved unless removed during uninstallation.',
    '',
    '2. Warranty Disclaimer',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.',
  ].join('\n');
}

export const LicenseStep: FC<LicenseStepProps> = ({
  appName,
  publisher,
  licenseText,
  licenseAccepted,
  setLicenseAccepted,
  onBack,
  onNext,
}) => {
  const resolvedLicense =
    licenseText && licenseText.trim().length > 0
      ? licenseText
      : buildDefaultLicense(appName, publisher);

  return (
    <div className="flex-1 flex flex-col justify-between px-6 py-4 h-full">
      <div className="space-y-3 my-auto">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <FileText size={16} className="text-cyan-400 shrink-0" />
              <span>License Agreement</span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Please review and accept the license terms before installing {appName}.
            </p>
          </div>
          <span className="text-[10px] font-mono text-slate-500">Step 2 / 4</span>
        </div>

        <SpotlightCard className="p-3">
          <div
            className="h-[164px] overflow-y-auto pr-2 font-mono text-[11px] text-slate-300 leading-relaxed whitespace-pre-wrap select-text"
            tabIndex={0}
            aria-label="License agreement text"
          >
            {resolvedLicense}
          </div>
        </SpotlightCard>

        <SpotlightCard
          className="px-3.5 py-2.5"
          spotlightColor={licenseAccepted ? 'rgba(16, 185, 129, 0.2)' : 'rgba(34, 211, 238, 0.16)'}
        >
          <button
            type="button"
            role="checkbox"
            aria-checked={licenseAccepted}
            onClick={() => setLicenseAccepted(!licenseAccepted)}
            className="w-full flex items-center gap-2.5 text-left"
          >
            <span
              className={`w-4.5 h-4.5 rounded-md border flex items-center justify-center shrink-0 transition-all ${
                licenseAccepted
                  ? 'bg-emerald-400 border-emerald-300 text-slate-950 shadow-[0_0_12px_rgba(16,185,129,0.4)]'
                  : 'bg-slate-900 border-white/20 text-transparent'
              }`}
            >
              <Check size={12} strokeWidth={3} />
            </span>
            <span className="text-xs font-medium text-slate-200">
              I accept the terms in the License Agreement
            </span>
          </button>
        </SpotlightCard>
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
          onClick={onNext}
          disabled={!licenseAccepted}
          className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 hover:brightness-110 disabled:opacity-40 disabled:pointer-events-none text-slate-950 font-bold text-xs tracking-wide transition-all shadow-[0_0_20px_rgba(34,211,238,0.28)] flex items-center gap-1.5 group"
        >
          <span>Next</span>
          <ArrowRight size={14} className="group-hover:translate-x-0.5 transition-transform" />
        </button>
      </div>
    </div>
  );
};
