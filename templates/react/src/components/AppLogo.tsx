import { useState } from 'react';
import type { FC, ReactNode } from 'react';

interface AppLogoProps {
  className?: string;
  fallback: ReactNode;
}

/**
 * Shows the application's logo (`app-icon.png`, injected by `tci build` from
 * `src-tauri/icons`) and falls back to a glyph when it is unavailable (e.g. dev mode).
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
