// 설치된 Claude Agent SDK 가 지원하는 모델 목록을 받아 온다.
// 메시지를 보내지 않고 세션만 잠깐 열었다 닫으므로 API 비용이 들지 않는다.
import os from 'node:os';
import { query } from '@anthropic-ai/claude-agent-sdk';

let cache = null; // 서버가 켜져 있는 동안에는 SDK 버전이 바뀌지 않으므로 한 번만 받는다
let pending = null;

async function load(apiKey) {
  const abort = new AbortController();
  // 아무 메시지도 내보내지 않는 입력. 세션이 열린 채로 기다리게 한다
  const idle = (async function* () {
    await new Promise((resolve) => abort.signal.addEventListener('abort', resolve));
  })();
  const q = query({
    prompt: idle,
    options: {
      cwd: os.tmpdir(),
      abortController: abort,
      settingSources: [],
      env: { ...process.env, ANTHROPIC_API_KEY: apiKey },
      stderr: () => {},
    },
  });
  // 결과 스트림을 읽어 줘야 세션이 시작된다. 중단하면 오류로 끝나는데 무시한다
  (async () => {
    try {
      for await (const _ of q) void _;
    } catch {
      /* 중단됨 */
    }
  })();
  try {
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 20000).unref());
    return await Promise.race([q.supportedModels(), timeout]);
  } finally {
    abort.abort();
  }
}

// 키가 없거나 받아 오지 못하면 빈 목록
export async function supportedModels(apiKey) {
  if (cache) return cache;
  if (!apiKey) return [];
  pending ??= load(apiKey)
    .then((models) => (Array.isArray(models) && models.length ? (cache = models) : []))
    .catch(() => [])
    .finally(() => (pending = null));
  return pending;
}
