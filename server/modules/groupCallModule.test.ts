import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Server as SocketIOServer } from 'socket.io';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { createInitialServerState } from '../state.ts';
import { registerSocketModules } from './index.ts';
import { MAX_GROUP_CALL_PARTICIPANTS, type GroupCallRoomPayload } from './groupCallModule.ts';

function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  predicate?: (data: T) => boolean,
  timeoutMs = 4000
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);

    const handler = (data: T) => {
      if (!predicate || predicate(data)) {
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(data);
      }
    };

    socket.on(event, handler);
  });
}

async function connectAndRegisterPeer(
  url: string,
  deviceId: string,
  name: string,
  role: 'host' | 'client' = 'client'
): Promise<ClientSocket> {
  const client = createClient(url, {
    transports: ['websocket'],
    reconnection: false,
  });

  await new Promise<void>((resolve, reject) => {
    client.once('connect', () => resolve());
    client.once('connect_error', (err) => reject(err));
  });

  const peersSynced = waitForEvent(client, 'peers:updated');
  client.emit('peer:register', {
    deviceId,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    accentColor: '#0D7A72',
    role,
  });
  await peersSynced;
  return client;
}

test('8-user multi-peer Group Video Call lifecycle in Hangout (notify, join, media sync, WebRTC signaling, disconnect, cap, end)', async () => {
  const httpServer = http.createServer();
  const io = new SocketIOServer(httpServer, {
    cors: { origin: '*' },
    transports: ['websocket'],
  });

  const ctx = createInitialServerState('127.0.0.1');
  // Verify default local room was renamed to Hangout
  assert.equal(ctx.groups.get('group-broadcast')?.name, 'Hangout');

  registerSocketModules(io, ctx);

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const serverUrl = `http://127.0.0.1:${port}`;

  const clients: ClientSocket[] = [];
  try {
    // 1. Connect 8 concurrent users (1 host + 7 regular peers)
    for (let i = 1; i <= 8; i++) {
      const c = await connectAndRegisterPeer(
        serverUrl,
        `dev-user-${i}`,
        `User ${i}`,
        i === 1 ? 'host' : 'client'
      );
      clients.push(c);
    }

    // 2. Any non-host user (User 2) starts a group call in Hangout — all 7 other users must be notified with isNew: true
    const invitePromises = clients
      .filter((_, idx) => idx !== 1)
      .map((c) =>
        waitForEvent<{ room: GroupCallRoomPayload; isNew: boolean; joinedPeerId?: string }>(
          c,
          'gcall:room_updated',
          (ev) => ev.room?.groupId === 'group-broadcast' && ev.isNew === true
        )
      );

    const startAck = await new Promise<{
      ok: boolean;
      error?: string;
      room?: GroupCallRoomPayload;
    }>((resolve) => {
      clients[1].emit(
        'gcall:join',
        { groupId: 'group-broadcast', groupName: 'Hangout', muted: false, videoEnabled: true },
        (res: { ok: boolean; error?: string; room?: GroupCallRoomPayload }) => resolve(res)
      );
    });

    assert.equal(startAck.ok, true);
    assert.equal(startAck.room?.groupName, 'Hangout');
    assert.equal(startAck.room?.startedBy, 'dev-user-2');
    assert.equal(startAck.room?.participants.length, 1);

    const inviteEvents = await Promise.all(invitePromises);
    assert.equal(inviteEvents.length, 7);
    for (const ev of inviteEvents) {
      assert.equal(ev.isNew, true);
      assert.equal(ev.room.groupName, 'Hangout');
      assert.equal(ev.room.startedByName, 'User 2');
    }

    // 3. Remaining 7 users join the Hangout call concurrently (8 total active participants)
    const joinAcks = await Promise.all(
      clients.map((c, idx) => {
        if (idx === 1) return Promise.resolve(startAck);
        return new Promise<{ ok: boolean; room?: GroupCallRoomPayload }>((resolve) => {
          c.emit(
            'gcall:join',
            { groupId: 'group-broadcast', groupName: 'Hangout', muted: false, videoEnabled: true },
            (res: { ok: boolean; room?: GroupCallRoomPayload }) => resolve(res)
          );
        });
      })
    );

    for (const ack of joinAcks) {
      assert.equal(ack.ok, true);
    }

    // Request authoritative sync and confirm all 8 participants are present
    const syncPromise = waitForEvent<{ rooms: GroupCallRoomPayload[] }>(
      clients[0],
      'gcall:rooms_sync'
    );
    clients[0].emit('gcall:sync_request');
    const synced = await syncPromise;
    assert.equal(synced.rooms.length, 1);
    assert.equal(synced.rooms[0].participants.length, 8);

    // 4. Media state toggles (mute, video off, screen share, hand raised) propagate to all 8 peers
    const mediaStateWaiters = clients.map((c) =>
      waitForEvent<{ room: GroupCallRoomPayload }>(
        c,
        'gcall:room_updated',
        (ev) =>
          ev.room.participants.some(
            (p) =>
              p.peerId === 'dev-user-5' &&
              p.muted === true &&
              p.videoEnabled === false &&
              p.handRaised === true
          )
      )
    );
    clients[4].emit('gcall:media_state', {
      groupId: 'group-broadcast',
      muted: true,
      videoEnabled: false,
      handRaised: true,
    });
    const mediaUpdates = await Promise.all(mediaStateWaiters);
    assert.equal(mediaUpdates.length, 8);

    // 5. Targeted WebRTC Offer / Answer / ICE relay routes strictly to intended peer with verified fromPeerId
    let unintendedOfferCount = 0;
    clients[3].on('gcall:offer', () => {
      unintendedOfferCount += 1;
    });

    const offerPromise = waitForEvent<{
      groupId: string;
      fromPeerId: string;
      sdp: { type: string; sdp: string };
    }>(clients[7], 'gcall:offer');

    clients[0].emit('gcall:offer', {
      groupId: 'group-broadcast',
      targetPeerId: 'dev-user-8',
      sdp: { type: 'offer', sdp: 'v=0\r\nfake-offer-sdp' },
    });

    const receivedOffer = await offerPromise;
    assert.equal(receivedOffer.fromPeerId, 'dev-user-1');
    assert.equal(receivedOffer.sdp.type, 'offer');

    const answerPromise = waitForEvent<{
      groupId: string;
      fromPeerId: string;
      sdp: { type: string; sdp: string };
    }>(clients[0], 'gcall:answer');

    clients[7].emit('gcall:answer', {
      groupId: 'group-broadcast',
      targetPeerId: 'dev-user-1',
      sdp: { type: 'answer', sdp: 'v=0\r\nfake-answer-sdp' },
    });

    const receivedAnswer = await answerPromise;
    assert.equal(receivedAnswer.fromPeerId, 'dev-user-8');
    assert.equal(receivedAnswer.sdp.type, 'answer');

    const icePromise = waitForEvent<{
      groupId: string;
      fromPeerId: string;
      candidate: { candidate: string };
    }>(clients[7], 'gcall:ice');

    clients[0].emit('gcall:ice', {
      groupId: 'group-broadcast',
      targetPeerId: 'dev-user-8',
      candidate: { candidate: 'candidate:1 1 UDP 2130706431 192.168.43.1 50000 typ host' },
    });

    const receivedIce = await icePromise;
    assert.equal(receivedIce.fromPeerId, 'dev-user-1');
    assert.equal(unintendedOfferCount, 0);

    // 6. Native screen-share frame relays to the other 7 peers (not echoed to sender)
    let senderReceivedOwnFrame = false;
    clients[2].on('gcall:screen_frame', () => {
      senderReceivedOwnFrame = true;
    });
    const framePromises = clients
      .filter((_, idx) => idx !== 2)
      .map((c) =>
        waitForEvent<{ groupId: string; fromPeerId: string; dataUrl: string }>(
          c,
          'gcall:screen_frame'
        )
      );
    clients[2].emit('gcall:screen_frame', {
      groupId: 'group-broadcast',
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
      width: 1280,
      height: 720,
    });
    const frames = await Promise.all(framePromises);
    assert.equal(frames.length, 7);
    assert.equal(frames[0].fromPeerId, 'dev-user-3');
    assert.equal(senderReceivedOwnFrame, false);

    // 7. Abrupt disconnect of User 8 removes them cleanly even after chatModule clears deviceIdBySocketId
    const peerLeftWaiters = clients.slice(0, 7).map((c) =>
      waitForEvent<{ groupId: string; peerId: string }>(
        c,
        'gcall:peer_left',
        (ev) => ev.peerId === 'dev-user-8'
      )
    );
    const updatedCountPromise = waitForEvent<{ room: GroupCallRoomPayload }>(
      clients[0],
      'gcall:room_updated',
      (ev) => ev.room.participants.length === 7
    );
    clients[7].disconnect();
    await Promise.all(peerLeftWaiters);
    const updatedAfterDrop = await updatedCountPromise;
    assert.equal(updatedAfterDrop.room.participants.length, 7);

    // 8. Capacity guard: fill up to MAX_GROUP_CALL_PARTICIPANTS (12), then confirm 13th user is rejected cleanly
    const extraClients: ClientSocket[] = [];
    for (let i = 9; i <= MAX_GROUP_CALL_PARTICIPANTS + 2; i++) {
      const extra = await connectAndRegisterPeer(serverUrl, `dev-user-${i}`, `User ${i}`, 'client');
      extraClients.push(extra);
    }

    // Currently 7 in room; join 5 more (users 9..13) to hit 12
    for (let i = 0; i < 5; i++) {
      const ack = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        extraClients[i].emit(
          'gcall:join',
          { groupId: 'group-broadcast', groupName: 'Hangout' },
          (res: { ok: boolean; error?: string }) => resolve(res)
        );
      });
      assert.equal(ack.ok, true);
    }

    // 13th participant (extraClients[5]) must be rejected with clear room-full message
    const overflowAck = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      extraClients[5].emit(
        'gcall:join',
        { groupId: 'group-broadcast', groupName: 'Hangout' },
        (res: { ok: boolean; error?: string }) => resolve(res)
      );
    });
    assert.equal(overflowAck.ok, false);
    assert.match(overflowAck.error ?? '', /full/i);

    // 9. All remaining participants leave -> gcall:ended fires and room is removed from state
    const endedPromise = waitForEvent<{ groupId: string }>(
      extraClients[5],
      'gcall:ended',
      (ev) => ev.groupId === 'group-broadcast'
    );
    for (let i = 0; i < 7; i++) {
      clients[i].emit('gcall:leave', { groupId: 'group-broadcast' });
    }
    for (let i = 0; i < 5; i++) {
      extraClients[i].emit('gcall:leave', { groupId: 'group-broadcast' });
    }
    await endedPromise;
    assert.equal(ctx.groupCalls.size, 0);

    for (const c of extraClients) c.disconnect();
  } finally {
    for (const c of clients) {
      if (c.connected) c.disconnect();
    }
    await new Promise<void>((resolve) => io.close(() => resolve()));
    if (ctx.hostFailoverTimer) {
      clearTimeout(ctx.hostFailoverTimer);
      ctx.hostFailoverTimer = null;
    }
  }
});

