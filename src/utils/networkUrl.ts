import { NetworkInfo } from '../types';

export interface ResolvedShareEndpoint {
  url: string;
  protocol: 'https' | 'http';
  port: number;
  ip: string;
  isIdle: boolean;
}

export const DEFAULT_IDLE_NETWORK_INFO: NetworkInfo = {
  ip: '0.0.0.0',
  hostIp: '0.0.0.0',
  allIps: ['0.0.0.0'],
  interfaceName: 'idle',
  port: 8080,
  wsPort: 8081,
  wsUrl: 'ws://0.0.0.0:8081',
  transport: 'native-ws',
  url: 'http://0.0.0.0:8080',
  httpsUrl: 'https://0.0.0.0:8443',
  httpUrl: 'http://0.0.0.0:8080',
  tlsEnabled: false,
  certFingerprint: 'Server Off',
};

export function isIdleBindAddress(ip?: string | null): boolean {
  const normalized = (ip || '').trim();
  return !normalized || normalized === '0.0.0.0';
}

/**
 * Resolves the canonical share URL so the protocol strictly matches the active port:
 * - Idle / 0.0.0.0 -> http://0.0.0.0:8080
 * - Port 8443 -> https://
 * - Port 8080 -> http://
 * - Otherwise -> follows tlsEnabled (defaulting to https unless explicitly false)
 */
export function resolveShareUrl(networkInfo: NetworkInfo): ResolvedShareEndpoint {
  const rawIp = (networkInfo.ip || networkInfo.hostIp || '0.0.0.0').trim();
  const isIdle = isIdleBindAddress(rawIp);
  const ip = isIdle ? '0.0.0.0' : rawIp;
  const parsedPort = Number(networkInfo.port);
  const port = isIdle
    ? 8080
    : Number.isFinite(parsedPort) && parsedPort > 0
      ? parsedPort
      : networkInfo.tlsEnabled === false
        ? 8080
        : 8443;

  let protocol: 'https' | 'http';
  if (isIdle || port === 8080) {
    protocol = 'http';
  } else if (port === 8443) {
    protocol = 'https';
  } else {
    protocol = networkInfo.tlsEnabled === false ? 'http' : 'https';
  }

  return {
    url: `${protocol}://${ip}:${port}`,
    protocol,
    port,
    ip,
    isIdle,
  };
}

/**
 * Parses a Host QR code payload (e.g. https://192.168.43.1:8443, http://192.168.43.1:8080,
 * https://192.168.1.5:3000, or bare 192.168.43.1:8443) into a validated ScannedHostTarget.
 */
export function parseScannedHostUrl(rawValue: string): {
  target: {
    rawUrl: string;
    protocol: 'https' | 'http';
    hostIp: string;
    port: number;
    displayUrl: string;
  } | null;
  error?: string;
} {
  const trimmed = (rawValue || '').trim();
  if (!trimmed) {
    return { target: null, error: 'Empty QR code.' };
  }

  // Reject Wi-Fi credential QR codes (WIFI:S:...;) with a helpful hint
  if (/^WIFI:/i.test(trimmed)) {
    return {
      target: null,
      error: 'Wi-Fi QR detected. Scan the letter Host QR.',
    };
  }

  let normalized = trimmed;
  if (/^wss:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^wss:\/\//i, 'https://');
  } else if (/^ws:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^ws:\/\//i, 'http://');
  } else if (!/^https?:\/\//i.test(normalized)) {
    // Allow bare host:port like 192.168.43.1:8443
    normalized = `https://${normalized}`;
  }

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { target: null, error: 'Unsupported QR. Scan the letter Host QR.' };
    }
    const hostIp = parsed.hostname.trim();
    if (!hostIp || hostIp === '0.0.0.0') {
      return { target: null, error: 'Host server is not running yet (0.0.0.0). Start Local Server on Host.' };
    }

    const protocol: 'https' | 'http' = parsed.protocol === 'http:' ? 'http' : 'https';
    const port = parsed.port
      ? Number(parsed.port)
      : protocol === 'https'
        ? 443
        : 80;

    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      return { target: null, error: 'Invalid port in scanned QR code.' };
    }

    const displayUrl = parsed.port
      ? `${protocol}://${hostIp}:${port}`
      : `${protocol}://${hostIp}`;

    return {
      target: {
        rawUrl: trimmed,
        protocol,
        hostIp,
        port,
        displayUrl,
      },
    };
  } catch {
    return {
      target: null,
      error: 'Invalid QR. Scan the letter Host QR.',
    };
  }
}

/**
 * Resolves the direct realtime endpoint for non-native (browser) User sessions
 * after scanning a Host QR code.
 */
export function resolveBrowserRealtimeTarget(target: {
  protocol: 'https' | 'http';
  hostIp: string;
  port: number;
  displayUrl: string;
}): string | null {
  if (typeof window !== 'undefined') {
    const currentOrigin = `${window.location.protocol}//${window.location.host}`;
    if (target.displayUrl.replace(/\/$/, '') === currentOrigin.replace(/\/$/, '')) {
      // Same-origin Node/Preview server
      return null;
    }
  }

  // Android embedded Host ports (8443 -> WSS /ws, 8080/8081 -> WS :8081)
  if (target.port === 8443) {
    return `wss://${target.hostIp}:8443/ws`;
  }
  if (target.port === 8080 || target.port === 8081) {
    return `ws://${target.hostIp}:8081`;
  }

  // Node.js Socket.IO Host server on LAN
  return target.displayUrl;
}

