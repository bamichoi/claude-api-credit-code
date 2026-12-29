// claude-api-credit-code 로컬 웹 서버
// - 정적 UI 제공, 프로젝트/세션/파일 REST API, 에이전트·터미널용 WebSocket
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Store } from './lib/store.js';
import { AgentSession } from './lib/agent-session.js';
import { supportedModels } from './lib/models.js';
import { KeyStore } from './lib/keystore.js';
import { pickLang, tr } from './lib/messages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3939);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const store = new Store(DATA_DIR);
const keyStore = new KeyStore(process.env.ENV_FILE || path.join(__dirname, '.env')); // API 키는 브라우저가 아니라 .env 파일에만 둔다

// 코드가 붙은 오류(lib 에서 던진 것)는 화면 언어로 바꿔서 보낸다
const errText = (lang, e) => (e?.code && tr(lang, e.code) !== e.code ? tr(lang, e.code) : e.message);

const liveAgents = new Map(); // 세션 ID -> 지금 열려 있는 AgentSession

const app = express();
app.use(express.json({ limit: '5mb' }));

// 로컬 전용 서버: 다른 출처(웹사이트)에서의 요청을 막는다
function originAllowed(origin) {
  if (!origin) return true; // curl 등 브라우저가 아닌 클라이언트
  try {
    const u = new URL(origin);
    return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && Number(u.port || 80) === PORT;
  } catch {
    return false;
  }
}
app.use('/api', (req, res, next) => {
  req.lang = pickLang(req.headers['x-lang']); // 화면에서 고른 언어
  if (!originAllowed(req.headers.origin)) return res.status(403).json({ error: tr(req.lang, 'badOrigin') });
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// ---------------- 설정 ----------------
app.get('/api/config', (req, res) => {
  res.json({
    home: os.homedir(),
    defaultCwd: process.env.DEFAULT_CWD || process.cwd(),
  });
});

// 모델 목록. 코드에 적어 두지 않고 설치된 SDK 에게 물어본다 (저장된 API 키가 없으면 빈 목록)
app.get('/api/models', async (req, res) => res.json(await supportedModels(keyStore.get())));

// 이 컴퓨터의 기본 인증(Claude Code 로그인 등)이 누구 계정인지. 화면의 계정 표시에 쓴다
app.get('/api/account', (req, res) => {
  res.json({ key: keyStore.info() });
});

// ---------------- SDK 버전 확인 / 업데이트 ----------------
// 모델 목록은 설치된 Claude Agent SDK 가 알려 주므로, SDK 가 낡으면 새 모델이 보이지 않는다
const SDK_PKG = '@anthropic-ai/claude-agent-sdk';
const RESTART_CODE = 75; // start.js 가 이 코드로 끝난 서버를 다시 띄운다
const sdkInstalled = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'node_modules', SDK_PKG, 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
};
const SDK_LOADED = sdkInstalled(); // 이 서버가 시작할 때 읽어 들인 버전
let sdkLatest = { version: null, at: 0 };
let sdkUpdating = false;

// npm 에 올라온 최신 버전. 10분에 한 번만 물어본다. 인터넷이 안 되면 null
async function fetchSdkLatest() {
  if (Date.now() - sdkLatest.at < 10 * 60 * 1000) return sdkLatest.version;
  let version = null;
  try {
    const r = await fetch(`https://registry.npmjs.org/${SDK_PKG}/latest`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) version = String((await r.json()).version || '') || null;
  } catch {
    /* 확인하지 못하면 업데이트 버튼을 보여 주지 않는다 */
  }
  sdkLatest = { version, at: Date.now() };
  return version;
}

// a 가 b 보다 새 버전이면 true (1.2.3 형식)
function newerVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

app.get('/api/sdk', async (req, res) => {
  const latest = await fetchSdkLatest();
  res.json({
    current: SDK_LOADED,
    latest,
    updateAvailable: !!(latest && SDK_LOADED && newerVersion(latest, SDK_LOADED)),
    restartPending: sdkInstalled() !== SDK_LOADED, // 업데이트는 됐는데 서버가 아직 예전 버전으로 돌고 있다
  });
});

app.post('/api/sdk/update', (req, res) => {
  if (sdkUpdating) return res.status(409).json({ error: tr(req.lang, 'sdkUpdateBusy') });
  sdkUpdating = true;
  let out = '';
  let done = false;
  const finish = (code, msg) => {
    if (done) return;
    done = true;
    sdkUpdating = false;
    const installed = sdkInstalled();
    if (code !== 0 || !installed || installed === SDK_LOADED) {
      const detail = msg || out.trim().split('\n').slice(-3).join(' ') || `npm exit ${code}`;
      return res.status(500).json({ error: tr(req.lang, 'sdkUpdateFailed', { msg: detail }) });
    }
    // npm start(start.js)로 띄운 서버만 스스로 다시 시작할 수 있다
    const restart = process.env.CREDIT_CODE_SUPERVISED === '1';
    res.json({ version: installed, restart });
    if (restart) setTimeout(() => shutdown(RESTART_CODE), 300);
  };
  // package.json 에 "latest" 로 적혀 있으므로 npm update 가 그 시점의 최신 버전을 받는다
  const child = spawn('npm', ['update', SDK_PKG], { cwd: __dirname, env: process.env });
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('error', (e) => finish(1, e.message));
  child.on('close', (code) => finish(code));
});

// ---------------- API 키 (.env 파일에 저장, 키 자체는 다시 내보내지 않는다) ----------------
app.post('/api/auth/key', (req, res) => {
  try {
    keyStore.set(String(req.body?.key || '').trim());
    res.json(keyStore.info());
  } catch (e) {
    res.status(400).json({ error: errText(req.lang, e) });
  }
});

app.delete('/api/auth/key', (req, res) => {
  keyStore.clear();
  res.json(keyStore.info());
});

// ---------------- 프로젝트 ----------------
app.get('/api/projects', (req, res) => res.json(store.listProjects()));

app.post('/api/projects', (req, res) => {
  const p = path.resolve(String(req.body?.path || ''));
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) return res.status(400).json({ error: tr(req.lang, 'noSuchFolder') });
  res.json(store.touchProject(p));
});

