import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Server as SocketIOServer } from 'socket.io';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import {
  createInitialServerState,
  emitToGroupMembers,
  isGroupMember,
  sanitizeSafeImageDataUrl,
  type ServerGroup,
} from '../state.ts';
import { registerSocketModules } from './index.ts';

function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  predicate?: (data: T) => boolean,
  timeoutMs = 3000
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
  requestedRole: 'host' | 'user' = 'user'
): Promise<ClientSocket> {
  const client = createClient(url, {
    transports: ['websocket'],
    reconnection: false,
  });

  await new Promise<void>((resolve, reject) => {
    client.once('connect', () => resolve());
    client.once('connect_error', (err) => reject(err));
  });

  const synced = waitForEvent(client, 'state:sync');
  client.emit('peer:register', {
    deviceId,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    accentColor: '#0D7A72',
    requestedRole,
  });
  await synced;
  return client;
}

test('isGroupMember enforces Hangout membership, custom group memberIds, and left-member exclusions', () => {
  const ctx = createInitialServerState('127.0.0.1');
  const hangout = ctx.groups.get('group-broadcast');
  assert.ok(hangout);

  assert.equal(isGroupMember(ctx, hangout, 'alice'), true);
  ctx.groupLeftMembersByGroupId.set('group-broadcast', new Set(['alice']));
  assert.equal(isGroupMember(ctx, hangout, 'alice'), false);
  assert.equal(isGroupMember(ctx, hangout, 'bob'), true);

  const privateGroup: ServerGroup = {
    id: 'group-secret',
    name: 'Secret Ops',
    description: 'Invite only',
    accentColor: '#4F46E5',
    createdBy: 'alice',
    createdAt: Date.now(),
    memberIds: ['alice', 'bob'],
  };
  ctx.groups.set(privateGroup.id, privateGroup);

  assert.equal(isGroupMember(ctx, privateGroup, 'alice'), true);
  assert.equal(isGroupMember(ctx, privateGroup, 'bob'), true);
  assert.equal(isGroupMember(ctx, privateGroup, 'charlie'), false);
  assert.equal(isGroupMember(ctx, privateGroup, undefined), false);

  ctx.groupLeftMembersByGroupId.set('group-secret', new Set(['bob']));
  assert.equal(isGroupMember(ctx, privateGroup, 'bob'), false);
});

test('sanitizeSafeImageDataUrl allows valid raster data URLs and blocks SVG, oversized payloads, and non-base64 URLs', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const jpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const svg = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4=';

  assert.equal(sanitizeSafeImageDataUrl(png, 1024, false), png);
  assert.equal(sanitizeSafeImageDataUrl(jpg, 1024, false), jpg);
  assert.equal(sanitizeSafeImageDataUrl(gif, 1024, true), gif);
  assert.equal(sanitizeSafeImageDataUrl(gif, 1024, false), undefined);
  assert.equal(sanitizeSafeImageDataUrl(svg, 4096, true), undefined);
  assert.equal(sanitizeSafeImageDataUrl('https://example.com/a.png', 4096, true), undefined);
  assert.equal(sanitizeSafeImageDataUrl(png, 20, true), undefined);
});

