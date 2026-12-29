// Claude Agent SDK 의 query() 를 "스트리밍 입력 모드"로 유지하면서
// 한 세션 안에서 연속 대화, 권한 승인, 모델 변경, 중단을 처리한다.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { tr } from './messages.js';
import crypto from 'node:crypto';

// 사용자 메시지를 계속 밀어 넣을 수 있는 비동기 큐
class AsyncQueue {
  #items = [];
  #waiters = [];
  #closed = false;

  push(item) {
    if (this.#closed) return;
    const w = this.#waiters.shift();
    if (w) w({ value: item, done: false });
    else this.#items.push(item);
  }

  close() {
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.#items.length) return Promise.resolve({ value: this.#items.shift(), done: false });
        if (this.#closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

// 승인 없이 실행해도 되는 읽기 전용 도구
const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'WebSearch', 'WebFetch', 'NotebookRead', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);

export class AgentSession {
  /**
   * @param {object} opts
   * @param {object} opts.record  저장되는 세션 레코드 (Store.newSession 형식)
   * @param {(event: object) => void} opts.emit  클라이언트로 이벤트 전송
   * @param {(record: object) => void} opts.persist  레코드 저장
   */
  constructor({ record, emit, persist, apiKey = '', lang = 'ko' }) {
    this.lang = lang; // 화면에 보내는 문구의 언어
    this.apiKey = apiKey; // .env 파일에서 읽은 키. 세션 레코드에는 넣지 않는다
    this.record = record;
    this.emit = emit;
    this.persist = persist;
    this.input = new AsyncQueue();
    this.abort = new AbortController();
    this.pendingPermissions = new Map(); // id -> { resolve, input }
    this.alwaysAllow = new Set(); // 이 세션에서 "항상 허용"한 도구
    this.busy = false;
    this.closed = false;
    this.lastCumulativeCost = 0;
    this.currentText = '';
    this.q = null;
  }

  start() {
    const r = this.record;
    const options = {
      cwd: r.cwd,
      model: r.model || undefined,
      permissionMode: r.permissionMode || 'default',
      includePartialMessages: true,
      abortController: this.abort,
      // Claude Code 의 기본 시스템 프롬프트와 사용자/프로젝트 설정(CLAUDE.md 등)을 그대로 사용
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      // 저장된 API 키가 있으면 그 키를 쓰고, 없으면 현재 셸의 인증 정보
      // (ANTHROPIC_API_KEY 또는 Claude 로그인)를 그대로 물려준다
      env: { ...process.env, ...(this.apiKey ? { ANTHROPIC_API_KEY: this.apiKey } : {}) },
      canUseTool: (toolName, input, ctx) => this.#canUseTool(toolName, input, ctx),
      stderr: (data) => {
        if (process.env.DEBUG_AGENT) process.stderr.write(`[agent] ${data}`);
      },
    };
    if (r.sdkSessionId) {
      options.resume = r.sdkSessionId;
      // 재개된 세션의 total_cost_usd 는 이전 누적값부터 이어진다 (SDK 문서).
      // 이어지지 않고 0부터 시작하면 result 처리에서 cum < last 로 감지해 보정한다.
      this.lastCumulativeCost = r.totalCostUsd || 0;
    }

    this.q = query({ prompt: this.input, options });
    this.#loop().catch((err) => {
      if (this.closed) return;
      this.emit({ type: 'error', message: tr(this.lang, 'agentError', { msg: err?.message || err }) });
      this.busy = false;
      this.emit({ type: 'status', busy: false });
    });

    // 이 세션이 실제로 어떤 계정으로 인증됐는지 알림 (실패해도 무시)
    this.q.accountInfo?.().then(
      (account) => this.emit({ type: 'account', account }),
      () => {},
    );

    // 지원 모델 목록을 비동기로 받아 클라이언트에 알림 (실패해도 무시)
    this.q.supportedModels?.().then(
      (models) => this.emit({ type: 'models', models }),
      () => {},
    );
  }

  send(text) {
    if (this.closed) throw new Error(tr(this.lang, 'sessionClosed'));
    if (this.record.transcript.filter((t) => t.kind === 'user').length === 0) {
      this.record.title = text.replace(/\s+/g, ' ').trim().slice(0, 40) || '새 대화';
    }
    this.record.transcript.push({ kind: 'user', text, ts: Date.now() });
    this.persist(this.record);
    this.busy = true;
    this.emit({ type: 'status', busy: true });
    this.emit({ type: 'session_meta', title: this.record.title });
    this.input.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: this.record.sdkSessionId || '',
    });
  }

  async interrupt() {
    // 대기 중인 권한 요청은 모두 거부
    for (const [id, p] of this.pendingPermissions) {
      p.resolve({ behavior: 'deny', message: '사용자가 작업을 중단했습니다', interrupt: true });
      this.pendingPermissions.delete(id);
      this.emit({ type: 'permission_resolved', id, allow: false });
    }
    try {
      await this.q?.interrupt();
    } catch (e) {
      this.emit({ type: 'error', message: tr(this.lang, 'interruptFailed', { msg: e.message }) });
    }
  }

  async setModel(model) {
    this.record.model = model;
    this.persist(this.record);
    try {
      await this.q?.setModel(model || undefined);
      this.emit({ type: 'notice', message: tr(this.lang, 'modelChanged', { model: model || tr(this.lang, 'modelDefault') }) });
    } catch (e) {
      this.emit({ type: 'error', message: tr(this.lang, 'modelChangeFailed', { msg: e.message }) });
    }
  }

  async setPermissionMode(mode) {
    this.record.permissionMode = mode;
    this.persist(this.record);
    try {
      await this.q?.setPermissionMode(mode);
    } catch (e) {
      this.emit({ type: 'error', message: tr(this.lang, 'permChangeFailed', { msg: e.message }) });
    }
  }

  answerPermission(id, allow, always, message) {
    const p = this.pendingPermissions.get(id);
    if (!p) return;
    this.pendingPermissions.delete(id);
    if (allow) {
      if (always) this.alwaysAllow.add(p.toolName);
      p.resolve({ behavior: 'allow', updatedInput: p.input });
    } else {
      p.resolve({ behavior: 'deny', message: message || '사용자가 이 도구 사용을 거부했습니다.' });
    }
    this.record.transcript.push({ kind: 'permission', toolName: p.toolName, allow, ts: Date.now() });
    this.persist(this.record);
    this.emit({ type: 'permission_resolved', id, allow });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pendingPermissions.values()) p.resolve({ behavior: 'deny', message: '세션 종료' });
    this.pendingPermissions.clear();
    this.input.close();
    this.abort.abort();
  }

  // ---------------------------------------------------------------

  async #canUseTool(toolName, input, ctx) {
    if (READ_ONLY_TOOLS.has(toolName) || this.alwaysAllow.has(toolName)) {
      return { behavior: 'allow', updatedInput: input };
    }
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      this.pendingPermissions.set(id, { resolve, input, toolName });
      ctx?.signal?.addEventListener('abort', () => {
        if (this.pendingPermissions.delete(id)) {
          resolve({ behavior: 'deny', message: '요청이 취소되었습니다' });
          this.emit({ type: 'permission_resolved', id, allow: false });
        }
      });
      this.emit({ type: 'permission_request', id, toolName, input });
    });
  }

  async #loop() {
    for await (const msg of this.q) {
      if (this.closed) break;
      this.#handle(msg);
    }
  }

  #handle(msg) {
    const r = this.record;
    switch (msg.type) {
      case 'system': {
        if (msg.subtype === 'init') {
          const changed = r.sdkSessionId !== msg.session_id;
          r.sdkSessionId = msg.session_id;
          if (changed) this.persist(r);
          this.emit({
            type: 'init',
            sdkSessionId: msg.session_id,
            model: msg.model,
            cwd: msg.cwd,
            tools: msg.tools,
            permissionMode: msg.permissionMode,
          });
        }
        break;
      }

      case 'stream_event': {
        const ev = msg.event;
        if (msg.parent_tool_use_id) break; // 하위 에이전트 스트림은 생략
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'text') {
          this.emit({ type: 'text_block_start' });
        } else if (ev.type === 'content_block_delta') {
          if (ev.delta.type === 'text_delta') {
            this.emit({ type: 'delta', text: ev.delta.text });
          } else if (ev.delta.type === 'thinking_delta') {
            this.emit({ type: 'thinking_delta', text: ev.delta.thinking });
          }
        } else if (ev.type === 'message_start') {
          this.emit({ type: 'message_start' });
        }
        break;
      }

      case 'assistant': {
        const blocks = msg.message?.content || [];
        for (const b of blocks) {
          if (b.type === 'text' && b.text) {
            r.transcript.push({ kind: 'assistant', text: b.text, sub: !!msg.parent_tool_use_id, ts: Date.now() });
            if (!msg.parent_tool_use_id) this.emit({ type: 'assistant_text', text: b.text });
          } else if (b.type === 'tool_use') {
            const item = { kind: 'tool_use', id: b.id, name: b.name, input: b.input, sub: !!msg.parent_tool_use_id, ts: Date.now() };
            r.transcript.push(item);
            this.emit({ type: 'tool_use', ...item });
          }
        }
        this.persist(r);
        break;
      }

      case 'user': {
        const content = msg.message?.content;
        if (!Array.isArray(content)) break;
        for (const b of content) {
          if (b.type !== 'tool_result') continue;
          let text = '';
          if (typeof b.content === 'string') text = b.content;
          else if (Array.isArray(b.content)) text = b.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
          if (text.length > 20000) text = `${text.slice(0, 20000)}\n${tr(this.lang, 'truncated', { n: text.length - 20000 })}`;
          const item = { kind: 'tool_result', toolUseId: b.tool_use_id, text, isError: !!b.is_error, ts: Date.now() };
          r.transcript.push(item);
          this.emit({ type: 'tool_result', ...item });
        }
        this.persist(r);
        break;
      }

      case 'result': {
        // total_cost_usd 는 누적값(running total)이므로 직전 값과의 차이만 더한다.
        // 값이 줄었다면(/clear 또는 누적값 없이 재개) 새로 시작된 것으로 본다.
        const cum = Number(msg.total_cost_usd || 0);
        const turnCost = cum >= this.lastCumulativeCost ? cum - this.lastCumulativeCost : cum;
        this.lastCumulativeCost = cum;
        r.totalCostUsd = (r.totalCostUsd || 0) + turnCost;
        const u = msg.usage || {};
        for (const k of Object.keys(r.usage)) r.usage[k] += Number(u[k] || 0);
        const item = {
          kind: 'result',
          subtype: msg.subtype,
          isError: !!msg.is_error,
          turnCostUsd: turnCost,
          totalCostUsd: r.totalCostUsd,
          durationMs: msg.duration_ms,
          numTurns: msg.num_turns,
          usage: u,
          errorText: msg.subtype !== 'success' ? (msg.errors || []).join('\n') || msg.subtype : undefined,
          ts: Date.now(),
        };
        r.transcript.push(item);
        this.persist(r);
        this.busy = false;
        this.emit({ type: 'result', ...item, sessionUsage: r.usage });
        this.emit({ type: 'status', busy: false });
        break;
      }

      default:
        break;
    }
  }
}
