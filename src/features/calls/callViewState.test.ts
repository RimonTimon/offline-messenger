import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCallViewState, computeCameraRestoreNeeded } from './callViewState';

test('normal video call shows remote camera full-screen and top-right self PiP', () => {
  const state = computeCallViewState({
    call: {
      mode: 'video',
      isScreenSharing: false,
      remoteIsScreenSharing: false,
    },
    hasRemoteVideoTrack: true,
    hasRemoteScreenFrame: false,
  });

  assert.equal(state.isVisualMode, true);
  assert.equal(state.isAnyScreenShareActive, false);
  assert.equal(state.showRemoteCameraVideo, true);
  assert.equal(state.showRemoteVideoElement, true);
  assert.equal(state.remoteVideoIsScreen, false);
  assert.equal(state.showLocalCameraPip, true);
  assert.equal(state.showSelfSharingScreen, false);
  assert.equal(state.showRemoteScreenImage, false);
});

test('video call sharer immediately hides both remote camera and self PiP, showing only screen share view', () => {
  const state = computeCallViewState({
    call: {
      mode: 'video',
      isScreenSharing: true,
      remoteIsScreenSharing: false,
    },
    hasRemoteVideoTrack: true, // even if remote video track is still present briefly
    hasRemoteScreenFrame: false,
  });

  assert.equal(state.isVisualMode, true);
  assert.equal(state.isAnyScreenShareActive, true);
  assert.equal(state.showLocalCameraPip, false);
  assert.equal(state.showRemoteCameraVideo, false);
  assert.equal(state.showRemoteVideoElement, false);
  assert.equal(state.showSelfSharingScreen, true);
});

test('video call viewer immediately hides self PiP and remote camera while waiting for first Android frame', () => {
  const state = computeCallViewState({
    call: {
      mode: 'video',
      isScreenSharing: false,
      remoteIsScreenSharing: true,
      remoteScreenTransport: 'frames',
    },
    hasRemoteVideoTrack: true, // old camera track still attached on RTCPeerConnection
    hasRemoteScreenFrame: false,
  });

  assert.equal(state.isAnyScreenShareActive, true);
  assert.equal(state.showLocalCameraPip, false);
  assert.equal(state.showRemoteCameraVideo, false);
  assert.equal(state.showRemoteVideoElement, false);
  assert.equal(state.showRemoteScreenStarting, true);
  assert.equal(state.showRemoteScreenImage, false);
});

test('video call viewer renders ONLY remote shared screen image once Android frames arrive', () => {
  const state = computeCallViewState({
    call: {
      mode: 'video',
      isScreenSharing: false,
      remoteIsScreenSharing: true,
      remoteScreenTransport: 'frames',
    },
    hasRemoteVideoTrack: true,
    hasRemoteScreenFrame: true,
  });

  assert.equal(state.isAnyScreenShareActive, true);
  assert.equal(state.showLocalCameraPip, false);
  assert.equal(state.showRemoteCameraVideo, false);
  assert.equal(state.showRemoteVideoElement, false);
  assert.equal(state.showRemoteScreenImage, true);
  assert.equal(state.showRemoteScreenStarting, false);
});

test('video call viewer renders WebRTC screen share with object-contain and hides self PiP', () => {
  const state = computeCallViewState({
    call: {
      mode: 'video',
      isScreenSharing: false,
      remoteIsScreenSharing: true,
      remoteScreenTransport: 'webrtc',
    },
    hasRemoteVideoTrack: true,
    hasRemoteScreenFrame: false,
  });

  assert.equal(state.isAnyScreenShareActive, true);
  assert.equal(state.showLocalCameraPip, false);
  assert.equal(state.showRemoteCameraVideo, false);
  assert.equal(state.showRemoteScreenVideo, true);
  assert.equal(state.showRemoteVideoElement, true);
  assert.equal(state.remoteVideoIsScreen, true);
});

test('audio call stays audio-only normally, enters visual mode during screen share, and returns to audio-only on stop', () => {
  const idleAudio = computeCallViewState({
    call: { mode: 'audio', isScreenSharing: false, remoteIsScreenSharing: false },
    hasRemoteVideoTrack: false,
    hasRemoteScreenFrame: false,
  });
  assert.equal(idleAudio.isVisualMode, false);
  assert.equal(idleAudio.showLocalCameraPip, false);

  const sharingAudio = computeCallViewState({
    call: { mode: 'audio', isScreenSharing: true, remoteIsScreenSharing: false },
    hasRemoteVideoTrack: false,
    hasRemoteScreenFrame: false,
  });
  assert.equal(sharingAudio.isVisualMode, true);
  assert.equal(sharingAudio.showSelfSharingScreen, true);
  assert.equal(sharingAudio.showLocalCameraPip, false);

  const viewingAudio = computeCallViewState({
    call: {
      mode: 'audio',
      isScreenSharing: false,
      remoteIsScreenSharing: true,
      remoteScreenTransport: 'frames',
    },
    hasRemoteVideoTrack: false,
    hasRemoteScreenFrame: true,
  });
  assert.equal(viewingAudio.isVisualMode, true);
  assert.equal(viewingAudio.showRemoteScreenImage, true);
  assert.equal(viewingAudio.showLocalCameraPip, false);
});

test('camera restore rule restores camera on both sides for video calls and never opens camera for audio calls', () => {
  assert.equal(computeCameraRestoreNeeded('video', true), true);
  assert.equal(computeCameraRestoreNeeded('video', false), true);
  assert.equal(computeCameraRestoreNeeded('audio', false), false);
});
