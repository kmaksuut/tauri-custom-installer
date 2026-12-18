import { useState } from 'react';
import type { FC, ReactNode } from 'react';

interface AppLogoProps {
  className?: string;
  fallback: ReactNode;
}

/**
 * Displays `/app-icon.png` (injected during `tci build` from `src-tauri/icons`)
 * with a clean vector fallback when running standalone in browser dev mode.
 */
export const AppLogo: FC<AppLogoProps> = ({ className, fallback }) => {
  const [failed, setFailed] = useState(false);
  if (failed) return <>{fallback}</>;
  return (
    <img
      src="/app-icon.png"
      alt=""
      draggable={false}
      className={className}
      onError={() => setFailed(true)}
    />
  );
};
