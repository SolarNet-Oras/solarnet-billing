import { useEffect, useState } from 'react';

type StandaloneNavigator = Navigator & { standalone?: boolean };

/**
 * Detect a phone/tablet even when the browser is requesting the desktop site.
 * The role check is performed by the caller so office/admin workspaces are not
 * unexpectedly changed to the compact field layout.
 */
export const isFieldMobileDevice = (): boolean => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;

  const userAgent = navigator.userAgent || '';
  const mobileUserAgent = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(userAgent);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
    || Boolean((navigator as StandaloneNavigator).standalone);
  const coarseTouch = navigator.maxTouchPoints > 0
    && Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  // A phone/tablet in Chrome's "Desktop site" mode can expose a desktop UA
  // and a wide CSS viewport, but it still reports touch as the primary pointer.
  return mobileUserAgent || standalone || coarseTouch;
};

export function useFieldMobileLayout(enabled: boolean): boolean {
  const [mobile, setMobile] = useState<boolean>(() => enabled && isFieldMobileDevice());

  useEffect(() => {
    const update = (): void => setMobile(enabled && isFieldMobileDevice());
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [enabled]);

  useEffect(() => {
    const root = document.documentElement;
    if (enabled && mobile) root.dataset.solarFieldMobile = 'true';
    else delete root.dataset.solarFieldMobile;
    return () => { delete root.dataset.solarFieldMobile; };
  }, [enabled, mobile]);

  return mobile;
}
