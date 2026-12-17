import type { FC } from 'react';

interface AuroraBackgroundProps {
  accent?: 'cyan' | 'emerald' | 'amber' | 'rose';
}

export const AuroraBackground: FC<AuroraBackgroundProps> = ({ accent = 'cyan' }) => {
  const primaryGlow =
    accent === 'emerald'
      ? 'bg-emerald-500/20'
      : accent === 'amber'
        ? 'bg-amber-500/20'
        : accent === 'rose'
          ? 'bg-rose-500/20'
          : 'bg-cyan-500/20';

  const secondaryGlow =
    accent === 'emerald'
      ? 'bg-teal-500/15'
      : accent === 'amber'
        ? 'bg-orange-500/15'
        : accent === 'rose'
          ? 'bg-pink-500/15'
          : 'bg-emerald-500/15';

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden z-0" aria-hidden="true">
      <div className="absolute inset-0 tci-dot-grid opacity-55" />
      <div
        className={`tci-aurora-a absolute -top-28 -left-20 w-80 h-80 rounded-full blur-3xl transition-colors duration-700 ${primaryGlow}`}
      />
      <div
        className={`tci-aurora-b absolute -bottom-28 -right-16 w-80 h-80 rounded-full blur-3xl transition-colors duration-700 ${secondaryGlow}`}
      />
      <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#060911]/35 to-[#060911]/85" />
    </div>
  );
};
