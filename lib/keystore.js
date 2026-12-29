// API 키 보관소. 키는 브라우저가 아니라 이 컴퓨터의 .env 파일에만 둔다.
//  - 위치: 앱 폴더의 .env (ENV_FILE 환경변수로 바꿀 수 있음, 테스트용)
//  - 형식: ANTHROPIC_API_KEY=sk-ant-...
//  - 권한: 0600 (파일 소유자만 읽고 쓸 수 있음). .gitignore 로 git 에서 제외된다.
import fs from 'node:fs';

const VAR = 'ANTHROPIC_API_KEY';
const KEY_PATTERN = /^[A-Za-z0-9_-]{20,400}$/;
const LINE = new RegExp(`^\\s*(?:export\\s+)?${VAR}\\s*=`);

export class KeyStore {
  constructor(file) {
    this.file = file;
  }

  static valid(key) {
    return typeof key === 'string' && KEY_PATTERN.test(key);
  }

  #lines() {
    try {
      return fs.readFileSync(this.file, 'utf8').split('\n');
    } catch {
      return [];
    }
  }

  // 매번 파일에서 읽는다. 사용자가 .env 를 직접 고쳐도 바로 반영된다
  get() {
    const line = this.#lines().find((l) => LINE.test(l));
    if (!line) return '';
    const value = line
      .slice(line.indexOf('=') + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
    return KeyStore.valid(value) ? value : '';
  }

  // 다른 줄은 그대로 두고 ANTHROPIC_API_KEY 줄만 바꾼다 (key 가 비면 그 줄을 지운다)
  #write(key) {
    const rest = this.#lines().filter((l) => !LINE.test(l));
    while (rest.length && rest[rest.length - 1].trim() === '') rest.pop();
    if (key) rest.push(`${VAR}=${key}`);
    if (!rest.length) return fs.rmSync(this.file, { force: true });
    fs.writeFileSync(this.file, `${rest.join('\n')}\n`, { mode: 0o600 });
    fs.chmodSync(this.file, 0o600); // 이미 있던 파일에는 mode 옵션이 적용되지 않으므로 다시 지정
  }

  set(key) {
    if (!KeyStore.valid(key)) throw Object.assign(new Error('API 키 형식이 올바르지 않습니다'), { code: 'badKeyFormat' });
    this.#write(key);
  }

  clear() {
    this.#write('');
  }

  /** 화면에 보여 줄 정보. 키 자체는 절대 내보내지 않는다 */
  info() {
    const key = this.get();
    return { saved: !!key, hint: key ? key.slice(-4) : '', file: this.file };
  }
}