app.delete('/api/projects', (req, res) => res.json(store.removeProject(String(req.query.path || ''))));

// 폴더 선택기용 디렉터리 탐색
app.get('/api/browse', (req, res) => {
  const p = path.resolve(String(req.query.path || os.homedir()));
  try {
    const dirs = fs
      .readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (req.query.hidden === '1' || !d.name.startsWith('.')))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
    res.json({ path: p, parent: path.dirname(p) !== p ? path.dirname(p) : null, dirs });
  } catch (e) {
    res.status(400).json({ error: tr(req.lang, 'cantOpenFolder', { msg: e.message }) });
  }
});

// ---------------- 세션 ----------------
app.get('/api/sessions', (req, res) => res.json(store.listSessions(req.query.cwd ? String(req.query.cwd) : undefined)));

app.get('/api/sessions/:id', (req, res) => {
  const s = store.getSession(req.params.id);
  if (!s) return res.status(404).json({ error: tr(req.lang, 'sessionNotFound') });
  res.json(s);
});

app.patch('/api/sessions/:id', (req, res) => {
  const s = store.getSession(req.params.id);
  if (!s) return res.status(404).json({ error: tr(req.lang, 'sessionNotFound') });
  if (typeof req.body?.title === 'string') {
    s.title = req.body.title.slice(0, 100);
    // 이 세션이 지금 열려 있으면 메모리의 레코드도 같이 바꾼다 (안 그러면 다음 저장 때 옛 제목으로 되돌아간다)
    const live = liveAgents.get(s.id);
    if (live) live.record.title = s.title;
  }
  store.saveSession(s);
  res.json({ ok: true });
});

app.delete('/api/sessions/:id', (req, res) => {
  store.deleteSession(req.params.id);
  res.json({ ok: true });
});

// ---------------- 파일 (프로젝트 폴더 안으로 제한) ----------------
function resolveInside(cwd, rel) {
  const root = path.resolve(String(cwd || ''));
  const full = path.resolve(root, String(rel || '.'));
  if (full !== root && !full.startsWith(root + path.sep)) throw Object.assign(new Error('프로젝트 폴더 밖의 경로입니다'), { code: 'outsideProject' });
  return full;
}

app.get('/api/files', (req, res) => {
  try {
    const full = resolveInside(req.query.cwd, req.query.path);
    const entries = fs
      .readdirSync(full, { withFileTypes: true })
      .filter((d) => !['.git', 'node_modules', '.DS_Store'].includes(d.name))
      .map((d) => ({ name: d.name, dir: d.isDirectory() }))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    res.json(entries);
  } catch (e) {
    res.status(400).json({ error: errText(req.lang, e) });
  }
});

app.get('/api/file', (req, res) => {
  try {
    const full = resolveInside(req.query.cwd, req.query.path);
    const st = fs.statSync(full);
    if (st.size > 2 * 1024 * 1024) return res.status(413).json({ error: tr(req.lang, 'fileTooBig') });
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) return res.status(415).json({ error: tr(req.lang, 'binaryFile') });
    res.json({ content: buf.toString('utf8'), mtime: st.mtimeMs });
  } catch (e) {
    res.status(400).json({ error: errText(req.lang, e) });
  }
});

