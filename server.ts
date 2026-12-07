import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import QRCode from 'qrcode';
import { generate as generateSelfSigned } from 'selfsigned';
import { Server as SocketIOServer } from 'socket.io';
import { fileURLToPath } from 'url';
import { registerSocketModules } from './server/modules/index.ts';
import {
  canAccessTransfer,
  checkSocketRateLimit,
  createInitialServerState,
  emitToGroupMembers,
  isAllowedLocalQrHost,
  isValidHostUploadToken,
  parseByteRange,
  pruneExpiredMessages,
  sanitizeFilename,
  sanitizeText,
} from './server/state.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// ---------------------------------------------------------------------------
// 1. Automatic Hotspot / Local LAN IPv4 Detection (getHotspotIP)
//    Strictly ignores loopback (lo) and cellular mobile data (rmnet, ccmni, pdp_ip)
// ---------------------------------------------------------------------------
interface HotspotDetectionResult {
  ip: string;
  interfaceName: string;
  allIps: string[];
}

const IGNORED_IFACE_PATTERNS = [
  /^lo\d*$/i,
  /rmnet/i,
  /r_rmnet/i,
  /ccmni/i,
  /pdp_ip/i,
  /pdp\d/i,
  /wwan/i,
  /clat/i,
  /seth_lte/i,
  /epdg/i,
  /cellular/i,
  /qmi/i,
  /mbim/i,
  /^ims\d*/i,
];

const DEPRIORITIZED_VIRTUAL_PATTERNS = [
  /^docker/i,
  /^veth/i,
  /^br-/i,
  /^virbr/i,
  /^utun/i,
  /^tun\d/i,
  /^tap\d/i,
  /tailscale/i,
  /^wg\d/i,
];

const PREFERRED_HOTSPOT_IFACE_PATTERNS = [
  /^ap\d*/i,
  /^swlan\d*/i,
  /^softap/i,
  /^wlan\d*/i,
  /^en0$/i,
  /wi-?fi/i,
];

function isPrivate172(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts[0] !== '172') return false;
  const second = Number(parts[1]);
  return second >= 16 && second <= 31;
}

function isCarrierGradeNat(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts[0] !== '100') return false;
  const second = Number(parts[1]);
  return second >= 64 && second <= 127;
}

