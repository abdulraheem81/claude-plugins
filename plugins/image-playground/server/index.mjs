#!/usr/bin/env node
// Image Playground MCP server: zero dependencies, speaks MCP over stdio (newline-delimited JSON-RPC).
// Generates images with Apple's Image Playground by running a Shortcuts shortcut from the command line:
//   shortcuts run "<name>" -i prompt.txt -o image.png
// The shortcut (set up once by the user) takes text in, runs "Create Image", and outputs the image.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const SERVER_NAME = 'image-playground';
const SERVER_VERSION = '0.2.0';
const SHORTCUT = process.env.IMAGE_PLAYGROUND_SHORTCUT || 'Claude Image Playground';
const OUTPUT_DIR = expandHome(process.env.IMAGE_PLAYGROUND_OUTPUT_DIR || '~/Pictures/ImagePlayground');
const DEFAULT_WAIT_S = clampNum(Number(process.env.IMAGE_PLAYGROUND_WAIT_SECONDS || 45), 0, 55);
const PREVIEW_PX = clampNum(Number(process.env.IMAGE_PLAYGROUND_PREVIEW_PX || 768), 128, 2048);
const RUN_TIMEOUT_S = clampNum(Number(process.env.IMAGE_PLAYGROUND_TIMEOUT_SECONDS || 300), 30, 1800);
const MAX_BATCH = 50;

const SETUP_STEPS = [
  'Open the Shortcuts app and create a new shortcut named exactly "' + SHORTCUT + '".',
  'In the shortcut details (the (i) panel), make it accept input: set "Receive" to Text and Files, and "If there is no input" to Stop.',
  'Add the action "Get Text from Input" (input: Shortcut Input).',
  'Add the Image Playground action "Create Image". Set its description/prompt to the Text from the previous step and its style to "Any Style" (so styles can be named in the prompt). If it has a "Show" or preview option, turn it off.',
  'Add "Stop and Output" with the Image from Create Image.',
  'Run it once from the Shortcuts app with some text to grant any permissions it asks for.',
];

function log(...a) { process.stderr.write(`[image-playground] ${a.join(' ')}\n`); }
function expandHome(p) { return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p; }
function clampNum(n, lo, hi) { return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, timeoutS) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = timeoutS ? setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutS * 1000) : null;
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: -1, out, err: e.message, timedOut }); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, out, err, timedOut }); });
  });
}

function requireMac() {
  if (process.platform !== 'darwin') throw new Error('Image Playground only runs on macOS.');
}

async function shortcutExists() {
  const r = await run('shortcuts', ['list'], 30);
  if (r.code !== 0) throw new Error(`Could not list shortcuts: ${(r.err || r.out).trim() || 'the "shortcuts" command failed'}.`);
  const names = r.out.split('\n').map((s) => s.trim()).filter(Boolean);
  return names.includes(SHORTCUT);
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
function uniquePath(base, ext) {
  let candidate = path.join(OUTPUT_DIR, `${base}.${ext}`);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(OUTPUT_DIR, `${base}-${i}.${ext}`);
  return candidate;
}
function sniffExt(buf) {
  if (buf.length > 8 && buf.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.length > 12 && buf.toString('ascii', 4, 8) === 'ftyp') return 'heic';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
function imageSize(file) {
  return new Promise((resolve) => {
    execFile('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], (err, stdout) => {
      if (err) return resolve({});
      const w = /pixelWidth:\s*(\d+)/.exec(stdout), h = /pixelHeight:\s*(\d+)/.exec(stdout);
      resolve(w && h ? { width: Number(w[1]), height: Number(h[1]) } : {});
    });
  });
}
function makePreview(file, px = PREVIEW_PX) {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(null);
    const out = path.join(os.tmpdir(), `ip-preview-${randomUUID()}.jpg`);
    execFile('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(px), file, '--out', out], async (err) => {
      if (err) { log('preview failed:', err.message); return resolve(null); }
      try { const b = await fsp.readFile(out); await fsp.unlink(out).catch(() => {}); resolve(b.toString('base64')); }
      catch { resolve(null); }
    });
  });
}

