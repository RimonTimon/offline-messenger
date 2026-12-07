import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeGroupCallGrid,
  computeMeshVideoProfile,
  formatCallDuration,
  isPolitePeer,
  MAX_GROUP_CALL_PARTICIPANTS,
  shouldInitiateOffer,
  sortGroupCallTiles,
} from './groupCallEngine.ts';

test('MAX_GROUP_CALL_PARTICIPANTS supports at least 8 concurrent users', () => {
  assert.ok(MAX_GROUP_CALL_PARTICIPANTS >= 8);
  assert.equal(MAX_GROUP_CALL_PARTICIPANTS, 12);
});

test('computeMeshVideoProfile scales smoothly from 1 to 12 participants without saturating LAN', () => {
  const p2 = computeMeshVideoProfile(2, false);
  const p4 = computeMeshVideoProfile(4, false);
  const p6 = computeMeshVideoProfile(6, false);
  const p8 = computeMeshVideoProfile(8, false);
  const p12 = computeMeshVideoProfile(12, false);

  assert.equal(p2.tierLabel, 'HD');
  assert.equal(p4.tierLabel, 'Balanced');
  assert.equal(p6.tierLabel, 'Smooth');
  assert.equal(p8.tierLabel, 'Ultra-Smooth');
  assert.equal(p12.tierLabel, 'Ultra-Smooth');

  // Per-peer bitrate decreases monotonically as mesh fan-out grows
  assert.ok(p2.maxBitrateBps > p4.maxBitrateBps);
  assert.ok(p4.maxBitrateBps > p6.maxBitrateBps);
  assert.ok(p6.maxBitrateBps > p8.maxBitrateBps);

  // Aggregate outgoing bitrate for 8 users (7 remote peers) stays well within local Wi-Fi hotspot budget (< 2.5 Mbps/device)
  const eightPeerAggregateUploadBps = p8.maxBitrateBps * 7;
  assert.ok(eightPeerAggregateUploadBps <= 2_500_000);
  assert.ok(p8.maxFramerate >= 20);
  assert.equal(p8.degradationPreference, 'maintain-framerate');
});

test('computeMeshVideoProfile prioritizes sharp detail for screen sharing across group sizes', () => {
  const screen3 = computeMeshVideoProfile(3, true);
  const screen6 = computeMeshVideoProfile(6, true);
  const screen8 = computeMeshVideoProfile(8, true);

  assert.equal(screen3.tierLabel, 'Screen HD');
  assert.equal(screen3.contentHint, 'detail');
  assert.equal(screen3.degradationPreference, 'maintain-resolution');
  assert.equal(screen3.scaleResolutionDownBy, 1);

  assert.ok(screen3.maxBitrateBps > screen6.maxBitrateBps);
  assert.ok(screen6.maxBitrateBps > screen8.maxBitrateBps);
  assert.ok(screen8.maxFramerate >= 12);
});

test('computeGroupCallGrid separates tiles cleanly for 1..12 users on portrait mobile and landscape desktop', () => {
  // Portrait phone (390x844)
  assert.deepEqual(computeGroupCallGrid(1, 390, 844), { cols: 1, rows: 1, compact: false });
  assert.deepEqual(computeGroupCallGrid(2, 390, 844), { cols: 1, rows: 2, compact: false });
  assert.deepEqual(computeGroupCallGrid(4, 390, 844), { cols: 2, rows: 2, compact: false });
  assert.deepEqual(computeGroupCallGrid(6, 390, 844), { cols: 2, rows: 3, compact: true });
  assert.deepEqual(computeGroupCallGrid(8, 390, 844), { cols: 2, rows: 4, compact: true });
  assert.deepEqual(computeGroupCallGrid(9, 390, 844), { cols: 3, rows: 3, compact: true });
  assert.deepEqual(computeGroupCallGrid(12, 390, 844), { cols: 3, rows: 4, compact: true });

  // Landscape desktop (1280x720)
  assert.deepEqual(computeGroupCallGrid(2, 1280, 720), { cols: 2, rows: 1, compact: false });
  assert.deepEqual(computeGroupCallGrid(6, 1280, 720), { cols: 3, rows: 2, compact: false });
  assert.deepEqual(computeGroupCallGrid(8, 1280, 720), { cols: 4, rows: 2, compact: true });
  assert.deepEqual(computeGroupCallGrid(12, 1280, 720), { cols: 4, rows: 3, compact: true });

  // Every grid always has enough cells to display every participant without clipping
  for (let n = 1; n <= 12; n++) {
    const mobile = computeGroupCallGrid(n, 390, 844);
    const desktop = computeGroupCallGrid(n, 1280, 720);
    assert.ok(mobile.cols * mobile.rows >= n, `Mobile grid too small for ${n}`);
    assert.ok(desktop.cols * desktop.rows >= n, `Desktop grid too small for ${n}`);
  }
});

test('Perfect Negotiation tie-breakers are strictly antisymmetric across an 8-peer mesh', () => {
  const peerIds = [
    'peer-alpha',
    'peer-bravo',
    'peer-charlie',
    'peer-delta',
    'peer-echo',
    'peer-foxtrot',
    'peer-golf',
    'peer-hotel',
  ];

  for (let i = 0; i < peerIds.length; i++) {
    for (let j = i + 1; j < peerIds.length; j++) {
      const a = peerIds[i];
      const b = peerIds[j];
      // Exactly one peer is polite and the other is impolite
      assert.notEqual(isPolitePeer(a, b), isPolitePeer(b, a));
      // Exactly one peer initiates the initial offer
      assert.notEqual(shouldInitiateOffer(a, b), shouldInitiateOffer(b, a));
      // Polite peer is never the impolite offerer
      assert.notEqual(isPolitePeer(a, b), shouldInitiateOffer(a, b));
    }
  }
});

test('sortGroupCallTiles puts screen sharers first, remotes by join time, and self last', () => {
  const sorted = sortGroupCallTiles([
    { peerId: 'self', isSelf: true, screenSharing: false, joinedAt: 100 },
    { peerId: 'u3', isSelf: false, screenSharing: false, joinedAt: 300 },
    { peerId: 'u2', isSelf: false, screenSharing: true, joinedAt: 400 },
    { peerId: 'u1', isSelf: false, screenSharing: false, joinedAt: 200 },
  ]);

  assert.deepEqual(
    sorted.map((t) => t.peerId),
    ['u2', 'u1', 'u3', 'self']
  );
});

test('formatCallDuration handles seconds, minutes, and hours accurately', () => {
  assert.equal(formatCallDuration(-5), '00:00');
  assert.equal(formatCallDuration(0), '00:00');
  assert.equal(formatCallDuration(9), '00:09');
  assert.equal(formatCallDuration(65), '01:05');
  assert.equal(formatCallDuration(3661), '1:01:01');
});