export function getHotspotIP(): HotspotDetectionResult {
  const nets = os.networkInterfaces();
  const candidates: Array<{ ip: string; iface: string; score: number }> = [];

  for (const [iface, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    // Strictly ignore loopback & cellular mobile data interfaces
    if (IGNORED_IFACE_PATTERNS.some((re) => re.test(iface))) continue;

    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith('127.')) continue;
      if (isCarrierGradeNat(ip)) continue;

      let score = 0;

      // Prioritize active hotspot & local LAN IPv4 subnets
      if (ip.startsWith('192.168.43.')) score += 140; // Android hotspot default
      else if (ip.startsWith('172.20.10.')) score += 135; // iOS hotspot default
      else if (ip.startsWith('192.168.137.')) score += 125; // Windows hotspot default
      else if (ip.startsWith('192.168.')) score += 100; // Local LAN / hotspot 192.168.x.x
      else if (isPrivate172(ip)) score += 85; // 172.16-31.x.x hotspot/LAN
      else if (ip.startsWith('10.')) score += 60; // Private 10.x.x.x LAN
      else if (ip.startsWith('169.254.')) score -= 80; // Link-local fallback only
      else continue; // Ignore public/carrier routable IPs when Mobile Data is ON

      // Boost hotspot & Wi-Fi interfaces (ap0, swlan0, wlan0, en0)
      if (/^(ap\d*|swlan\d*|softap)/i.test(iface)) {
        score += 50;
      } else if (PREFERRED_HOTSPOT_IFACE_PATTERNS.some((re) => re.test(iface))) {
        score += 30;
      }

      // Deprioritize virtual bridge/tunnel interfaces
      if (DEPRIORITIZED_VIRTUAL_PATTERNS.some((re) => re.test(iface))) {
        score -= 60;
      }

      candidates.push({ ip, iface, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  if (candidates.length === 0) {
    return {
      ip: '192.168.43.1',
      interfaceName: 'hotspot',
      allIps: ['192.168.43.1'],
    };
  }

  return {
    ip: candidates[0].ip,
    interfaceName: candidates[0].iface,
    allIps: Array.from(new Set(candidates.map((c) => c.ip))),
  };
}

// ---------------------------------------------------------------------------
// 2. Bootstrap Express + Self-Signed Local HTTPS + Modular Socket.io Server
// ---------------------------------------------------------------------------
async function startServer() {
  const initialNet = getHotspotIP();
  const ctx = createInitialServerState(initialNet.ip);

  const notBeforeDate = new Date();
  const notAfterDate = new Date(notBeforeDate.getTime() + 365 * 24 * 60 * 60 * 1000);
  const altNames: Array<{ type: 2 | 7; value?: string; ip?: string }> = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    { type: 7, ip: '192.168.43.1' },
    { type: 7, ip: '172.20.10.1' },
    ...initialNet.allIps.map((ip) => ({ type: 7 as const, ip })),
  ];

  const pems = await generateSelfSigned(
    [{ name: 'commonName', value: initialNet.ip }],
    {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notBeforeDate,
      notAfterDate,
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames },
      ],
    }
  );

  const certFingerprint =
    crypto
      .createHash('sha256')
      .update(pems.cert)
      .digest('hex')
      .toUpperCase()
      .match(/.{1,2}/g)
      ?.slice(0, 12)
      .join(':') ?? pems.fingerprint;

  const buildHostInfoPayload = () => {
    const live = getHotspotIP();
    ctx.primaryIp = live.ip;
    return {
      ip: live.ip,
      hostIp: live.ip,
      port: PORT,
      url: `https://${live.ip}:${PORT}`,
      httpsUrl: `https://${live.ip}:${PORT}`,
      httpUrl: `http://${live.ip}:${PORT}`,
      interfaceName: live.interfaceName,
      allIps: live.allIps,
      tlsEnabled: true,
      certFingerprint,
      httpFileRelay: true,
      maxFileBytes: 10 * 1024 * 1024 * 1024, // 10 GB disk-backed HTTP relay cap
    };
  };

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const httpsServer = https.createServer({ key: pems.private, cert: pems.cert }, app);

  const io = new SocketIOServer({
    maxHttpBufferSize: 16 * 1024 * 1024, // 16 MB headroom for photos, voice notes & multi-cam clips
    pingInterval: 5000,
    pingTimeout: 10000,
    transports: ['websocket', 'polling'],
  });

  io.attach(httpServer);
  io.attach(httpsServer);

  const emitHostInfoBroadcast = () => {
    const info = buildHostInfoPayload();
    io.emit('host:info', info);
    return info;
  };

  app.get('/api/health', (_req, res) => {
    const onlinePeers = Array.from(ctx.peersByDeviceId.values()).filter((p) => p.online).length;
    res.json({
      status: 'ok',
      ip: ctx.primaryIp,
      port: PORT,
      url: `https://${ctx.primaryIp}:${PORT}`,
      tlsEnabled: true,
      onlinePeers,
      uptimeSec: Math.floor(process.uptime()),
    });
  });

  // Primary automatic local hotspot IP endpoint
  app.get('/api/host-info', (_req, res) => {
    res.json(buildHostInfoPayload());
  });

  // Refresh IP endpoints (called when host enables hotspot after starting server)
  app.post('/api/host-info/refresh', (_req, res) => {
    const refreshed = emitHostInfoBroadcast();
    res.json(refreshed);
  });

  app.get('/api/refresh-ip', (_req, res) => {
    const refreshed = emitHostInfoBroadcast();
    res.json(refreshed);
  });

  // Backward-compatible alias
  app.get('/api/network-info', (_req, res) => {
    res.json(buildHostInfoPayload());
  });

  // Single Web App QR endpoint (zero Wi-Fi hotspot credentials)
  app.get('/api/qr', async (req, res) => {
    try {
      const info = buildHostInfoPayload();
      const requestedUrl = sanitizeText(req.query.appUrl, 256);
      let targetUrl = info.url;
      const reqHostHeader = sanitizeText(req.headers.host, 128).split(':')[0];
      if (requestedUrl) {
        try {
          const parsed = new URL(requestedUrl);
          const isValidProtocol = parsed.protocol === 'https:' || parsed.protocol === 'http:';
          const isLocalOrOwnHost =
            isAllowedLocalQrHost(parsed.hostname, info.ip) ||
            (Boolean(reqHostHeader) && parsed.hostname.toLowerCase() === reqHostHeader.toLowerCase());
          if (isValidProtocol && isLocalOrOwnHost) {
            targetUrl = parsed.toString().replace(/\/$/, '');
          }
        } catch {
          // Keep auto-detected local HTTPS URL
        }
      }

      const appQrDataUrl = await QRCode.toDataURL(targetUrl, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 320,
        color: { dark: '#111922', light: '#FFFFFF' },
      });

      res.json({
        ip: info.ip,
        port: info.port,
        url: targetUrl,
        appQrDataUrl,
      });
    } catch (err) {
      console.error('QR generation failed:', err);
      res.status(500).json({ error: 'Failed to generate QR code' });
    }
  });

  // Watch Party local streaming upload (Host-only, streams directly to temp disk, zero RAM bloat)
  app.post('/api/watch-party/upload', (req, res) => {
    if (!isValidHostUploadToken(ctx, req.headers['x-host-token'])) {
      res.status(403).json({
        ok: false,
        error: 'Only the verified Host device can load a Watch Party video.',
      });
      return;
    }

    const rawMime = sanitizeText(req.headers['content-type'] || req.query.mimeType, 80);
    const mimeType =
      rawMime && rawMime.toLowerCase().startsWith('video/')
        ? rawMime.split(';')[0].trim()
        : 'video/mp4';
    const videoId = `wp-${crypto.randomUUID().slice(0, 12)}`;
    const tmpPath = path.join(os.tmpdir(), `letter_watch_party_${videoId}.bin`);
    const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB safety cap

    const out = fs.createWriteStream(tmpPath);
    let totalBytes = 0;
    let aborted = false;

    const failUpload = (status: number, message: string) => {
      if (aborted) return;
      aborted = true;
      out.destroy();
      fs.unlink(tmpPath, () => {});
      if (!res.headersSent) {
        res.status(status).json({ ok: false, error: message });
      }
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_VIDEO_BYTES) {
        failUpload(413, 'Video exceeds the 4 GB local streaming limit.');
      }
    });

    req.on('aborted', () => {
      failUpload(499, 'Upload cancelled.');
    });

    req.on('error', () => {
      failUpload(500, 'Stream upload failed.');
    });

    out.on('error', () => {
      failUpload(500, 'Could not write local video buffer.');
    });

    out.on('finish', () => {
      if (aborted) return;
      if (totalBytes <= 0) {
        failUpload(400, 'Empty video file.');
        return;
      }

      const previous = ctx.watchPartyMediaFile;
      ctx.watchPartyMediaFile = {
        videoId,
        filePath: tmpPath,
        mimeType,
        sizeBytes: totalBytes,
      };
      if (previous?.filePath && previous.filePath !== tmpPath) {
        fs.unlink(previous.filePath, () => {});
      }

      res.json({
        ok: true,
        videoId,
        mimeType,
        sizeBytes: totalBytes,
        streamPath: `/api/watch-party/stream/${encodeURIComponent(videoId)}`,
      });
    });

    req.pipe(out);
  });

  // Watch Party HTTP 206 Partial Content byte-range video streamer (GET + HEAD, RFC 9110 suffix range safe)
  const handleWatchPartyStream = (req: express.Request, res: express.Response) => {
    const requestedId = sanitizeText(req.params.videoId, 64);
    const media = ctx.watchPartyMediaFile;
    if (!media || media.videoId !== requestedId || !fs.existsSync(media.filePath)) {
      res.status(404).json({ error: 'Video stream not found.' });
      return;
    }

    const totalSize = media.sizeBytes;
    const rangeHeader = req.headers.range;
    const isHead = req.method === 'HEAD';
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', media.mimeType || 'video/mp4');

    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, totalSize);
      if (parsed.kind === 'invalid') {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      if (parsed.kind === 'valid') {
        const { start, end } = parsed;
        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(chunkSize));
        if (isHead) {
          res.end();
          return;
        }

        const stream = fs.createReadStream(media.filePath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
        });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(totalSize));
    if (isHead) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(media.filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };

  app.get('/api/watch-party/stream/:videoId', handleWatchPartyStream);
  app.head('/api/watch-party/stream/:videoId', handleWatchPartyStream);

  // High-speed disk-backed HTTP File Relay Upload (supports up to 10 GB, zero RAM bloat, resumable ?offset=)
  app.post('/api/files/upload', (req, res) => {
    const transferId = sanitizeText(req.query.transferId || req.headers['x-transfer-id'], 80);
    const deviceId = sanitizeText(req.query.deviceId || req.headers['x-device-id'], 64);
    const offsetRaw = Number(req.query.offset ?? req.headers['x-upload-offset'] ?? 0);
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;

    if (!transferId || !deviceId) {
      res.status(400).json({ ok: false, error: 'Missing transferId or deviceId.' });
      return;
    }

    const transfer = ctx.activeTransfers.get(transferId);
    if (!transfer || transfer.senderDeviceId !== deviceId) {
      res.status(403).json({ ok: false, error: 'Transfer not authorized.' });
      return;
    }

    const MAX_RELAY_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB cap
    if (transfer.sizeBytes > MAX_RELAY_FILE_BYTES) {
      res.status(413).json({ ok: false, error: 'File exceeds the 10 GB local relay limit.' });
      return;
    }

    const existingStaged = ctx.stagedFiles.get(transferId);
    const tmpPath =
      existingStaged?.filePath ||
      path.join(os.tmpdir(), `letter_relay_${transferId.replace(/[^A-Za-z0-9_-]/g, '_')}.bin`);

    let actualOffset = 0;
    if (offset > 0 && fs.existsSync(tmpPath)) {
      try {
        const stat = fs.statSync(tmpPath);
        actualOffset = Math.min(offset, stat.size);
      } catch {
        actualOffset = 0;
      }
    }

    const out = fs.createWriteStream(tmpPath, actualOffset > 0 ? { flags: 'r+', start: actualOffset } : { flags: 'w' });
    let writtenThisReq = 0;
    let settled = false;

    const failUpload = (status: number, message: string, unlinkFile = false) => {
      if (settled) return;
      settled = true;
      out.destroy();
      if (unlinkFile) {
        ctx.stagedFiles.delete(transferId);
        fs.unlink(tmpPath, () => {});
      }
      if (!res.headersSent) {
        res.status(status).json({ ok: false, error: message, uploadedBytes: actualOffset + writtenThisReq });
      }
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      writtenThisReq += chunk.length;
      if (actualOffset + writtenThisReq > MAX_RELAY_FILE_BYTES) {
        failUpload(413, 'File exceeds the 10 GB local relay limit.', true);
      }
    });

    req.on('aborted', () => {
      // Preserve partial file on pause/abort so resume can continue from exact byte offset
      if (settled) return;
      settled = true;
      out.end();
      const totalSoFar = actualOffset + writtenThisReq;
      ctx.stagedFiles.set(transferId, {
        transferId,
        filePath: tmpPath,
        name: transfer.name,
        mimeType: transfer.mimeType,
        sizeBytes: transfer.sizeBytes,
        uploadedBytes: totalSoFar,
        senderDeviceId: transfer.senderDeviceId,
        targetThreadId: transfer.targetThreadId,
        targetGroupId: transfer.targetGroupId,
        completed: false,
        createdAt: existingStaged?.createdAt ?? Date.now(),
      });
    });

    req.on('error', () => {
      failUpload(500, 'Upload stream interrupted.');
    });

    out.on('error', () => {
      failUpload(500, 'Disk write failed for file relay.', true);
    });

    out.on('finish', () => {
      if (settled) return;
      settled = true;

      const totalBytes = actualOffset + writtenThisReq;
      const isComplete = totalBytes >= transfer.sizeBytes;
      ctx.stagedFiles.set(transferId, {
        transferId,
        filePath: tmpPath,
        name: transfer.name,
        mimeType: transfer.mimeType,
        sizeBytes: transfer.sizeBytes,
        uploadedBytes: totalBytes,
        senderDeviceId: transfer.senderDeviceId,
        targetThreadId: transfer.targetThreadId,
        targetGroupId: transfer.targetGroupId,
        completed: isComplete,
        createdAt: existingStaged?.createdAt ?? Date.now(),
      });

      const downloadUrl = `/api/files/download/${encodeURIComponent(transferId)}`;
      if (isComplete) {
        transfer.receivedChunks = 100;
        transfer.transferredMB = transfer.sizeMB;
        transfer.status = 'completed';
        transfer.downloadUrl = downloadUrl;

        // Patch stored message meta so reconnecting/late-joining peers also get downloadUrl
        if (transfer.targetGroupId) {
          const gMsgs = ctx.groupMessagesByGroupId.get(transfer.targetGroupId);
          const gTarget = gMsgs?.find((m) => m.fileTransfer?.id === transferId);
          if (gTarget?.fileTransfer) {
            gTarget.fileTransfer = { ...transfer };
          }
          const grp = ctx.groups.get(transfer.targetGroupId);
          if (grp) {
            emitToGroupMembers(io, ctx, grp, 'file:http_status', {
              transferId,
              receivedChunks: 100,
              transferredMB: transfer.sizeMB,
              speedMBps: transfer.speedMBps,
              status: 'completed',
              downloadUrl,
            });
          }
        } else if (transfer.targetThreadId) {
          const dMsgs = ctx.directMessagesByThread.get(transfer.targetThreadId);
          const dTarget = dMsgs?.find((m) => m.fileTransfer?.id === transferId);
          if (dTarget?.fileTransfer) {
            dTarget.fileTransfer = { ...transfer };
          }
          const parts = transfer.targetThreadId.split(':');
          if (parts.length === 3) {
            io.to(`peer:${parts[1]}`).to(`peer:${parts[2]}`).emit('file:http_status', {
              transferId,
              receivedChunks: 100,
              transferredMB: transfer.sizeMB,
              speedMBps: transfer.speedMBps,
              status: 'completed',
              downloadUrl,
            });
          }
        }
        ctx.activeTransfers.delete(transferId);
      }

      res.json({
        ok: true,
        transferId,
        uploadedBytes: totalBytes,
        completed: isComplete,
        downloadUrl: isComplete ? downloadUrl : undefined,
      });
    });

    req.pipe(out);
  });

  // High-speed disk-backed HTTP File Relay Download (GET + HEAD, HTTP 206 Byte-Range, zero RAM bloat)
  const handleFileRelayDownload = (req: express.Request, res: express.Response) => {
    const transferId = sanitizeText(req.params.transferId, 80);
    const deviceId = sanitizeText(req.query.deviceId || req.headers['x-device-id'], 64);
    const staged = ctx.stagedFiles.get(transferId);

    if (!staged || !staged.completed || !fs.existsSync(staged.filePath)) {
      res.status(404).json({ error: 'File is no longer available on the host.' });
      return;
    }

    if (deviceId && !canAccessTransfer(ctx, staged, deviceId)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const totalSize = staged.uploadedBytes || staged.sizeBytes;
    const safeName = sanitizeFilename(staged.name);
    const asciiFallback = safeName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '_');
    const isHead = req.method === 'HEAD';
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', staged.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
    );

    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, totalSize);
      if (parsed.kind === 'invalid') {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      if (parsed.kind === 'valid') {
        const { start, end } = parsed;
        const chunkLen = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(chunkLen));
        if (isHead) {
          res.end();
          return;
        }
        const stream = fs.createReadStream(staged.filePath, { start, end, highWaterMark: 256 * 1024 });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
        });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(totalSize));
    if (isHead) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(staged.filePath, { highWaterMark: 256 * 1024 });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };

  app.get('/api/files/download/:transferId', handleFileRelayDownload);
  app.head('/api/files/download/:transferId', handleFileRelayDownload);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Mount all modular Socket.io plugins via central registry
  registerSocketModules(io, ctx);

  // Socket.io host IP sync & manual refresh listener
  io.on('connection', (socket) => {
    socket.emit('host:info', buildHostInfoPayload());
    socket.on('host:refresh_ip', () => {
      if (!checkSocketRateLimit(ctx, socket.id, 'host:refresh_ip', 5, 10000)) return;
      emitHostInfoBroadcast();
    });
  });

  // Periodically check if host enabled hotspot / IP changed and notify clients live
  let lastKnownIp = initialNet.ip;
  setInterval(() => {
    const live = getHotspotIP();
    if (live.ip !== lastKnownIp) {
      lastKnownIp = live.ip;
      emitHostInfoBroadcast();
    }
  }, 10 * 1000);

  // Auto-vanish chats & expired host data older than 1 day (24h) every 60 seconds
  setInterval(() => {
    pruneExpiredMessages(ctx);
  }, 60 * 1000);

  // Dual HTTP + Self-Signed HTTPS TCP multiplexer on port 3000
  await new Promise<void>((resolve) => {
    httpsServer.listen(0, '127.0.0.1', () => resolve());
  });
  const httpsAddr = httpsServer.address();
  const internalHttpsPort = typeof httpsAddr === 'object' && httpsAddr ? httpsAddr.port : 0;

  const multiplexServer = net.createServer((socket) => {
    socket.once('data', (chunk: Buffer) => {
      if (chunk.length > 0 && chunk[0] === 0x16 && internalHttpsPort > 0) {
        const upstream = net.connect(internalHttpsPort, '127.0.0.1', () => {
          upstream.write(chunk);
          socket.pipe(upstream);
          upstream.pipe(socket);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
      } else {
        socket.pause();
        socket.unshift(chunk);
        httpServer.emit('connection', socket);
        socket.resume();
      }
    });
    socket.on('error', () => {});
  });

  // Ensure any staged temporary media/file relay files are removed on server shutdown
  const cleanupTempMediaOnExit = () => {
    const staged = ctx.watchPartyMediaFile?.filePath;
    if (staged) {
      try {
        fs.unlinkSync(staged);
      } catch {
        // Ignore already-deleted file
      }
      ctx.watchPartyMediaFile = null;
    }
    for (const file of ctx.stagedFiles.values()) {
      if (file.filePath) {
        try {
          fs.unlinkSync(file.filePath);
        } catch {
          // Ignore already-deleted file
        }
      }
    }
    ctx.stagedFiles.clear();
  };
  process.once('SIGINT', () => {
    cleanupTempMediaOnExit();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    cleanupTempMediaOnExit();
    process.exit(0);
  });

  multiplexServer.listen(PORT, '0.0.0.0', () => {
    console.log('');
    console.log('==============================================================');
    console.log('  Offline Connect Hub — Auto-Detected Local LAN Server Ready');
    console.log('==============================================================');
    console.log(`  Hotspot IP:  ${initialNet.ip} (${initialNet.interfaceName})`);
    console.log(`  Local HTTPS: https://${initialNet.ip}:${PORT}`);
    console.log(`  Local HTTP:  http://${initialNet.ip}:${PORT}`);
    console.log(`  Cert SHA256: ${certFingerprint}`);
    console.log('==============================================================');
    console.log('');
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