app.put('/api/file', (req, res) => {
  try {
    const full = resolveInside(req.body?.cwd, req.body?.path);
    if (typeof req.body?.content !== 'string') throw new Error(tr(req.lang, 'noContent'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, req.body.content);
    res.json({ ok: true, mtime: fs.statSync(full).mtimeMs });
  } catch (e) {
    res.status(400).json({ error: errText(req.lang, e) });
  }
});

// ---------------- WebSocket ----------------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  if (!originAllowed(req.headers.origin)) return ws.close(1008, 'origin');
  const lang = pickLang(new URL(req.url, 'http://localhost').searchParams.get('lang')); // 화면에서 고른 언어

  let agent = null;
  const terms = new Map(); // id -> child process

  const send = (obj) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  };

  const closeAgent = () => {
    if (agent && liveAgents.get(agent.record.id) === agent) liveAgents.delete(agent.record.id);
    agent?.close();
    agent = null;
  };

  ws.on('message', async (raw) => {
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return send({ type: 'error', message: tr(lang, 'badMessage') });
    }

    try {
      switch (m.type) {
        // 새 세션 시작 또는 저장된 세션 재개
        case 'open_session': {
          closeAgent();
          let record;
          if (m.sessionId) {
            record = store.getSession(m.sessionId);
            if (!record) throw new Error(tr(lang, 'sessionNotFound'));
            // 저장된 대화의 작업 폴더가 이름이 바뀌었거나 지워졌으면 SDK 가 알기 어려운 오류를 낸다
            if (!fs.existsSync(record.cwd)) throw new Error(`${tr(lang, 'projectMissing')}: ${record.cwd}`);
          } else {
            const cwd = path.resolve(String(m.cwd || process.cwd()));
            if (!fs.existsSync(cwd)) throw new Error(tr(lang, 'projectMissing'));
            record = store.newSession({ cwd, model: m.model || '', permissionMode: m.permissionMode || 'default' });
          }
          // 로그인 때 저장해 둔 API 키로만 대화한다. 키가 없으면 열지 않는다
          // (키 없이 열면 이 컴퓨터의 Claude Code 로그인으로 넘어가 구독 한도가 쓰인다)
          const apiKey = keyStore.get();
          if (!apiKey) throw new Error(tr(lang, 'keyRequired'));
          store.touchProject(record.cwd);
          agent = new AgentSession({ record, emit: send, persist: (r) => store.saveSession(r), apiKey, lang });
          liveAgents.set(record.id, agent);
          agent.start();
          send({ type: 'session_opened', session: record });
          break;
        }
        case 'user_message': {
          if (!agent) throw new Error(tr(lang, 'noOpenSession'));
          const text = String(m.text || '').trim();
          if (!text) return;
          agent.send(text);
          break;
        }
        case 'interrupt':
          await agent?.interrupt();
          break;
        case 'set_model':
          await agent?.setModel(String(m.model || ''));
          break;
        case 'set_permission_mode':
          await agent?.setPermissionMode(String(m.mode || 'default'));
          break;
        case 'permission_response':
          agent?.answerPermission(m.id, !!m.allow, !!m.always, m.message);
          break;

        // ----- 내장 터미널 -----
        case 'term_run': {
          const id = String(m.id);
          const cwd = path.resolve(String(m.cwd || agent?.record.cwd || process.cwd()));
          const shell = process.env.SHELL || '/bin/zsh';
          const child = spawn(shell, ['-lc', String(m.command || '')], { cwd, env: process.env });
          terms.set(id, child);
          child.stdout.on('data', (d) => send({ type: 'term_out', id, data: d.toString() }));
          child.stderr.on('data', (d) => send({ type: 'term_out', id, data: d.toString(), stderr: true }));
          child.on('error', (e) => send({ type: 'term_out', id, data: `${e.message}\n`, stderr: true }));
          child.on('close', (code, signal) => {
            terms.delete(id);
            send({ type: 'term_exit', id, code, signal });
          });
          break;
        }
        case 'term_kill':
          terms.get(String(m.id))?.kill('SIGTERM');
          break;

        default:
          send({ type: 'error', message: tr(lang, 'unknownRequest', { type: m.type }) });
      }
    } catch (e) {
      send({ type: 'error', message: errText(lang, e) });
    }
  });

  ws.on('close', () => {
    closeAgent();
    for (const c of terms.values()) c.kill('SIGTERM');
  });
});

server.listen(PORT, HOST, () => {
  console.log(`claude-api-credit-code: http://localhost:${PORT}`);
});

const shutdown = (code = 0) => {
  for (const c of wss.clients) c.terminate();
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 1500).unref();
};
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
