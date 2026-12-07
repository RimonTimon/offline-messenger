export type CameraFacing = 'environment' | 'user';

export interface AcquireCameraOptions {
  audio?: boolean | MediaTrackConstraints;
  videoConstraints?: MediaTrackConstraints;
  excludeDeviceId?: string;
}

const FRONT_LABEL_RE = /(front|user|selfie|facetime|integrated|webcam)/i;
const BACK_LABEL_RE = /(back|rear|environment|world|main|wide|ultra)/i;

function isPermissionError(err: unknown): boolean {
  const name = (err as { name?: string })?.name || '';
  return name === 'NotAllowedError' || name === 'PermissionDeniedError';
}

/**
 * Reliable front/back camera acquisition for Android WebView, mobile browsers, and desktop.
 * Always stops old tracks BEFORE calling this helper on Android devices where only one sensor
 * can be active at a time.
 *
 * Strategy:
 * 1. Request exact facingMode ('user' or 'environment').
 * 2. Fallback to enumerateDevices() matching label or picking a deviceId different from excludeDeviceId.
 * 3. Fallback to ideal facingMode.
 * 4. Final fallback to generic video: true (single-camera devices).
 */
export async function acquireCameraStream(
  facing: CameraFacing,
  options: AcquireCameraOptions = {}
): Promise<MediaStream> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Camera access is not supported on this device or requires HTTPS.');
  }

  const audio = options.audio ?? false;
  const baseVideo: MediaTrackConstraints = options.videoConstraints ? { ...options.videoConstraints } : {};
  const excludeDeviceId = options.excludeDeviceId;

  // 1. Exact facingMode
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        ...baseVideo,
        facingMode: { exact: facing },
      },
      audio,
    });
  } catch (err) {
    if (isPermissionError(err)) throw err;
  }

  // 2. Enumerate videoinput devices and match front/back label or alternate deviceId
  try {
    if (navigator.mediaDevices.enumerateDevices) {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
      if (videoInputs.length > 0) {
        const targetRegex = facing === 'user' ? FRONT_LABEL_RE : BACK_LABEL_RE;
        const matched =
          videoInputs.find((d) => d.deviceId !== excludeDeviceId && targetRegex.test(d.label || '')) ||
          videoInputs.find((d) => targetRegex.test(d.label || '')) ||
          (excludeDeviceId ? videoInputs.find((d) => d.deviceId !== excludeDeviceId) : undefined);

        if (matched?.deviceId) {
          try {
            return await navigator.mediaDevices.getUserMedia({
              video: {
                ...baseVideo,
                deviceId: { exact: matched.deviceId },
              },
              audio,
            });
          } catch (err) {
            if (isPermissionError(err)) throw err;
          }
        }
      }
    }
  } catch (err) {
    if (isPermissionError(err)) throw err;
  }

  // 3. Ideal facingMode
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        ...baseVideo,
        facingMode: { ideal: facing },
      },
      audio,
    });
  } catch (err) {
    if (isPermissionError(err)) throw err;
  }

  // 4. Generic fallback (e.g. single-camera laptop/tablet)
  return navigator.mediaDevices.getUserMedia({
    video: Object.keys(baseVideo).length > 0 ? baseVideo : true,
    audio,
  });
}

export function getActiveVideoDeviceId(stream: MediaStream | null | undefined): string | undefined {
  const track = stream?.getVideoTracks?.()[0];
  if (!track || typeof track.getSettings !== 'function') return undefined;
  const settings = track.getSettings();
  return typeof settings?.deviceId === 'string' && settings.deviceId.length > 0
    ? settings.deviceId
    : undefined;
}
