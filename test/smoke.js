// 실행 테스트: 서버를 띄우고 REST + WebSocket 으로 실제 에이전트 대화를 검증한다.
// (실제 API 를 호출하므로 소량의 비용이 발생합니다. 저렴한 Haiku 모델 사용)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = process.env.TEST_MODEL || 'claude-haiku-5-5';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-app-test-'));
const project = path.join(work, 'project');
const dataDir = path.join(work, 'data');
fs.mkdirSync(project);

let failed = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✅' : '❌'} ${msg}`);
  if (!cond) failed++;
};

// 앱은 API 키로만 대화하므로, 테스트용 .env 에 환경변수의 키를 넣어 둔다
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY 환경변수가 필요합니다 (이 테스트는 실제 API 를 호출합니다)');
  process.exit(1);
}
fs.writeFileSync(path.join(work, '.env'), `ANTHROPIC_API_KEY=${process.env.ANTHROPIC_API_KEY}\n`, { mode: 0o600 });

const server = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ENV_FILE: path.join(work, '.env') }, // 테스트는 실제 .env 를 건드리지 않는다
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((res, rej) => {
  server.stdout.on('data', (d) => d.toString().includes('웹 UI') && res());
  server.on('exit', (c) => rej(new Error(`서버 종료: ${c}`)));
  setTimeout(() => rej(new Error('서버 시작 시간 초과')), 10000);
});

const json = async (url, opts) => (await fetch(BASE + url, opts)).json();

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const events = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const ev = JSON.parse(raw.toString());
    events.push(ev);
    if (ev.type === 'permission_request') {
      console.log(`   ↳ 권한 요청: ${ev.toolName} → 허용`);
      ws.send(JSON.stringify({ type: 'permission_response', id: ev.id, allow: true }));
    }
    if (ev.type === 'error') console.log(`   ↳ 오류 이벤트: ${ev.message}`);
    for (const w of [...waiters]) if (w.pred(ev)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(ev); }
  });
  const waitFor = (pred, ms = 180000) =>
    new Promise((resolve, reject) => {
      waiters.push({ pred, resolve });
      setTimeout(() => reject(new Error('이벤트 대기 시간 초과')), ms);
    });
  return { ws, events, waitFor, send: (o) => ws.send(JSON.stringify(o)), open: () => new Promise((r) => ws.on('open', r)) };
}

