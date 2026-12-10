import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLog } from './plant/logbook.js';
import { demand, PlantError } from './plant/errors.js';
import { auditCsv } from './plant/audit.js';
import { reviewScenarioSeed } from './plant/scenario.js';

function reply(response, payload, options = {}) {
  const { status = 200, type = 'application/json; charset=utf-8', cache = 'no-store', headers = {} } = options;
  response.writeHead(status, {
    'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', ...headers,
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(payload) : payload);
}

async function object(request) {
  demand(/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? ''),
    'content_type', '提交须使用 JSON', 415);
  const parts = [];
  let bytes = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    if (bytes > 24_000) {
      request.resume();
      demand(false, 'too_large', '提交超过处理上限', 413);
    }
    parts.push(part);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(parts).toString());
  } catch {
    demand(false, 'json', '无法解析提交内容');
  }
  demand(data && typeof data === 'object' && !Array.isArray(data), 'json', '需要 JSON 对象');
  return data;
}

const actionRoute = /^\/v1\/work\/(review|pack|test|issue|restart|withdraw|object|objection|dispute|recheck|close|conclude|resolve|finish)$/;
const batchRoute = /^\/v1\/run\/(P-[0-9a-f-]{36})(?:\/(graph|audit\.csv|ledger))?$/;
const publicRoute = /^\/v1\/trace\/(XT-[0-9A-F]{12})$/;
const caseRoute = /^\/v1\/(?:cases|case|objections|objection|reviews?)(?:\/(R-[0-9a-f-]{36})(?:\/(credential))?)?$/;
const credentialRoute = /^\/v1\/(?:credential|records?|record)\/(L-[0-9A-Za-z]+)\/(\d+)$/;
const lotCredentialsRoute = /^\/v1\/lot\/(L-[0-9A-Za-z]+)\/credentials$/;
const assetRoute = /^\/assets\/[a-zA-Z0-9_-]+\.js$/;

async function handle(log, request, response, url, root) {
  const path = url.pathname;
  const action = actionRoute.exec(path);
  if (action) {
    demand(request.method === 'POST', 'method', '此入口须使用 POST', 405);
    return reply(response, log.apply(action[1], request.headers['x-operation-id'], await object(request)), { status: 201 });
  }
  demand(request.method === 'GET', 'method', '此入口须使用 GET', 405);
  if (path === '/v1/inventory') return reply(response, { lots: log.lots() });
  if (path === '/v1/floor') return reply(response, { runs: log.board() });

  const caseMatch = caseRoute.exec(path);
  if (caseMatch) {
    const [, caseId, credentialFlag] = caseMatch;
    if (!caseId) return reply(response, { cases: log.cases() });
    if (credentialFlag === 'credential') {
      const origin = 'http://' + (request.headers.host || '127.0.0.1:4188');
      const receipt = log.caseCredential(caseId, origin);
      return reply(response, receipt, {
        type: 'application/json; charset=utf-8',
        headers: { 'Content-Disposition': 'attachment; filename="review-' + caseId + '.json"' },
      });
    }
    return reply(response, log.case(caseId));
  }

  const credentialMatch = credentialRoute.exec(path);
  if (credentialMatch) {
    const [, lotId, seq] = credentialMatch;
    return reply(response, log.credential(lotId, Number(seq)));
  }

  const lotCredentialsMatch = lotCredentialsRoute.exec(path);
  if (lotCredentialsMatch) {
    const [, lotId] = lotCredentialsMatch;
    return reply(response, log.credentials(lotId, {
      limit: url.searchParams.get('limit') ?? undefined,
      before: url.searchParams.get('before') ?? undefined,
    }));
  }

  const batch = batchRoute.exec(path);
  if (batch) {
    const [, id, variant] = batch;
    if (variant === 'graph') return reply(response, log.graph(id));
    if (variant === 'ledger') return reply(response, { run: id, items: log.ledger(id) });
    if (variant === 'audit.csv') {
      return reply(response, auditCsv(log.graph(id)), {
        type: 'text/csv; charset=utf-8',
        headers: { 'Content-Disposition': 'attachment; filename="audit-' + id + '.csv"' },
      });
    }
    return reply(response, log.runView(id));
  }

  const scan = publicRoute.exec(path);
  if (scan) return reply(response, log.trace(scan[1]));
  if (path === '/' || /^\/trace\/XT-[0-9A-F]{12}$/.test(path)) {
    return reply(response, await readFile(join(root, 'index.html')), {
      type: 'text/html; charset=utf-8', cache: 'no-cache',
    });
  }
  if (path === '/sheet.css') return reply(response, await readFile(join(root, 'sheet.css')), {
    type: 'text/css; charset=utf-8', cache: 'no-cache',
  });
  if (assetRoute.test(path)) {
    return reply(response, await readFile(join(root, path.slice(1))), {
      type: 'application/javascript; charset=utf-8',
      cache: path.endsWith('/lineage-worker.js') ? 'no-cache' : 'public,max-age=31536000,immutable',
    });
  }
  demand(false, 'missing', '页面或接口不存在', 404);
}

export function workshop({ root, database = ':memory:', seed }) {
  const log = createLog(database, seed);
  const server = createServer(async (request, response) => {
    try {
      await handle(log, request, response, new URL(request.url, 'http://127.0.0.1'), root);
    } catch (error) {
      if (response.destroyed) return;
      const expected = error instanceof PlantError;
      const missing = error.code === 'ENOENT';
      if (!expected && !missing) console.error(error);
      reply(response, {
        code: expected ? error.code : missing ? 'missing' : 'internal',
        message: expected ? error.message : missing ? '找不到构建文件' : '当前操作无法完成',
        context: expected ? error.context : undefined,
      }, { status: expected ? error.status : missing ? 404 : 500 });
    }
  });
  server.once('close', () => log.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const database = resolve(process.env.TRACE_DB || 'var/workshop.sqlite3');
  mkdirSync(dirname(database), { recursive: true });
  const seed = process.env.TRACE_SCENARIO === 'review' ? reviewScenarioSeed() : undefined;
  const server = workshop({ root: resolve(process.env.TRACE_WEB || 'dist/split'), database, seed });
  server.listen(Number(process.env.PORT || 4188), '127.0.0.1', () => {
    console.log('土特产批次追溯台 http://127.0.0.1:' + server.address().port
      + (process.env.TRACE_SCENARIO === 'review' ? '（凭证复查演练场景）' : ''));
  });
}