test('private group events and state:sync do not leak to non-members, left members, or excludeSocketId', async () => {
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
    const bob = await connectAndRegisterPeer(serverUrl, 'dev-bob', 'Bob', 'user');
    const charlie = await connectAndRegisterPeer(serverUrl, 'dev-charlie', 'Charlie', 'user');
    clients.push(alice, bob, charlie);

    let charlieSawSecretGroup = false;
    let charlieSawSecretMsg = false;
    let charlieSawWtChunk = false;
    charlie.on('group:created', (payload: { group?: { name?: string } }) => {
      if (payload?.group?.name === 'Private Circle') charlieSawSecretGroup = true;
    });
    charlie.on('group:message', (m: { groupId?: string }) => {
      if (m?.groupId !== 'group-broadcast') charlieSawSecretMsg = true;
    });
    charlie.on('group:wt_chunk', () => {
      charlieSawWtChunk = true;
    });

    // Alice creates a private group with only Alice and Bob
    const createdOnBob = waitForEvent<{ group: { id: string; name: string } }>(
      bob,
      'group:created',
      (payload) => payload.group?.name === 'Private Circle'
    );
    alice.emit('group:create', {
      name: 'Private Circle',
      description: 'Alice & Bob only',
      memberIds: ['dev-alice', 'dev-bob'],
      avatarUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    const { group: createdGroup } = await createdOnBob;
    // Unsafe SVG avatar must have been stripped
    const storedGroup = ctx.groups.get(createdGroup.id);
    assert.ok(storedGroup);
    assert.equal(storedGroup.avatarUrl, undefined);

    // Alice sends message + direct helper emit check
    const msgOnBob = waitForEvent<{ groupId: string; text: string }>(
      bob,
      'group:message',
      (m) => m.groupId === createdGroup.id
    );
    alice.emit('group:send_text', {
      groupId: createdGroup.id,
      text: 'Top secret message',
    });
    const secretMsg = await msgOnBob;
    assert.equal(secretMsg.text, 'Top secret message');

    // Charlie tries to inject a message into Private Circle -> silently ignored
    charlie.emit('group:send_text', {
      groupId: createdGroup.id,
      text: 'Intruder message',
    });

    // Bob receives Alice's walkie chunk while Charlie does not
    const bobWtFloor = waitForEvent(bob, 'group:wt_state');
    alice.emit('group:wt_start', { groupId: createdGroup.id });
    await bobWtFloor;

    const bobWtChunk = waitForEvent(bob, 'group:wt_chunk');
    alice.emit('group:wt_chunk', {
      groupId: createdGroup.id,
      sampleRate: 16000,
      pcmBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
    });
    await bobWtChunk;

    // Give time for any stray leaks to arrive
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(charlieSawSecretGroup, false);
    assert.equal(charlieSawSecretMsg, false);
    assert.equal(charlieSawWtChunk, false);
    assert.equal((ctx.groupMessagesByGroupId.get(createdGroup.id) ?? []).length, 1);

    // Direct helper check: excludeSocketId is respected
    let excludedReceived = false;
    const alicePeer = ctx.peersByDeviceId.get('dev-alice');
    assert.ok(alicePeer);
    alice.once('group:custom_probe', () => {
      excludedReceived = true;
    });
    const bobProbe = waitForEvent(bob, 'group:custom_probe');
    emitToGroupMembers(io, ctx, storedGroup, 'group:custom_probe', { ok: true }, alicePeer.socketId);
    await bobProbe;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(excludedReceived, false);

    // Bob leaves Private Circle -> subsequent messages must not arrive for Bob
    const bobLeftAck = waitForEvent<{ groupId: string }>(bob, 'group:left');
    bob.emit('group:leave', { groupId: createdGroup.id });
    await bobLeftAck;

    let bobSawPostLeaveMsg = false;
    bob.on('group:message', (m: { groupId?: string }) => {
      if (m?.groupId === createdGroup.id) bobSawPostLeaveMsg = true;
    });
    alice.emit('group:send_text', {
      groupId: createdGroup.id,
      text: 'Post-leave message',
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(bobSawPostLeaveMsg, false);

    // Reconnecting Charlie does not see private group in state:sync
    const charlie2 = await connectAndRegisterPeer(serverUrl, 'dev-charlie', 'Charlie', 'user');
    clients.push(charlie2);
    const syncAfterReconnect = waitForEvent<{
      groups: Array<{ id: string }>;
      groupMessages: Record<string, unknown[]>;
    }>(charlie2, 'state:sync');
    charlie2.emit('peer:register', {
      deviceId: 'dev-charlie',
      name: 'Charlie',
      initials: 'CH',
      accentColor: '#0D7A72',
      requestedRole: 'user',
    });
    const syncPayload = await syncAfterReconnect;
    assert.equal(syncPayload.groups.some((g) => g.id === createdGroup.id), false);
    assert.equal(syncPayload.groupMessages[createdGroup.id], undefined);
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