test('Direct & Hangout messages support replyTo, forwarded flag, and pin/unpin sync', async () => {
  const httpServer = http.createServer();
  const io = new SocketIOServer(httpServer, {
    cors: { origin: '*' },
    transports: ['websocket'],
  });
  const ctx = createInitialServerState('127.0.0.1');
  registerSocketModules(io, ctx);

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const serverUrl = `http://127.0.0.1:${port}`;

  const clients: ClientSocket[] = [];
  try {
    const alice = await connectAndRegisterPeer(serverUrl, 'dev-alice', 'Alice', 'host');
    const bob = await connectAndRegisterPeer(serverUrl, 'dev-bob', 'Bob', 'client');
    clients.push(alice, bob);

    // 1. Direct message with replyTo and forwarded
    const dmReceived = waitForEvent<{
      id: string;
      threadId: string;
      text: string;
      forwarded?: boolean;
      replyTo?: { id: string; senderName: string; text: string };
    }>(bob, 'chat:message');

    alice.emit('chat:send', {
      targetPeerId: 'dev-bob',
      text: 'Replying directly!',
      replyTo: { id: 'orig-1', senderId: 'dev-bob', senderName: 'Bob', text: 'Original ping' },
      forwarded: true,
    });

    const dmEvent = await dmReceived;
    assert.equal(dmEvent.text, 'Replying directly!');
    assert.equal(dmEvent.forwarded, true);
    assert.equal(dmEvent.replyTo?.id, 'orig-1');
    assert.equal(dmEvent.replyTo?.senderName, 'Bob');
    assert.equal(dmEvent.replyTo?.text, 'Original ping');

    // 2. Pin & unpin direct message
    const dmPinnedOnBob = waitForEvent<{ threadId: string; messageId: string; pinned: boolean }>(
      bob,
      'chat:message_pinned'
    );
    alice.emit('chat:pin_message', {
      threadId: dmEvent.threadId,
      messageId: dmEvent.id,
      pinned: true,
    });
    const pinnedDm = await dmPinnedOnBob;
    assert.equal(pinnedDm.messageId, dmEvent.id);
    assert.equal(pinnedDm.pinned, true);

    const dmUnpinnedOnAlice = waitForEvent<{ threadId: string; messageId: string; pinned: boolean }>(
      alice,
      'chat:message_pinned'
    );
    bob.emit('chat:pin_message', {
      threadId: dmEvent.threadId,
      messageId: dmEvent.id,
      pinned: false,
    });
    const unpinnedDm = await dmUnpinnedOnAlice;
    assert.equal(unpinnedDm.pinned, false);

    // 3. Hangout group message with replyTo + forwarded
    const grpReceived = waitForEvent<{
      id: string;
      groupId: string;
      text: string;
      forwarded?: boolean;
      replyTo?: { id: string; senderName: string; text: string };
    }>(bob, 'group:message');

    alice.emit('group:send_text', {
      groupId: 'group-broadcast',
      text: 'Forwarded to Hangout',
      replyTo: { id: 'g-orig-1', senderName: 'Bob', text: 'Group question' },
      forwarded: true,
    });

    const grpEvent = await grpReceived;
    assert.equal(grpEvent.groupId, 'group-broadcast');
    assert.equal(grpEvent.forwarded, true);
    assert.equal(grpEvent.replyTo?.text, 'Group question');

    // 4. Pin group message
    const grpPinned = waitForEvent<{ groupId: string; messageId: string; pinned: boolean }>(
      bob,
      'group:message_pinned'
    );
    alice.emit('group:pin_message', {
      groupId: 'group-broadcast',
      messageId: grpEvent.id,
      pinned: true,
    });
    const pinnedGrp = await grpPinned;
    assert.equal(pinnedGrp.groupId, 'group-broadcast');
    assert.equal(pinnedGrp.messageId, grpEvent.id);
    assert.equal(pinnedGrp.pinned, true);
  } finally {
    for (const c of clients) {
      if (c.connected) c.disconnect();
    }
    await new Promise<void>((resolve) => io.close(() => resolve()));
    if (ctx.hostFailoverTimer) {
      clearTimeout(ctx.hostFailoverTimer);
      ctx.hostFailoverTimer = null;
    }
  }
});
