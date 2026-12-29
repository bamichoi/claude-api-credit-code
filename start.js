// npm start 가 실행하는 파일. 서버(server.js)를 띄우고,
// SDK 업데이트 뒤 서버가 재시작을 요청하면(종료 코드 75) 다시 띄운다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.js');
const RESTART_CODE = 75;
let child;

function run() {
  child = spawn(process.execPath, [SERVER], { stdio: 'inherit', env: { ...process.env, CREDIT_CODE_SUPERVISED: '1' } });
  child.on('exit', (code) => (code === RESTART_CODE ? run() : process.exit(code ?? 0)));
}

// Ctrl+C 는 터미널이 서버에도 직접 보낸다. 여기서는 서버가 정리하고 끝날 때까지 기다리기만 한다
process.on('SIGINT', () => {});
process.on('SIGTERM', () => child?.kill('SIGTERM'));
run();
