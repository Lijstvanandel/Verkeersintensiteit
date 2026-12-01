import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { NdwWorker } from './src/server/ndwWorker';
import {
  OSL_ISSUER,
  OSL_LOGOUT_API_URL,
  OSL_TOKEN_URL,
  extractBearerToken,
  requireOslExportAuth,
  verifyOslAccessToken,
} from './src/server/oslAuth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isProduction = process.env.NODE_ENV === 'production';

function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (args[i].startsWith('--port=')) {
      const parsed = Number(args[i].slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  const appPort = Number(process.env.APP_PORT);
  if (Number.isFinite(appPort) && appPort > 0) return appPort;
  const isAiStudioContainer = fs.existsSync('/app/control-plane-api');
  const envPort = Number(process.env.PORT);
  if (!isAiStudioContainer && Number.isFinite(envPort) && envPort > 0) {
    return envPort;
  }
  return 3000;
}

const PORT = resolveServerPort();
const FALLBACK_POLYGON_FILE = path.resolve(__dirname, 'src/data/steenwijkerlandPolygon.json');
const ADJACENT_POLYGONS_FILE = path.resolve(__dirname, 'src/data/adjacentMunicipalities.json');
const NDW_CACHE_DIR = path.resolve(__dirname, 'src/data/ndw-cache');

const ndwWorker = new NdwWorker(FALLBACK_POLYGON_FILE, ADJACENT_POLYGONS_FILE, NDW_CACHE_DIR);

async function sendGzippedGeoJson(
  req: express.Request,
  res: express.Response,
  layer: 'situations' | 'bridges' | 'drips' | 'speeds' | 'traveltimes' | 'coverage'
) {
  try {
    const requestedAll = req.query.scope === 'all';
    if (requestedAll) {
      const token = extractBearerToken(req);
      if (!token) {
        return res.status(401).json({
          error: 'OSL SSO-login vereist om Heel NL weer te geven',
          code: 'auth_required',
          issuer: OSL_ISSUER,
        });
      }
      const verified = await verifyOslAccessToken(token);
      if (!verified.ok) {
        return res.status(verified.status).json({
          error: verified.error || 'OSL authenticatie vereist voor Heel NL',
          code: verified.status === 403 ? 'insufficient_scope' : 'invalid_token',
          issuer: OSL_ISSUER,
        });
      }
    }

    const scope: 'gm1708' | 'all' = requestedAll ? 'all' : 'gm1708';
    const { gzipped } = ndwWorker.getLayerBuffer(layer, scope);
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
    res.setHeader('Cache-Control', requestedAll ? 'private, max-age=15' : 'public, max-age=15');
    res.setHeader('Vary', requestedAll ? 'Authorization, Accept-Encoding' : 'Accept-Encoding');
    if (acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(gzipped);
    }
    return res.send(zlib.gunzipSync(gzipped));
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || `Fout bij ophalen NDW-laag ${layer}` });
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // 1. Gemeentegrens Steenwijkerland (GM1708 MultiPolygon) + buurgemeenten
  const sendBoundary = (_req: express.Request, res: express.Response) => {
    try {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json(ndwWorker.getBoundary());
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Fout bij ophalen GM1708 grens' });
    }
  };

  const sendAdjacent = (_req: express.Request, res: express.Response) => {
    try {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json(ndwWorker.getAdjacentBoundaries());
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Fout bij ophalen buurgemeenten' });
    }
  };

  app.get('/api/boundary', sendBoundary);
  app.get('/api/radar/boundary', sendBoundary);
  app.get('/api/adjacent-boundaries', sendAdjacent);
  app.get('/api/radar/adjacent-boundaries', sendAdjacent);

  // 2. NDW Status API (analoog aan waarisdetreinmap.nl /api/status.json)
  app.get('/api/ndw/status.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(ndwWorker.getStatus());
  });
  app.get('/api/status.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(ndwWorker.getStatus());
  });

  // 3. NDW GeoJSON layers (gzipped voor optimale snelheid)
  app.get('/api/ndw/situations.geojson', (req, res) => sendGzippedGeoJson(req, res, 'situations'));
  app.get('/api/ndw/bridges.geojson', (req, res) => sendGzippedGeoJson(req, res, 'bridges'));
  app.get('/api/ndw/traveltimes.geojson', (req, res) => sendGzippedGeoJson(req, res, 'traveltimes'));
  app.get('/api/ndw/speeds.geojson', (req, res) => sendGzippedGeoJson(req, res, 'speeds'));
  app.get('/api/ndw/drips.geojson', (req, res) => sendGzippedGeoJson(req, res, 'drips'));
  app.get('/api/ndw/coverage.geojson', (req, res) => sendGzippedGeoJson(req, res, 'coverage'));

  // 3a. Brugstatistieken (open & dicht + 24u / week / maand gemiddelden en aantallen)
  app.get('/api/ndw/bridges/stats', async (req, res) => {
    try {
      const requestedAll = req.query.scope === 'all';
      if (requestedAll) {
        const token = extractBearerToken(req);
        if (!token) {
          return res.status(401).json({
            error: 'OSL SSO-login vereist om Heel NL brugstatistieken op te halen',
            code: 'auth_required',
            issuer: OSL_ISSUER,
          });
        }
        const verified = await verifyOslAccessToken(token);
        if (!verified.ok) {
          return res.status(verified.status).json({
            error: verified.error || 'OSL authenticatie vereist voor Heel NL',
            code: verified.status === 403 ? 'insufficient_scope' : 'invalid_token',
            issuer: OSL_ISSUER,
          });
        }
      }

      const scope: 'gm1708' | 'all' = requestedAll ? 'all' : 'gm1708';
      res.setHeader('Cache-Control', 'no-store');
      return res.json(ndwWorker.getBridgeStats(scope));
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij ophalen brugstatistieken' });
    }
  });

  // 3b. Live DRIP PNG-paneelbeeld (gevalideerde PNG-buffer direct uit NDW VmsPublication)
  app.get('/api/ndw/drip-image/:id', (req, res) => {
    const rawId = String(req.params.id || '').trim();
    if (!rawId || rawId.length > 160 || !/^[A-Za-z0-9_.:-]+$/.test(rawId)) {
      return res.status(400).json({ error: 'Ongeldige DRIP-identificatie' });
    }
    const pngBuf = ndwWorker.getDripImage(rawId);
    if (!pngBuf) {
      return res.status(404).end();
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.send(pngBuf);
  });

  // 4. Handmatige refresh trigger (met server-side rate-limit bescherming)
  app.post('/api/ndw/refresh', async (_req, res) => {
    try {
      const result = await ndwWorker.triggerManualRefresh();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Verversen NDW-data mislukt' });
    }
  });

  // 5. GM1708-only Historie, Tijdlijn, Statistieken & Dataset Export
  const VALID_PERIODS = new Set(['day', 'week', 'month', 'weeknum', 'monthnum', 'all']);
  const VALID_DATASETS = new Set(['all', 'speeds', 'anomalies']);

  const parsePeriodParams = (req: express.Request) => {
    const rawPeriod = String(req.query.period || 'day').trim();
    const period = (VALID_PERIODS.has(rawPeriod) ? rawPeriod : 'day') as
      | 'day'
      | 'week'
      | 'month'
      | 'weeknum'
      | 'monthnum'
      | 'all';
    const rawWeek = typeof req.query.week === 'string' ? req.query.week.trim() : '';
    const week = /^\d{4}-W\d{2}$/.test(rawWeek) ? rawWeek : null;
    const rawMonth = typeof req.query.month === 'string' ? req.query.month.trim() : '';
    const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;
    const rawDataset = String(req.query.dataset || 'all').trim();
    const dataset = (VALID_DATASETS.has(rawDataset) ? rawDataset : 'all') as
      | 'all'
      | 'speeds'
      | 'anomalies';
    return { period, week, month, dataset };
  };

  app.get('/api/ndw/history/timeline', (req, res) => {
    try {
      const nowMs = Date.now();
      const rawEnd = Number(req.query.end);
      const rawStart = Number(req.query.start);
      const endMs = Number.isFinite(rawEnd) && rawEnd > 0 ? Math.min(nowMs + 3_600_000, rawEnd) : nowMs;
      const startMs =
        Number.isFinite(rawStart) && rawStart > 0
          ? Math.max(endMs - 95 * 86_400_000, rawStart)
          : endMs - 24 * 3_600_000;

      res.setHeader('Cache-Control', 'no-store');
      return res.json(ndwWorker.historyStore.queryTimeline(startMs, endMs));
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij ophalen GM1708-tijdlijn' });
    }
  });

  app.get('/api/ndw/history/stats', (req, res) => {
    try {
      const { period, week, month } = parsePeriodParams(req);
      res.setHeader('Cache-Control', 'no-store');
      return res.json(ndwWorker.historyStore.computeStats(period, week, month));
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij berekenen GM1708-statistieken' });
    }
  });

  app.get('/api/ndw/history/backup', (req, res) => {
    try {
      const sinceRaw = Number(req.query.since);
      const idsOnly = req.query.idsOnly === '1' || req.query.idsOnly === 'true';
      const limitRaw = Number(req.query.limit);
      const payload = ndwWorker.historyStore.getBackupPayload({
        sinceMs: Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : undefined,
        idsOnly,
        limitCount: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 300,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(payload);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij ophalen GM1708-archiefbackup' });
    }
  });

  app.post('/api/ndw/history/restore', (req, res) => {
    try {
      const snapshots = req.body?.snapshots;
      if (!Array.isArray(snapshots)) {
        return res.status(400).json({ error: 'Ongeldige backup-payload: snapshots array vereist' });
      }
      const result = ndwWorker.historyStore.restoreSnapshots(snapshots);
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij herstellen GM1708-archief' });
    }
  });

  // 5b. OSL SSO Auth Proxy & Verify Routes (Issuer: https://onafhankelijksteenwijkerland.nl)
  app.post('/api/auth/osl/token', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const grantType = String(body.grant_type || '').trim();
      const clientId = String(body.client_id || '').trim();

      if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
        return res.status(400).json({ error: 'unsupported_grant_type' });
      }
      if (!clientId || clientId.length > 100 || !/^[a-zA-Z0-9._-]+$/.test(clientId)) {
        return res.status(400).json({ error: 'invalid_client' });
      }

      const forwardPayload: Record<string, string> = {
        grant_type: grantType,
        client_id: clientId,
      };

      if (grantType === 'authorization_code') {
        const code = String(body.code || '').trim();
        const codeVerifier = String(body.code_verifier || '').trim();
        const redirectUri = String(body.redirect_uri || '').trim();
        if (!code || !codeVerifier || !redirectUri) {
          return res.status(400).json({ error: 'invalid_request' });
        }
        forwardPayload.code = code;
        forwardPayload.code_verifier = codeVerifier;
        forwardPayload.redirect_uri = redirectUri;
      } else {
        const refreshToken = String(body.refresh_token || '').trim();
        if (!refreshToken) {
          return res.status(400).json({ error: 'invalid_request' });
        }
        forwardPayload.refresh_token = refreshToken;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      const upstream = await fetch(OSL_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(forwardPayload),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      const data = await upstream.json().catch(() => ({}));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(upstream.status).json(data);
    } catch (err: any) {
      return res.status(502).json({
        error: 'token_exchange_failed',
        error_description: err?.message || 'Kan OSL token endpoint niet bereiken',
      });
    }
  });

  app.post('/api/auth/osl/logout', async (req, res) => {
    try {
      const token = extractBearerToken(req);
      const refreshToken =
        typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (token) headers.Authorization = `Bearer ${token}`;

      await fetch(OSL_LOGOUT_API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true });
    } catch {
      return res.json({ ok: true });
    }
  });

  app.get('/api/auth/osl/me', async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        authenticated: false,
        error: 'Geen OSL Bearer token aanwezig',
        issuer: OSL_ISSUER,
      });
    }
    const verified = await verifyOslAccessToken(token);
    if (!verified.ok) {
      return res.status(verified.status).json({
        authenticated: false,
        error: verified.error || 'Ongeldige OSL sessie',
        issuer: OSL_ISSUER,
      });
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      authenticated: true,
      user: verified.claims,
      scopes: verified.scopes || [],
      method: verified.method,
    });
  });

  // 5c. OSL SSO-beveiligde dataset exports (RS256 JWKS offline + /api/auth/verify fallback)
  app.get('/api/ndw/export.csv', requireOslExportAuth('export:csv'), (req, res) => {
    try {
      const { period, week, month, dataset } = parsePeriodParams(req);
      const { filename, content } = ndwWorker.historyStore.exportCsv(period, week, month, dataset);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(content);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij exporteren CSV-dataset' });
    }
  });

  app.get('/api/ndw/export.json', requireOslExportAuth('export:json'), (req, res) => {
    try {
      const { period, week, month, dataset } = parsePeriodParams(req);
      const { filename, payload } = ndwWorker.historyStore.exportJson(period, week, month, dataset);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(JSON.stringify(payload, null, 2));
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Fout bij exporteren JSON-dataset' });
    }
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      ndw: ndwWorker.getStatus().layers,
      gm1708_archive: ndwWorker.historyStore.getArchiveMeta(),
    });
  });

  if (!isProduction) {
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

  const srv = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Verkeersintensiteit Steenwijkerland (NDW DATEX II v3) gestart op http://0.0.0.0:${PORT}`);
    ndwWorker.start();
  });

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Ontvangen ${signal}, NDW worker wordt gestopt...`);
    ndwWorker.stop();
    try {
      srv.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    } catch {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Fout bij starten NDW server:', err);
});
