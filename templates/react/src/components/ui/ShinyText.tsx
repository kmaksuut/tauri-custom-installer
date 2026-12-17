import type { FC, ReactNode } from 'react';

interface ShinyTextProps {
  children: ReactNode;
  className?: string;
}

/**
 * Animated specular highlight sweep over editorial headlines or badges.
 */
export const ShinyText: FC<ShinyTextProps> = ({ children, className = '' }) => {
  return (
    <span
      className={`tci-shiny-text inline-block bg-gradient-to-r from-slate-100 via-cyan-200 to-emerald-200 bg-clip-text text-transparent ${className}`}
    >
      {children}
    </span>
  );
};
