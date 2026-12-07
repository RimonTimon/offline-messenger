import type { ActiveCall } from '../../types';

export interface CallViewState {
  /** True when full-screen visual layout is shown instead of audio-only layout */
  isVisualMode: boolean;
  /** True when either local user or remote peer is actively sharing screen */
  isAnyScreenShareActive: boolean;
  /** True when the remote peer's screen should be shown via native JPEG frame stream */
  showRemoteScreenImage: boolean;
  /** True when the remote peer's screen should be shown via WebRTC video track */
  showRemoteScreenVideo: boolean;
  /** True while waiting briefly (~50ms) for the first remote screen frame after share starts */
  showRemoteScreenStarting: boolean;
  /** True when the remote peer's camera video should be shown full-screen */
  showRemoteCameraVideo: boolean;
  /** True when the Messenger-style "You're sharing your screen" view should be shown */
  showSelfSharingScreen: boolean;
  /** True when the small self-camera PiP (top-right corner) should be shown */
  showLocalCameraPip: boolean;
  /** True when the fallback peer avatar should be shown */
  showFallbackAvatar: boolean;
  /** True when the underlying <video ref={remoteVideoRef}> element should be visible */
  showRemoteVideoElement: boolean;
  /** True when the <video ref={remoteVideoRef}> element is displaying a shared screen */
  remoteVideoIsScreen: boolean;
}

export interface ComputeCallViewInput {
  call: Pick<
    ActiveCall,
    'mode' | 'isScreenSharing' | 'remoteIsScreenSharing' | 'remoteScreenTransport'
  > | null;
  hasRemoteVideoTrack: boolean;
  hasRemoteScreenFrame: boolean;
}

/**
 * Pure Messenger-style call view state resolver:
 * - Audio calls stay audio-only until either side shares screen, then return to audio-only on stop.
 * - Video calls show remote camera full-screen + local self-camera in top-right PiP.
 * - The moment either side starts screen sharing in a video call, ALL camera views (remote camera
 *   and top-right self PiP) immediately hide so ONLY the shared screen is displayed.
 * - The moment screen sharing stops, both sides immediately return to full camera view.
 */
export function computeCallViewState({
  call,
  hasRemoteVideoTrack,
  hasRemoteScreenFrame,
}: ComputeCallViewInput): CallViewState {
  if (!call) {
    return {
      isVisualMode: false,
      isAnyScreenShareActive: false,
      showRemoteScreenImage: false,
      showRemoteScreenVideo: false,
      showRemoteScreenStarting: false,
      showRemoteCameraVideo: false,
      showSelfSharingScreen: false,
      showLocalCameraPip: false,
      showFallbackAvatar: false,
      showRemoteVideoElement: false,
      remoteVideoIsScreen: false,
    };
  }

  const localSharing = Boolean(call.isScreenSharing);
  const remoteSharing = Boolean(call.remoteIsScreenSharing) || hasRemoteScreenFrame;
  const isAnyScreenShareActive = localSharing || remoteSharing;

  const isVisualMode =
    call.mode === 'video' || isAnyScreenShareActive || hasRemoteVideoTrack;

  const showRemoteScreenImage = hasRemoteScreenFrame;
  const showRemoteScreenVideo =
    !hasRemoteScreenFrame &&
    Boolean(call.remoteIsScreenSharing) &&
    call.remoteScreenTransport !== 'frames' &&
    hasRemoteVideoTrack;
  const showRemoteScreenStarting =
    Boolean(call.remoteIsScreenSharing) && !showRemoteScreenImage && !showRemoteScreenVideo;

  const showRemoteCameraVideo = !isAnyScreenShareActive && hasRemoteVideoTrack;
  const showSelfSharingScreen =
    localSharing && !showRemoteScreenImage && !showRemoteScreenVideo && !showRemoteScreenStarting;

  // Top-right self-camera PiP is ONLY shown in normal video calls when nobody is sharing screen
  const showLocalCameraPip = call.mode === 'video' && !isAnyScreenShareActive;

  const showRemoteVideoElement = showRemoteScreenVideo || showRemoteCameraVideo;
  const remoteVideoIsScreen = showRemoteScreenVideo;

  const showFallbackAvatar =
    isVisualMode &&
    !showRemoteScreenImage &&
    !showRemoteScreenVideo &&
    !showRemoteScreenStarting &&
    !showRemoteCameraVideo &&
    !showSelfSharingScreen;

  return {
    isVisualMode,
    isAnyScreenShareActive,
    showRemoteScreenImage,
    showRemoteScreenVideo,
    showRemoteScreenStarting,
    showRemoteCameraVideo,
    showSelfSharingScreen,
    showLocalCameraPip,
    showFallbackAvatar,
    showRemoteVideoElement,
    remoteVideoIsScreen,
  };
}

/**
 * Determines whether a device should automatically re-open its camera when screen sharing stops.
 * - Audio calls NEVER open the camera (preserves existing audio-call screen share behavior 100%).
 * - Video calls ALWAYS immediately re-open the camera on both sides when screen sharing ends.
 */
export function computeCameraRestoreNeeded(
  callMode: 'audio' | 'video',
  wasCameraOnBeforeShare: boolean
): boolean {
  if (callMode === 'video') return true;
  return wasCameraOnBeforeShare;
}
