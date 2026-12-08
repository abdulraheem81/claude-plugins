#!/usr/bin/env node
// Draw Things MCP server: zero dependencies, speaks MCP over stdio (newline-delimited JSON-RPC).
// Talks to the Draw Things app's HTTP API (Settings -> API Server, protocol HTTP, default port 7860),
// saves every generated image full size as PNG, and returns small JPEG previews to the chat.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const SERVER_NAME = 'draw-things';
const SERVER_VERSION = '0.1.0';
const API_URL = (process.env.DRAW_THINGS_URL || 'http://127.0.0.1:7860').replace(/\/+$/, '');
const OUTPUT_DIR = expandHome(process.env.DRAW_THINGS_OUTPUT_DIR || '~/Pictures/DrawThings');
const DEFAULT_WAIT_S = clampNum(Number(process.env.DRAW_THINGS_WAIT_SECONDS || 45), 0, 55);
const PREVIEW_PX = clampNum(Number(process.env.DRAW_THINGS_PREVIEW_PX || 768), 128, 2048);
const MAX_BATCH = 50;

function log(...a) { process.stderr.write(`[draw-things] ${a.join(' ')}\n`); }
function expandHome(p) { return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p; }
function clampNum(n, lo, hi) { return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP to Draw Things (no client-side timeout: upscaled renders can take minutes) ----------
function request(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(API_URL + urlPath);
    const lib = url.protocol === 'https:' ? https : http;
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = lib.request(url, {
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Draw Things API returned HTTP ${res.statusCode}: ${text.slice(0, 300)}`));
        }
        try { resolve(JSON.parse(text)); } catch { reject(new Error(`Unexpected non-JSON reply from Draw Things: ${text.slice(0, 200)}`)); }
      });
    });
    req.on('error', (e) => {
      if (e.code === 'ECONNREFUSED') {
        reject(new Error(`Cannot reach Draw Things at ${API_URL}. Open Draw Things, go to Settings, turn on "API Server" with protocol HTTP and port ${url.port || 7860}.`));
      } else reject(e);
    });
    if (data) req.write(data);
    req.end();
  });
}

// ---------- files & previews ----------
function slug(s, max = 40) {
  const out = String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
  return out || 'image';
}
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
async function uniquePath(base) {
  let candidate = path.join(OUTPUT_DIR, `${base}.png`);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(OUTPUT_DIR, `${base}-${i}.png`);
  return candidate;
}
function pngSize(buf) {
  // PNG IHDR: width at byte 16, height at byte 20
  if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  return null;
}
function makePreview(file, px = PREVIEW_PX) {
  // macOS `sips` makes a small JPEG; elsewhere we skip the preview rather than send a 10 MB PNG.
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(null);
    const out = path.join(os.tmpdir(), `dt-preview-${randomUUID()}.jpg`);
    execFile('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(px), file, '--out', out], async (err) => {
      if (err) { log('preview failed:', err.message); return resolve(null); }
      try { const b = await fsp.readFile(out); await fsp.unlink(out).catch(() => {}); resolve(b.toString('base64')); }
      catch { resolve(null); }
    });
  });
}

// ---------- jobs ----------
const jobs = new Map();
let queue = Promise.resolve();

function createJob(items) {
  const job = {
    id: randomUUID().slice(0, 8),
    created: new Date().toISOString(),
    status: 'queued',
    items: items.map((it, i) => ({ index: i + 1, name: it.name || null, prompt: it.prompt, status: 'queued', files: [], seconds: null, error: null, delivered: false })),
  };
  jobs.set(job.id, job);
  queue = queue.then(() => runJob(job)).catch((e) => log('job error', e.message));
  return job;
}

async function runJob(job) {
  job.status = 'running';
  await fsp.mkdir(OUTPUT_DIR, { recursive: true });
  for (const item of job.items) {
    item.status = 'running';
    const t0 = Date.now();
    try {
      const res = await request('POST', '/sdapi/v1/txt2img', { prompt: item.prompt });
      const images = Array.isArray(res.images) ? res.images.filter(Boolean) : [];
      if (!images.length) throw new Error('Draw Things returned no images.');
      const base = `${stamp()}_${slug(item.name || item.prompt)}`;
      for (let k = 0; k < images.length; k++) {
        const buf = Buffer.from(images[k], 'base64');
        const file = await uniquePath(images.length > 1 ? `${base}-${k + 1}` : base);
        await fsp.writeFile(file, buf);
        item.files.push({ path: file, bytes: buf.length, ...(pngSize(buf) || {}) });
      }
      item.status = 'done';
    } catch (e) {
      item.status = 'error';
      item.error = e.message;
      log('generation failed:', e.message);
    }
    item.seconds = Math.round((Date.now() - t0) / 100) / 10;
  }
  job.status = job.items.every((i) => i.status === 'error') ? 'failed' : 'done';
}

async function waitForJob(job, seconds) {
  const until = Date.now() + seconds * 1000;
  while (job.status !== 'done' && job.status !== 'failed' && Date.now() < until) await sleep(500);
}

async function jobReport(job) {
  const content = [];
  const finishedNow = job.items.filter((i) => (i.status === 'done' || i.status === 'error') && !i.delivered);
  const summary = {
    job_id: job.id,
    status: job.status,
    output_folder: OUTPUT_DIR,
    progress: `${job.items.filter((i) => i.status === 'done' || i.status === 'error').length}/${job.items.length} finished`,
    items: job.items.map(({ delivered, ...rest }) => rest),
  };
  if (job.status === 'queued' || job.status === 'running') {
    summary.next_step = `Still generating. Call drawthings_job_status with job_id "${job.id}" to wait for the rest; previews of finished images are attached as they complete.`;
  }
  content.push({ type: 'text', text: JSON.stringify(summary, null, 2) });
  for (const item of finishedNow) {
    item.delivered = true;
    for (const f of item.files) {
      const b64 = await makePreview(f.path);
      if (b64) {
        content.push({ type: 'text', text: `Preview of ${path.basename(f.path)} (full size ${f.width}x${f.height} saved at ${f.path}):` });
        content.push({ type: 'image', data: b64, mimeType: 'image/jpeg' });
      }
    }
  }
  return content;
}

// ---------- tools ----------
const TOOLS = [
  {
    name: 'drawthings_status',
    description: 'Check that the Draw Things API server is reachable and report the model and main settings currently loaded in the app (generation uses whatever is set in Draw Things). Also lists queued or running jobs.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => {
      const s = await request('GET', '/');
      const pick = ['model', 'width', 'height', 'steps', 'sampler', 'guidance_scale', 'batch_size', 'seed', 'upscaler', 'upscaler_scale_factor', 'hires_fix'];
      const settings = Object.fromEntries(pick.filter((k) => k in s).map((k) => [k, s[k]]));
      if (Array.isArray(s.loras)) settings.loras = s.loras.map((l) => `${l.file} @ ${l.weight}`);
      const active = [...jobs.values()].filter((j) => j.status === 'queued' || j.status === 'running').map((j) => ({ job_id: j.id, status: j.status, items: j.items.length }));
      return [{ type: 'text', text: JSON.stringify({ reachable: true, api_url: API_URL, output_folder: OUTPUT_DIR, settings, active_jobs: active }, null, 2) }];
    },
  },
  {
    name: 'drawthings_generate',
    description: 'Generate one image from a text prompt with Draw Things on this Mac, using the model and settings currently loaded in the app. Saves the full-size PNG to the output folder and returns its path plus a preview. Renders can take 1-4 minutes; if it is not finished within the wait time, a job_id is returned to poll with drawthings_job_status.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw.' },
        name: { type: 'string', description: 'Optional short name used in the file name, e.g. "red-fox".' },
        wait_seconds: { type: 'number', description: `How long to wait for the result before returning a job_id (0-55, default ${DEFAULT_WAIT_S}).` },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    handler: async (args) => {
      if (!args.prompt || !String(args.prompt).trim()) throw new Error('prompt is required.');
      const job = createJob([{ prompt: String(args.prompt), name: args.name }]);
      await waitForJob(job, clampNum(args.wait_seconds ?? DEFAULT_WAIT_S, 0, 55));
      return jobReport(job);
    },
  },
  {
    name: 'drawthings_generate_batch',
    description: `Queue several prompts at once (up to ${MAX_BATCH}); Draw Things renders them one after another. Each image is saved full size to the output folder. Returns whatever finished within the wait time plus a job_id; keep calling drawthings_job_status until status is "done".`,
    inputSchema: {
      type: 'object',
      properties: {
        prompts: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_BATCH,
          description: 'List of images to make.',
          items: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'What to draw.' },
              name: { type: 'string', description: 'Optional short name used in the file name.' },
            },
            required: ['prompt'],
            additionalProperties: false,
          },
        },
        wait_seconds: { type: 'number', description: `How long to wait before returning (0-55, default ${DEFAULT_WAIT_S}).` },
      },
      required: ['prompts'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const list = Array.isArray(args.prompts) ? args.prompts : [];
      if (!list.length) throw new Error('prompts must be a non-empty list.');
      if (list.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} prompts per batch.`);
      for (const p of list) if (!p || !String(p.prompt || '').trim()) throw new Error('Every item needs a prompt.');
      const job = createJob(list.map((p) => ({ prompt: String(p.prompt), name: p.name })));
      await waitForJob(job, clampNum(args.wait_seconds ?? DEFAULT_WAIT_S, 0, 55));
      return jobReport(job);
    },
  },
  {
    name: 'drawthings_job_status',
    description: 'Wait for and report on a generation job started by drawthings_generate or drawthings_generate_batch. Returns previews of images that finished since the last report.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        wait_seconds: { type: 'number', description: `How long to wait for progress (0-55, default ${DEFAULT_WAIT_S}).` },
      },
      required: ['job_id'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const job = jobs.get(String(args.job_id));
      if (!job) throw new Error(`No job "${args.job_id}". Jobs are kept only while this server runs; check drawthings_list_images for saved files.`);
      const before = job.items.filter((i) => i.status === 'done' || i.status === 'error').length;
      const until = Date.now() + clampNum(args.wait_seconds ?? DEFAULT_WAIT_S, 0, 55) * 1000;
      while (job.status !== 'done' && job.status !== 'failed' && Date.now() < until) {
        if (job.items.filter((i) => i.status === 'done' || i.status === 'error').length > before) break;
        await sleep(500);
      }
      return jobReport(job);
    },
  },
  {
    name: 'drawthings_list_images',
    description: 'List images saved in the Draw Things output folder, newest first.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'How many to list (default 20, max 200).' } },
      additionalProperties: false,
    },
    handler: async (args) => {
      await fsp.mkdir(OUTPUT_DIR, { recursive: true });
      const names = (await fsp.readdir(OUTPUT_DIR)).filter((n) => /\.(png|jpe?g|webp)$/i.test(n));
      const stats = await Promise.all(names.map(async (n) => {
        const st = await fsp.stat(path.join(OUTPUT_DIR, n));
        return { filename: n, path: path.join(OUTPUT_DIR, n), bytes: st.size, modified: st.mtime.toISOString() };
      }));
      stats.sort((a, b) => b.modified.localeCompare(a.modified));
      const limit = clampNum(args.limit ?? 20, 1, 200);
      return [{ type: 'text', text: JSON.stringify({ output_folder: OUTPUT_DIR, total: stats.length, images: stats.slice(0, limit) }, null, 2) }];
    },
  },
  {
    name: 'drawthings_get_image',
    description: 'Show a saved image from the output folder in the chat as a preview (JPEG, longest side up to max_px). The full-size file stays on disk at the returned path.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'File name from drawthings_list_images (or a full path inside the output folder).' },
        max_px: { type: 'number', description: `Longest side of the preview in pixels (128-2048, default ${PREVIEW_PX}).` },
      },
      required: ['filename'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const file = path.resolve(OUTPUT_DIR, path.basename(String(args.filename)));
      if (!fs.existsSync(file)) throw new Error(`No file named "${path.basename(String(args.filename))}" in ${OUTPUT_DIR}.`);
      const b64 = await makePreview(file, clampNum(args.max_px ?? PREVIEW_PX, 128, 2048));
      const content = [{ type: 'text', text: `Full-size file: ${file}` }];
      if (b64) content.push({ type: 'image', data: b64, mimeType: 'image/jpeg' });
      else content.push({ type: 'text', text: 'Preview could not be made (needs macOS sips).' });
      return content;
    },
  },
];

// ---------- MCP stdio plumbing ----------
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

let inflight = 0, stdinClosed = false;
function maybeExit() { if (stdinClosed && inflight === 0) process.exit(0); }

async function handle(msg) {
  inflight++;
  try { await handleInner(msg); } finally { inflight--; maybeExit(); }
}

async function handleInner(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize':
        return send({ jsonrpc: '2.0', id, result: {
          protocolVersion: params?.protocolVersion || '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: 'Generates images with the Draw Things app on this Mac. Images are saved full size to the output folder; previews come back in tool results. Long renders return a job_id to poll with drawthings_job_status.',
        } });
      case 'ping':
        return isRequest && send({ jsonrpc: '2.0', id, result: {} });
      case 'tools/list':
        return send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ handler, ...t }) => t) } });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
        try {
          const content = await tool.handler(params?.arguments || {});
          return send({ jsonrpc: '2.0', id, result: { content } });
        } catch (e) {
          return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
        }
      }
      default:
        if (isRequest) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    if (isRequest) send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg);
  }
});
process.stdin.on('end', () => { stdinClosed = true; maybeExit(); });
log(`ready; API ${API_URL}; saving to ${OUTPUT_DIR}`);