// ---------- one generation ----------
async function generateOne(prompt, name) {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'ip-run-'));
  const inFile = path.join(work, 'prompt.txt');
  const outFile = path.join(work, 'image.png');
  try {
    await fsp.writeFile(inFile, prompt, 'utf8');
    const r = await run('shortcuts', ['run', SHORTCUT, '-i', inFile, '-o', outFile, '--output-type', 'public.png'], RUN_TIMEOUT_S);
    if (r.timedOut) throw new Error(`The shortcut "${SHORTCUT}" did not finish within ${RUN_TIMEOUT_S} s. It may be waiting for a confirmation or showing a preview; open Shortcuts and check the shortcut runs without asking anything.`);
    if (r.code !== 0) {
      const msg = (r.err || r.out).trim();
      if (/couldn.t find|not found|no shortcut/i.test(msg)) throw new Error(`No shortcut named "${SHORTCUT}". Run imageplayground_status for setup steps.`);
      throw new Error(`The shortcut failed: ${msg || `exit code ${r.code}`}. Image Playground may be unavailable (Apple Intelligence off, usage limit reached, or the prompt was declined).`);
    }
    if (!fs.existsSync(outFile) || (await fsp.stat(outFile)).size === 0) {
      throw new Error(`The shortcut ran but produced no image. Make sure it ends with "Stop and Output" of the image from "Create Image".`);
    }
    const buf = await fsp.readFile(outFile);
    const ext = sniffExt(buf) || 'png';
    await fsp.mkdir(OUTPUT_DIR, { recursive: true });
    const dest = uniquePath(`${stamp()}_${slug(name || prompt)}`, ext);
    await fsp.writeFile(dest, buf);
    return { path: dest, bytes: buf.length, ...(await imageSize(dest)) };
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function withStyle(prompt, style) {
  const s = String(style || '').trim();
  return s ? `${prompt.trim()}, in ${s} style` : prompt.trim();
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
  for (const item of job.items) {
    item.status = 'running';
    const t0 = Date.now();
    try {
      item.files.push(await generateOne(item.prompt, item.name));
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

const finished = (i) => i.status === 'done' || i.status === 'error';

async function waitForJob(job, seconds) {
  const until = Date.now() + seconds * 1000;
  while (job.status !== 'done' && job.status !== 'failed' && Date.now() < until) await sleep(500);
}

async function jobReport(job) {
  const content = [];
  const finishedNow = job.items.filter((i) => finished(i) && !i.delivered);
  const summary = {
    job_id: job.id,
    status: job.status,
    output_folder: OUTPUT_DIR,
    progress: `${job.items.filter(finished).length}/${job.items.length} finished`,
    items: job.items.map(({ delivered, ...rest }) => rest),
  };
  if (job.status === 'queued' || job.status === 'running') {
    summary.next_step = `Still generating. Call imageplayground_job_status with job_id "${job.id}" to wait for the rest; previews of finished images are attached as they complete.`;
  }
  content.push({ type: 'text', text: JSON.stringify(summary, null, 2) });
  for (const item of finishedNow) {
    item.delivered = true;
    for (const f of item.files) {
      const b64 = await makePreview(f.path);
      if (b64) {
        content.push({ type: 'text', text: `Preview of ${path.basename(f.path)} (full size ${f.width || '?'}x${f.height || '?'} saved at ${f.path}):` });
        content.push({ type: 'image', data: b64, mimeType: 'image/jpeg' });
      }
    }
  }
  return content;
}

// ---------- shortcut installer ----------
// Builds the generation shortcut as a plist, signs it with `shortcuts sign`, and opens it so the
// user only has to press "Add Shortcut". The Image Playground action is the App Intent
// com.apple.GenerativePlaygroundApp.GenerateImageIntent; its parameter names are not documented,
// so the prompt is wired to several likely keys (unknown keys are ignored by Shortcuts).
const CREATE_IMAGE_ID = 'com.apple.GenerativePlaygroundApp.GenerateImageIntent';
const PROMPT_KEYS = ['prompt', 'description', 'text', 'concept', 'imageDescription'];

function xmlEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function plist(v, ind = '') {
  const n = ind + '\t';
  if (v === true) return `${ind}<true/>`;
  if (v === false) return `${ind}<false/>`;
  if (typeof v === 'number') return Number.isInteger(v) ? `${ind}<integer>${v}</integer>` : `${ind}<real>${v}</real>`;
  if (typeof v === 'string') return `${ind}<string>${xmlEsc(v)}</string>`;
  if (Array.isArray(v)) return v.length ? `${ind}<array>\n${v.map((x) => plist(x, n)).join('\n')}\n${ind}</array>` : `${ind}<array/>`;
  const keys = Object.keys(v);
  if (!keys.length) return `${ind}<dict/>`;
  return `${ind}<dict>\n${keys.map((k) => `${n}<key>${xmlEsc(k)}</key>\n${plist(v[k], n)}`).join('\n')}\n${ind}</dict>`;
}

function buildShortcutPlist() {
  const textUUID = randomUUID().toUpperCase();
  const imageUUID = randomUUID().toUpperCase();
  const tokenFrom = (uuid, name) => ({
    Value: { string: '￼', attachmentsByRange: { '{0, 1}': { Type: 'ActionOutput', OutputUUID: uuid, OutputName: name } } },
    WFSerializationType: 'WFTextTokenString',
  });
  const createParams = { UUID: imageUUID };
  for (const k of PROMPT_KEYS) createParams[k] = tokenFrom(textUUID, 'Text');
  createParams.AppIntentDescriptor = { BundleIdentifier: 'com.apple.GenerativePlaygroundApp', Name: 'Image Playground', AppIntentIdentifier: 'GenerateImageIntent' };
  const workflow = {
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: '900',
    WFWorkflowClientVersion: '2607.0',
    WFWorkflowHasShortcutInputVariables: true,
    WFWorkflowIcon: { WFWorkflowIconStartColor: 4282601983, WFWorkflowIconGlyphNumber: 59511 },
    WFWorkflowImportQuestions: [],
    WFWorkflowTypes: [],
    WFWorkflowInputContentItemClasses: ['WFStringContentItem', 'WFGenericFileContentItem'],
    WFWorkflowNoInputBehavior: { Name: 'WFWorkflowNoInputBehaviorAskForInput', Parameters: { ItemClass: 'WFStringContentItem' } },
    WFWorkflowOutputContentItemClasses: [],
    WFWorkflowActions: [
      { WFWorkflowActionIdentifier: 'is.workflow.actions.detect.text', WFWorkflowActionParameters: { UUID: textUUID, WFInput: { Value: { Type: 'ExtensionInput' }, WFSerializationType: 'WFTextTokenAttachment' } } },
      { WFWorkflowActionIdentifier: CREATE_IMAGE_ID, WFWorkflowActionParameters: createParams },
      { WFWorkflowActionIdentifier: 'is.workflow.actions.output', WFWorkflowActionParameters: { WFOutput: tokenFrom(imageUUID, 'Image'), WFNoOutputSurfaceBehavior: 'Do Nothing' } },
    ],
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plist(workflow)}\n</plist>\n`;
}

async function installShortcut(overwrite) {
  requireMac();
  if (!overwrite && await shortcutExists()) {
    return { installed: false, message: `A shortcut named "${SHORTCUT}" already exists. Pass overwrite: true to create a fresh copy (Shortcuts will add it alongside; delete the old one so the names match exactly).` };
  }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ip-shortcut-'));
  const xml = path.join(dir, 'unsigned.plist');
  const unsigned = path.join(dir, 'unsigned.shortcut');
  const signed = path.join(dir, `${SHORTCUT}.shortcut`);
  await fsp.writeFile(xml, buildShortcutPlist(), 'utf8');
  let r = await run('plutil', ['-convert', 'binary1', '-o', unsigned, xml], 30);
  if (r.code !== 0) throw new Error(`Could not build the shortcut file: ${(r.err || r.out).trim()}`);
  let mode = 'anyone';
  r = await run('shortcuts', ['sign', '--mode', 'anyone', '--input', unsigned, '--output', signed], 120);
  if (r.code !== 0 || !fs.existsSync(signed)) {
    mode = 'people-who-know-me';
    r = await run('shortcuts', ['sign', '--mode', 'people-who-know-me', '--input', unsigned, '--output', signed], 120);
  }
  if (r.code !== 0 || !fs.existsSync(signed)) throw new Error(`macOS could not sign the shortcut: ${(r.err || r.out).trim() || 'unknown error'}. Signing needs an internet connection and being signed in to iCloud.`);
  r = await run('open', [signed], 30);
  if (r.code !== 0) throw new Error(`Signed the shortcut but could not open it: ${(r.err || r.out).trim()}. The file is at ${signed}; double-click it to import.`);
  return {
    installed: 'pending_user_confirmation',
    signed_with: mode,
    file: signed,
    next_steps: [
      `Shortcuts should now show a window for "${SHORTCUT}". Press "Add Shortcut".`,
      'Open the new shortcut and check the "Create Image" action: its description should show the blue "Text" token from "Get Text from Input". If the description is empty, click it and choose "Text" from the variables bar.',
      'Set the Create Image style to "Any Style" if it is not already.',
      'Run it once with some text (the play button) to approve permissions, then ask Claude to check status again.',
    ],
  };
}

// ---------- tools ----------
const STYLE_DESC = 'Optional style, appended to the prompt as "in <style> style". Image Playground presets: animation, illustration, sketch; with "Any Style" in the shortcut you can also name others, e.g. photorealistic, oil painting, watercolor.';

const TOOLS = [
  {
    name: 'imageplayground_status',
    description: 'Check that Image Playground generation is set up on this Mac: the shortcuts command works and the generation shortcut exists. Returns setup steps if something is missing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => {
      requireMac();
      const exists = await shortcutExists();
      const active = [...jobs.values()].filter((j) => j.status === 'queued' || j.status === 'running').map((j) => ({ job_id: j.id, status: j.status, items: j.items.length }));
      const result = { ready: exists, shortcut: SHORTCUT, output_folder: OUTPUT_DIR, active_jobs: active };
      if (!exists) { result.setup_steps = SETUP_STEPS; result.automatic_setup = 'Or call imageplayground_install_shortcut to create the shortcut automatically (the user presses "Add Shortcut").'; }
      return [{ type: 'text', text: JSON.stringify(result, null, 2) }];
    },
  },
  {
    name: 'imageplayground_install_shortcut',
    description: 'Create the generation shortcut automatically: builds it, signs it with macOS, and opens it in Shortcuts so the user only presses "Add Shortcut". Use when imageplayground_status reports ready: false and the user wants it set up for them.',
    inputSchema: {
      type: 'object',
      properties: { overwrite: { type: 'boolean', description: 'Create it even if a shortcut with that name exists (default false).' } },
      additionalProperties: false,
    },
    handler: async (args) => [{ type: 'text', text: JSON.stringify(await installShortcut(Boolean(args.overwrite)), null, 2) }],
  },
  {
    name: 'imageplayground_generate',
    description: 'Generate one image with Image Playground from a text prompt. Saves the image to the output folder and returns its path plus a preview. If not finished within the wait time, returns a job_id to poll with imageplayground_job_status.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to create.' },
        style: { type: 'string', description: STYLE_DESC },
        name: { type: 'string', description: 'Optional short name used in the file name.' },
        wait_seconds: { type: 'number', description: `How long to wait before returning a job_id (0-55, default ${DEFAULT_WAIT_S}).` },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    handler: async (args) => {
      requireMac();
      if (!args.prompt || !String(args.prompt).trim()) throw new Error('prompt is required.');
      const job = createJob([{ prompt: withStyle(String(args.prompt), args.style), name: args.name || String(args.prompt) }]);
      await waitForJob(job, clampNum(args.wait_seconds ?? DEFAULT_WAIT_S, 0, 55));
      return jobReport(job);
    },
  },
  {
    name: 'imageplayground_generate_batch',
    description: `Queue several prompts at once (up to ${MAX_BATCH}); they run one after another. Each image is saved to the output folder. Returns whatever finished within the wait time plus a job_id; keep calling imageplayground_job_status until status is "done".`,
    inputSchema: {
      type: 'object',
      properties: {
        prompts: {
          type: 'array', minItems: 1, maxItems: MAX_BATCH, description: 'List of images to make.',
          items: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'What to create.' },
              style: { type: 'string', description: STYLE_DESC },
              name: { type: 'string', description: 'Optional short name used in the file name.' },
            },
            required: ['prompt'], additionalProperties: false,
          },
        },
        wait_seconds: { type: 'number', description: `How long to wait before returning (0-55, default ${DEFAULT_WAIT_S}).` },
      },
      required: ['prompts'],
      additionalProperties: false,
    },
    handler: async (args) => {
      requireMac();
      const list = Array.isArray(args.prompts) ? args.prompts : [];
      if (!list.length) throw new Error('prompts must be a non-empty list.');
      if (list.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} prompts per batch.`);
      for (const p of list) if (!p || !String(p.prompt || '').trim()) throw new Error('Every item needs a prompt.');
      const job = createJob(list.map((p) => ({ prompt: withStyle(String(p.prompt), p.style), name: p.name || String(p.prompt) })));
      await waitForJob(job, clampNum(args.wait_seconds ?? DEFAULT_WAIT_S, 0, 55));
      return jobReport(job);
    },
  },
  {
    name: 'imageplayground_job_status',
    description: 'Wait for and report on a job started by imageplayground_generate or imageplayground_generate_batch. Returns previews of images that finished since the last report.',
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
      if (!job) throw new Error(`No job "${args.job_id}". Jobs are kept only while this server runs; use imageplayground_list_images for saved files.`);
      const before = job.items.filter(finished).length;
      const until = Date.now() + clampNum(args.wait_seconds ?? DEFAULT_WAIT_S, 0, 55) * 1000;
      while (job.status !== 'done' && job.status !== 'failed' && Date.now() < until) {
        if (job.items.filter(finished).length > before) break;
        await sleep(500);
      }
      return jobReport(job);
    },
  },
  {
    name: 'imageplayground_list_images',
    description: 'List images saved in the Image Playground output folder, newest first.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'How many to list (default 20, max 200).' } },
      additionalProperties: false,
    },
    handler: async (args) => {
      await fsp.mkdir(OUTPUT_DIR, { recursive: true });
      const names = (await fsp.readdir(OUTPUT_DIR)).filter((n) => /\.(png|jpe?g|heic|webp)$/i.test(n));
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
    name: 'imageplayground_get_image',
    description: 'Show a saved image from the output folder in the chat as a preview (JPEG, longest side up to max_px). The original file stays on disk at the returned path.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'File name from imageplayground_list_images.' },
        max_px: { type: 'number', description: `Longest side of the preview in pixels (128-2048, default ${PREVIEW_PX}).` },
      },
      required: ['filename'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const file = path.resolve(OUTPUT_DIR, path.basename(String(args.filename)));
      if (!fs.existsSync(file)) throw new Error(`No file named "${path.basename(String(args.filename))}" in ${OUTPUT_DIR}.`);
      const b64 = await makePreview(file, clampNum(args.max_px ?? PREVIEW_PX, 128, 2048));
      const content = [{ type: 'text', text: `File: ${file}` }];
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
          instructions: 'Generates images with Apple Image Playground on this Mac via a Shortcuts shortcut. Call imageplayground_status first; it returns setup steps if the shortcut is missing.',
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
log(`ready; shortcut "${SHORTCUT}"; saving to ${OUTPUT_DIR}`);
