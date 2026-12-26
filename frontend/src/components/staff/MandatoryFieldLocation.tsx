import { useEffect, useRef, useState } from 'react';
import { MapPin, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import api from '@/services/api';

type TrackingState = 'off_duty' | 'starting' | 'active' | 'blocked' | 'unavailable';

const isTrackingShift = (): boolean => {
  const hour = Number(new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(new Date()));
  return hour >= 6 && hour < 18;
};

export default function MandatoryFieldLocation(): React.JSX.Element | null {
  const { user } = useAuth();
  const watchId = useRef<number | null>(null);
  const lastUploadAt = useRef(0);
  const uploading = useRef(false);
  const [state, setState] = useState<TrackingState>(() => isTrackingShift() ? 'starting' : 'off_duty');
  const [detail, setDetail] = useState('');
  const roles = [user?.role, ...(user?.roles || []).map((role) => typeof role === 'string' ? role : role.name)].filter(Boolean);
  const isFieldStaff = ['collector', 'technician'].some((role) => roles.includes(role));

  const upload = async (position: GeolocationPosition, force = false): Promise<void> => {
    if (uploading.current || (!force && Date.now() - lastUploadAt.current < 15000)) return;
    const reportedAccuracy = position.coords.accuracy;
    if (!Number.isFinite(reportedAccuracy) || reportedAccuracy > 100) {
      setDetail(`Location accuracy is approximately ${Math.round(reportedAccuracy)} m. Turn on Precise Location or High Accuracy and try outdoors or near a window.`);
      setState('blocked');
      return;
    }
    uploading.current = true;
    try {
      await api.put('/operations-map/my-live-location', {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy_meters: position.coords.accuracy,
      });
      lastUploadAt.current = Date.now();
      setDetail('');
      setState('active');
    } catch (requestError: any) {
      setDetail(requestError.response?.data?.message || 'SolarNet could not receive the current location. Check the internet connection and try again.');
      setState('unavailable');
    } finally {
      uploading.current = false;
    }
  };

  const requestFreshPosition = (force = false): void => {
    if (!navigator.geolocation) {
      setState('unavailable');
      return;
    }
    if (!isTrackingShift()) {
      setState('off_duty');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => { void upload(position, force); },
      (error) => { setDetail(error.code === error.PERMISSION_DENIED ? 'Precise location permission is blocked. Allow location for this site in the browser or app settings.' : 'A current GPS position could not be obtained. Turn on Location and High Accuracy, then try again.'); setState('blocked'); },
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
    );
  };

  useEffect(() => {
    if (!isFieldStaff) return undefined;

    const stopWatch = (): void => {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
    };
    const synchronizeShift = (): void => {
      if (!isTrackingShift()) {
        stopWatch();
        setState('off_duty');
        return;
      }
      if (!navigator.geolocation) {
        setState('unavailable');
        return;
      }
      if (watchId.current === null) {
        setState('starting');
        watchId.current = navigator.geolocation.watchPosition(
          (position) => { void upload(position); },
          (error) => { setDetail(error.code === error.PERMISSION_DENIED ? 'Precise location permission is blocked. Allow location for this site in the browser or app settings.' : 'Waiting for a precise GPS position. Turn on Location and High Accuracy.'); setState('blocked'); },
          { enableHighAccuracy: true, timeout: 30000, maximumAge: 10000 },
        );
      }
      requestFreshPosition();
    };

    synchronizeShift();
    const minuteRefresh = window.setInterval(synchronizeShift, 60000);
    const resumeRefresh = (): void => { if (document.visibilityState === 'visible') synchronizeShift(); };
    document.addEventListener('visibilitychange', resumeRefresh);
    window.addEventListener('online', synchronizeShift);
    let permissionStatus: PermissionStatus | null = null;
    const permissionChanged = (): void => synchronizeShift();
    if (navigator.permissions?.query) {
      void navigator.permissions.query({ name: 'geolocation' }).then((status) => {
        permissionStatus = status;
        status.addEventListener('change', permissionChanged);
      }).catch(() => undefined);
    }

    return () => {
      window.clearInterval(minuteRefresh);
      document.removeEventListener('visibilitychange', resumeRefresh);
      window.removeEventListener('online', synchronizeShift);
      permissionStatus?.removeEventListener('change', permissionChanged);
      stopWatch();
    };
  }, [isFieldStaff]);

  if (!isFieldStaff || state === 'off_duty') return null;
  if (state === 'active') {
    return <div role="status" className="fixed bottom-3 left-3 z-[70] flex max-w-[calc(100vw-1.5rem)] items-center gap-2 rounded-full border border-emerald-400/50 bg-emerald-950/90 px-3 py-2 text-xs font-semibold text-emerald-100 shadow-lg backdrop-blur lg:left-[17rem]">
      <MapPin className="h-4 w-4 animate-pulse" />
      <span>Work location active</span>
    </div>;
  }

  return <div role="status" className="fixed bottom-3 left-3 z-[70] flex max-w-[calc(100vw-1.5rem)] items-center gap-2 rounded-xl border border-amber-400/50 bg-slate-950/90 px-3 py-2 text-xs text-amber-100 shadow-lg backdrop-blur lg:left-[17rem]">
    <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" />
    <span className="min-w-0">{state === 'starting' ? 'GPS is checking in the background.' : detail || 'GPS is unavailable; transactions remain available.'}</span>
    {state !== 'starting' && <button type="button" onClick={() => { setState('starting'); requestFreshPosition(true); }} className="shrink-0 rounded-md bg-amber-400 px-2 py-1 font-bold text-slate-950 hover:bg-amber-300">Retry</button>}
  </div>;
}