try {
  // ---- REST ----
  const cfg = await json('/api/config');
  ok(Array.isArray(cfg.models) && cfg.models.length > 1, `설정 API (인증: ${cfg.auth})`);
  const html = await (await fetch(BASE + '/')).text();
  ok(html.includes('lang="ko"') && html.includes('data-theme="dark"'), '한국어 UI + 다크모드 페이지 제공');
  const br = await json(`/api/browse?path=${encodeURIComponent(work)}`);
  ok(br.dirs.includes('project'), '폴더 탐색 API');
  const bad = await fetch(BASE + '/api/config', { headers: { Origin: 'https://evil.example' } });
  ok(bad.status === 403, '외부 출처 요청 차단');
  const escape = await fetch(`${BASE}/api/file?cwd=${encodeURIComponent(project)}&path=../../etc/passwd`);
  ok(escape.status === 400, '프로젝트 밖 파일 접근 차단');
  await fetch(BASE + '/api/file', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd: project, path: 'note.md', content: '# 메모' }) });
  ok(fs.readFileSync(path.join(project, 'note.md'), 'utf8') === '# 메모', '파일 편집기 저장 API');

  // ---- 에이전트: 새 세션 + 파일 수정 + 권한 승인 + 스트리밍 + 비용 ----
  const c = client();
  await c.open();
  c.send({ type: 'open_session', cwd: project, model: MODEL, permissionMode: 'default' });
  const opened = await c.waitFor((e) => e.type === 'session_opened');
  const sid = opened.session.id;
  ok(!!sid, '세션 생성');

  c.send({ type: 'user_message', text: 'Write 도구로 hello.txt 파일을 만들고 내용은 정확히 "안녕하세요" 한 줄만 넣어줘. 그 다음 Bash 로 `cat hello.txt` 를 실행해. 설명은 짧게.' });
  const r1 = await c.waitFor((e) => e.type === 'result');
  ok(c.events.some((e) => e.type === 'init'), 'SDK 초기화(init) 수신');
  ok(c.events.some((e) => e.type === 'delta'), `실시간 스트리밍 델타 수신 (${c.events.filter((e) => e.type === 'delta').length}개)`);
  ok(c.events.some((e) => e.type === 'permission_request' && e.toolName === 'Write'), '파일 쓰기 권한 요청 발생');
  ok(c.events.some((e) => e.type === 'tool_use' && e.name === 'Bash'), '터미널(Bash) 도구 실행');
  const hello = path.join(project, 'hello.txt');
  ok(fs.existsSync(hello) && fs.readFileSync(hello, 'utf8').includes('안녕하세요'), '에이전트가 파일 생성');
  ok(r1.subtype === 'success', `1차 응답 성공 (${r1.subtype})`);
  ok(r1.turnCostUsd > 0, `비용 표시: 이번 응답 $${r1.turnCostUsd.toFixed(4)}, 누적 $${r1.totalCostUsd.toFixed(4)}`);

  // ---- 연속 대화 ----
  const before = c.events.length;
  c.send({ type: 'user_message', text: '방금 만든 파일 이름이 뭐였지? 파일 이름만 답해.' });
  const r2 = await c.waitFor((e) => e.type === 'result');
  const answer2 = c.events.slice(before).filter((e) => e.type === 'assistant_text').map((e) => e.text).join('');
  ok(answer2.includes('hello.txt'), `연속 대화 문맥 유지 (답: ${answer2.trim().slice(0, 40)})`);
  ok(r2.totalCostUsd > r1.totalCostUsd, `누적 비용 증가: $${r2.totalCostUsd.toFixed(4)} (이번 $${r2.turnCostUsd.toFixed(4)})`);
  c.ws.close();
  await new Promise((r) => setTimeout(r, 800));

  // ---- 세션 저장 확인 ----
  const list = await json(`/api/sessions?cwd=${encodeURIComponent(project)}`);
  ok(list.length === 1 && list[0].messageCount === 2, `세션 저장 (제목: ${list[0]?.title})`);
  const saved = await json(`/api/sessions/${sid}`);
  ok(!!saved.sdkSessionId && saved.transcript.length > 4, 'SDK 세션 ID 및 대화 기록 저장');

  // ---- 새 연결에서 세션 재개 ----
  const c2 = client();
  await c2.open();
  c2.send({ type: 'open_session', sessionId: sid });
  await c2.waitFor((e) => e.type === 'session_opened');
  c2.send({ type: 'user_message', text: '이 대화에서 내가 처음에 만들라고 한 파일에 넣은 내용이 뭐였어? 내용만 답해.' });
  const r3 = await c2.waitFor((e) => e.type === 'result');
  const answer3 = c2.events.filter((e) => e.type === 'assistant_text').map((e) => e.text).join('');
  ok(answer3.includes('안녕하세요'), `세션 재개 후 문맥 유지 (답: ${answer3.trim().slice(0, 40)})`);
  ok(r3.totalCostUsd > r2.totalCostUsd, `재개 후 누적 비용: $${r3.totalCostUsd.toFixed(4)}`);

  // ---- 모델 변경 / 터미널 ----
  c2.send({ type: 'set_model', model: MODEL });
  const n = await c2.waitFor((e) => e.type === 'notice' || e.type === 'error');
  ok(n.type === 'notice', '대화 중 모델 변경');
  c2.send({ type: 'term_run', id: 't1', command: 'echo 터미널-OK && pwd', cwd: project });
  const exit = await c2.waitFor((e) => e.type === 'term_exit' && e.id === 't1', 10000);
  const out = c2.events.filter((e) => e.type === 'term_out').map((e) => e.data).join('');
  ok(exit.code === 0 && out.includes('터미널-OK') && out.includes('project'), '내장 터미널 실행');
  const models = c2.events.find((e) => e.type === 'models');
  if (models) console.log(`   ↳ SDK 지원 모델: ${models.models.map((m) => m.value).join(', ')}`);
  c2.ws.close();
} catch (e) {
  failed++;
  console.error('❌ 테스트 중단:', e);
} finally {
  server.kill('SIGTERM');
  fs.rmSync(work, { recursive: true, force: true });
  console.log(failed ? `\n실패 ${failed}건` : '\n모든 테스트 통과');
  process.exit(failed ? 1 : 0);
}
