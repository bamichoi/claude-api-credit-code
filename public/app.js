// Claude 에이전트 웹 UI 클라이언트
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = window.escapeHtml;
  const md = window.renderMarkdown;
  const i18n = window.i18n; // 화면 문구 (i18n.js)
  const LANG = i18n.lang;
  i18n.applyStatic();
  // 제목을 붙이기 전의 대화는 서버에 '새 대화'로 저장되어 있다. 화면에는 현재 언어로 보여 준다
  const showTitle = (title) => (title === '새 대화' ? i18n.t('newChat') : title);

  const state = {
    config: null,
    cwd: localStorage.getItem('cwd') || '',
    model: localStorage.getItem('model') ?? '',
    permissionMode: localStorage.getItem('permissionMode') || 'default',
    key: { saved: false, hint: '', file: '' }, // .env 파일에 저장된 API 키의 상태. 키 자체는 브라우저에 두지 않는다
    accountReady: Promise.resolve(), // 저장된 키 상태(/api/account)를 받아 올 때까지 기다리는 용도
    keyAccount: null, // API 키로 연 세션이 알려 준 계정 정보
    ws: null,
    wsReady: false,
    session: null, // 현재 세션 레코드 (서버에 열려 있으면 sessionOpen=true)
    sessionOpen: false,
    openWaiters: [],
    busy: false,
    streamQueue: [], // 아직 확정되지 않은 스트리밍 말풍선
    thinkingEl: null,
    toolCards: new Map(),
    toolInputs: new Map(),
    editor: { path: null, dirty: false },
    term: { id: null },
  };

  // ------------------------------------------------------------------
  // 공통
  // ------------------------------------------------------------------
  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: { 'Content-Type': 'application/json', 'X-Lang': LANG, ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || i18n.t('requestFailed', { status: res.status }));
    return data;
  }

  const fmtCost = (v) => `$${(Number(v) || 0).toFixed(4)}`;
  const folderName = (p) => String(p || '').split('/').filter(Boolean).pop() || p || '';
  const relPath = (p) => (state.cwd && p && p.startsWith(state.cwd + '/') ? p.slice(state.cwd.length + 1) : p);

  // ------------------------------------------------------------------
  // 테마
  // ------------------------------------------------------------------
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    $('#themeBtn').textContent = theme === 'dark' ? i18n.t('toLight') : i18n.t('toDark');
    localStorage.setItem('theme', theme);
  }
  applyTheme(localStorage.getItem('theme') || 'dark');
  $('#themeBtn').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

  // ------------------------------------------------------------------
  // SDK 업데이트 버튼 (새 버전이 있을 때만 사이드바 아래에 보인다)
  // ------------------------------------------------------------------
  let sdkInfo = null;
  // 다운로드 아이콘 (받침 위로 내려오는 화살표)
  const DOWNLOAD_ICON =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v8M4.5 6.5L8 10l3.5-3.5M2.5 13.5h11"/></svg>';
  async function checkSdk() {
    const btn = $('#updateBtn');
    try {
      sdkInfo = await api('/api/sdk');
    } catch {
      return;
    }
    btn.hidden = !sdkInfo.updateAvailable && !sdkInfo.restartPending;
    btn.disabled = !!sdkInfo.restartPending;
    if (sdkInfo.restartPending) btn.textContent = i18n.t('sdkRestartNeeded');
    else btn.innerHTML = `${DOWNLOAD_ICON}<span>${esc(i18n.t('sdkUpdateBtn', { version: sdkInfo.latest }))}</span>`;
    btn.title = sdkInfo.restartPending ? '' : i18n.t('sdkUpdateTitle', sdkInfo);
  }
  // 서버가 다시 뜰 때까지 기다렸다가 화면을 새로 고친다
  async function waitForServer() {
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await fetch('/api/config').then((r) => r.ok, () => false)) return location.reload();
    }
    location.reload();
  }
  $('#updateBtn').onclick = async () => {
    const btn = $('#updateBtn');
    if (!sdkInfo?.updateAvailable) return;
    if (!(await showConfirm(i18n.t('sdkUpdateConfirm', sdkInfo), { ok: i18n.t('sdkUpdateGo') }))) return;
    btn.disabled = true;
    btn.textContent = i18n.t('sdkUpdating');
    try {
      const r = await api('/api/sdk/update', { method: 'POST' });
      if (r.restart) {
        btn.textContent = i18n.t('sdkRestarting');
        return waitForServer();
      }
      await showAlert(i18n.t('sdkUpdatedManual', r));
    } catch (e) {
      await showAlert(e.message);
    }
    checkSdk();
  };

  // ------------------------------------------------------------------
  // 왼쪽 사이드바 접기 / 펴기
  // ------------------------------------------------------------------
  function setSidebar(collapsed) {
    $('#app').classList.toggle('side-collapsed', collapsed);
    localStorage.setItem('sidebar', collapsed ? '0' : '1');
  }
  setSidebar(localStorage.getItem('sidebar') === '0');
  $('#sidebarBtn').onclick = () => setSidebar(!$('#app').classList.contains('side-collapsed'));

  // ------------------------------------------------------------------
  // WebSocket
  // ------------------------------------------------------------------
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?lang=${LANG}`);
    state.ws = ws;
    ws.onopen = () => {
      state.wsReady = true;
      setDot();
    };
    ws.onclose = () => {
      state.wsReady = false;
      state.sessionOpen = false; // 서버 쪽 에이전트는 종료됨 → 다음 전송 때 재개
      setBusy(false);
      setDot();
      setTimeout(connect, state.wsRestart ? 0 : 2000); // 일부러 끊은 경우는 바로 다시 연결
      state.wsRestart = false;
    };
    ws.onmessage = (e) => handleEvent(JSON.parse(e.data));
  }

  function wsSend(obj) {
    if (!state.wsReady) throw new Error(i18n.t('notConnected'));
    state.ws.send(JSON.stringify(obj));
  }

  function setDot() {
    const d = $('#statusDot');
    d.className = 'dot ' + (!state.wsReady ? 'off' : state.busy ? 'busy' : 'on');
    d.title = !state.wsReady ? i18n.t('statusDisconnected') : state.busy ? i18n.t('statusBusy') : i18n.t('statusConnected');
  }

  function setBusy(b) {
    state.busy = b;
    $('#stopBtn').hidden = !b;
    $('#sendBtn').disabled = b;
    setDot();
  }

  // 세션이 서버에 열려 있도록 보장 (없으면 새로 만들거나 저장된 세션 재개)
  function ensureSession() {
    if (state.sessionOpen) return Promise.resolve();
    if (authMode() === 'none') return Promise.reject(new Error(i18n.t('loginRequired')));
    return new Promise((resolve, reject) => {
      state.openWaiters.push({ resolve, reject });
      if (state.openWaiters.length > 1) return;
      try {
        if (state.session?.id) wsSend({ type: 'open_session', sessionId: state.session.id });
        else wsSend({ type: 'open_session', cwd: state.cwd, model: state.model, permissionMode: state.permissionMode });
      } catch (e) {
        state.openWaiters.splice(0).forEach((w) => w.reject(e));
      }
    });
  }

  // ------------------------------------------------------------------
  // 서버 이벤트 처리
  // ------------------------------------------------------------------
  function handleEvent(ev) {
    switch (ev.type) {
      case 'session_opened': {
        const isNew = state.session?.id !== ev.session.id;
        state.session = ev.session;
        state.sessionOpen = true;
        if (isNew) renderTranscript(ev.session);
        updateCost(ev.session.totalCostUsd, ev.session.usage);
        $('#sessionTitle').textContent = showTitle(ev.session.title);
        localStorage.setItem('lastSession', ev.session.id);
        state.openWaiters.splice(0).forEach((w) => w.resolve());
        loadSessions();
        break;
      }
      case 'init':
        break;
      case 'account': // 이 세션이 실제로 인증된 계정 (API 키 로그인일 때 조직 이름 표시에 사용)
        if (state.key.saved) {
          state.keyAccount = ev.account;
          renderAccount();
        }
        break;
      case 'models':
        populateModels(ev.models);
        break;
      case 'session_meta':
        $('#sessionTitle').textContent = showTitle(ev.title);
        if (state.session) state.session.title = ev.title;
        loadSessions();
        break;
      case 'status':
        setBusy(ev.busy);
        if (!ev.busy) finishStreaming();
        break;
      case 'message_start':
        break;
      case 'text_block_start':
        newStreamBubble();
        break;
      case 'delta': {
        let b = state.streamQueue[state.streamQueue.length - 1];
        if (!b) b = newStreamBubble();
        b.text += ev.text;
        scheduleRender(b);
        break;
      }
      case 'thinking_delta': {
        if (!state.thinkingEl) {
          const wrap = addMsg('assistant', `<details open><summary class="muted small">${esc(i18n.t('thinking'))}</summary><div class="thinking"></div></details>`);
          state.thinkingEl = wrap.querySelector('.thinking');
        }
        state.thinkingEl.textContent += ev.text;
        state.thinkingEl.scrollTop = state.thinkingEl.scrollHeight;
        scrollDown();
        break;
      }
      case 'assistant_text': {
        state.thinkingEl = null;
        const b = state.streamQueue.shift();
        if (b) {
          b.text = ev.text;
          b.el.classList.remove('streaming');
          b.el.innerHTML = md(ev.text);
          b.done = true;
        } else {
          addAssistant(ev.text);
        }
        scrollDown();
        break;
      }
      case 'tool_use':
        state.thinkingEl = null;
        finishStreaming();
        addToolCard(ev);
        break;
      case 'tool_result':
        applyToolResult(ev);
        break;
      case 'permission_request':
        showPermission(ev);
        break;
      case 'permission_resolved':
        document.getElementById(`perm-${ev.id}`)?.remove();
        break;
      case 'result':
        finishStreaming();
        addResultLine(ev);
        updateCost(ev.totalCostUsd, ev.sessionUsage);
        loadSessions();
        break;
      case 'notice':
        addMsg('notice', esc(ev.message));
        break;
      case 'error':
        addMsg('error', esc(ev.message));
        state.openWaiters.splice(0).forEach((w) => w.reject(new Error(ev.message)));
        break;
      case 'term_out':
        termWrite(ev.data, ev.stderr ? 'err' : '');
        break;
      case 'term_exit':
        termWrite(`\n[${i18n.t('exitCode', { code: ev.code ?? ev.signal })}]\n`, 'exit');
        if (state.term.id === ev.id) {
          state.term.id = null;
          $('#termKill').hidden = true;
        }
        refreshTree();
        break;
    }
  }

  // ------------------------------------------------------------------
  // 메시지 렌더링
  // ------------------------------------------------------------------
  const messagesEl = $('#messages');

  function nearBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
  }
  function scrollDown(force) {
    if (force || nearBottom()) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function addMsg(kind, html) {
    $('#emptyState')?.remove();
    const wrap = document.createElement('div');
    wrap.className = `msg ${kind}`;
    wrap.innerHTML = `<div class="bubble">${html}</div>`;
    messagesEl.appendChild(wrap);
    scrollDown();
    return wrap;
  }

  function addUser(text) {
    const w = addMsg('user', '');
    w.querySelector('.bubble').textContent = text;
    scrollDown(true);
  }

  function addAssistant(text) {
    return addMsg('assistant', md(text));
  }

  function newStreamBubble() {
    const wrap = addMsg('assistant', '');
    const el = wrap.querySelector('.bubble');
    el.classList.add('streaming');
    const b = { el, text: '', pending: false };
    state.streamQueue.push(b);
    return b;
  }

  function scheduleRender(b) {
    if (b.pending) return;
    b.pending = true;
    requestAnimationFrame(() => {
      b.pending = false;
      if (b.done) return;
      const stick = nearBottom();
      b.el.innerHTML = md(b.text);
      if (stick) scrollDown(true);
    });
  }

  function finishStreaming() {
    for (const b of state.streamQueue.splice(0)) {
      b.el.classList.remove('streaming');
      b.done = true;
      if (!b.text.trim()) b.el.closest('.msg').remove();
      else b.el.innerHTML = md(b.text);
    }
  }

  // 도구 입력을 한 줄 요약
  function toolSummary(name, input = {}) {
    switch (name) {
      case 'Bash': return input.command;
      case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
        return relPath(input.file_path || input.notebook_path);
      case 'Glob': case 'Grep': return `${input.pattern}${input.path ? ` (${relPath(input.path)})` : ''}`;
      case 'WebFetch': return input.url;
      case 'WebSearch': return input.query;
      case 'Task': case 'Agent': return input.description;
      case 'TodoWrite': return i18n.t('todoCount', { n: input.todos?.length ?? 0 });
      default: return JSON.stringify(input).slice(0, 120);
    }
  }

  function diffHtml(oldStr = '', newStr = '') {
    const o = oldStr.split('\n').map((l) => `<span class="del">- ${esc(l)}</span>`).join('');
    const n = newStr.split('\n').map((l) => `<span class="add">+ ${esc(l)}</span>`).join('');
    return `<pre class="diff">${o}${n}</pre>`;
  }

  // 도구 입력의 상세 표시 (파일 수정은 diff 로)
  function toolDetail(name, input = {}) {
    if (name === 'Edit') return diffHtml(input.old_string, input.new_string);
    if (name === 'MultiEdit') return (input.edits || []).map((e) => diffHtml(e.old_string, e.new_string)).join('');
    if (name === 'Write') return `<pre class="diff">${String(input.content || '').split('\n').map((l) => `<span class="add">+ ${esc(l)}</span>`).join('')}</pre>`;
    if (name === 'Bash') return `<pre>$ ${esc(input.command || '')}</pre>${input.description ? `<div class="muted small">${esc(input.description)}</div>` : ''}`;
    if (name === 'TodoWrite') {
      const icon = { completed: '✅', in_progress: '⏳', pending: '⬜' };
      return `<pre>${(input.todos || []).map((t) => `${icon[t.status] || '•'} ${esc(t.content)}`).join('\n')}</pre>`;
    }
    return `<pre>${esc(JSON.stringify(input, null, 2))}</pre>`;
  }

  function addToolCard(t) {
    $('#emptyState')?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'msg';
    const isEdit = ['Edit', 'MultiEdit', 'Write'].includes(t.name);
    wrap.innerHTML = `<details class="tool${t.sub ? ' sub' : ''}"${isEdit ? ' open' : ''}>
      <summary><span class="t-name">${esc(t.name)}</span><span class="t-sum">${esc(toolSummary(t.name, t.input) || '')}</span><span class="t-state run">${esc(i18n.t('toolRunning'))}</span></summary>
      <div class="t-body">${toolDetail(t.name, t.input)}<div class="t-result"></div></div>
    </details>`;
    messagesEl.appendChild(wrap);
    state.toolCards.set(t.id, wrap.querySelector('.tool'));
    state.toolInputs.set(t.id, t);
    scrollDown();
  }

  function applyToolResult(r, live = true) {
    const card = state.toolCards.get(r.toolUseId);
    if (!card) return;
    const st = card.querySelector('.t-state');
    st.className = `t-state ${r.isError ? 'err' : 'ok'}`;
    st.textContent = r.isError ? i18n.t('toolFailed') : i18n.t('toolDone');
    if (r.text) card.querySelector('.t-result').innerHTML = `<div class="muted small">${esc(i18n.t('toolResult'))}</div><pre>${esc(r.text)}</pre>`;
    // 에이전트가 파일을 수정했으면 파일 패널 갱신
    const t = state.toolInputs.get(r.toolUseId);
    if (live && t && ['Edit', 'MultiEdit', 'Write', 'Bash', 'NotebookEdit'].includes(t.name)) {
      refreshTree();
      const p = t.input?.file_path;
      if (p && state.editor.path && relPath(p) === state.editor.path && !state.editor.dirty) openFile(state.editor.path);
    }
  }

  function addResultLine(r) {
    const el = document.createElement('div');
    el.className = 'msg';
    // 응답별 비용·토큰 수는 표시하지 않는다 (누적 비용은 상단에 표시)
    const parts = [];
    if (r.subtype && r.subtype !== 'success') parts.push(`⚠️ ${r.errorText || r.subtype}`);
    if (r.durationMs) parts.push(i18n.t('seconds', { n: (r.durationMs / 1000).toFixed(1) }));
    if (!parts.length) return;
    el.innerHTML = `<div class="result-line">${esc(parts.join('  ·  '))}</div>`;
    messagesEl.appendChild(el);
    scrollDown();
  }

  function updateCost(total) {
    $('#costTotal').textContent = fmtCost(total);
  }

  function renderTranscript(s) {
    messagesEl.innerHTML = '';
    state.streamQueue = [];
    state.toolCards.clear();
    state.toolInputs.clear();
    if (!s.transcript.length) {
      messagesEl.innerHTML = `<div class="empty" id="emptyState"><h2>${esc(i18n.t('emptyTitle'))}</h2><p class="muted">${esc(s.cwd)}</p></div>`;
    }
    for (const t of s.transcript) {
      if (t.kind === 'user') addUser(t.text);
      else if (t.kind === 'assistant' && !t.sub) addAssistant(t.text);
      else if (t.kind === 'tool_use') addToolCard(t);
      else if (t.kind === 'tool_result') applyToolResult(t, false);
      else if (t.kind === 'result') addResultLine(t);
      else if (t.kind === 'permission' && !t.allow) addMsg('notice', esc(i18n.t('toolDenied', { tool: t.toolName })));
    }
    // 재개된 세션에서 결과가 오지 않은 도구는 상태를 정리
    for (const c of state.toolCards.values()) {
      const st = c.querySelector('.t-state.run');
      if (st) { st.className = 't-state'; st.textContent = i18n.t('interrupted'); }
    }
    scrollDown(true);
  }

  // ------------------------------------------------------------------
  // 권한 승인
  // ------------------------------------------------------------------
  const TOOL_KO = { Bash: i18n.t('toolBash'), Edit: i18n.t('toolEdit'), MultiEdit: i18n.t('toolMultiEdit'), Write: i18n.t('toolWrite'), NotebookEdit: i18n.t('toolNotebookEdit'), WebFetch: i18n.t('toolWebFetch'), Task: i18n.t('toolAgent'), Agent: i18n.t('toolAgent') };

  function showPermission(p) {
    const el = document.createElement('div');
    el.className = 'perm';
    el.id = `perm-${p.id}`;
    el.innerHTML = `<h4>${esc(i18n.t('permRequest', { what: TOOL_KO[p.toolName] || p.toolName }))} <span class="muted small">(${esc(p.toolName)})</span></h4>
      <div class="muted small">${esc(toolSummary(p.toolName, p.input) || '')}</div>
      ${toolDetail(p.toolName, p.input)}
      <div class="actions">
        <button class="primary" data-act="allow">${esc(i18n.t('allow'))}</button>
        <button data-act="always">${esc(i18n.t('alwaysAllow', { tool: p.toolName }))}</button>
        <button class="danger" data-act="deny">${esc(i18n.t('deny'))}</button>
        <input placeholder="${esc(i18n.t('denyReason'))}" class="small" style="flex:1;min-width:160px" />
      </div>`;
    el.querySelector('.actions').onclick = (e) => {
      const act = e.target.dataset?.act;
      if (!act) return;
      wsSend({ type: 'permission_response', id: p.id, allow: act !== 'deny', always: act === 'always', message: el.querySelector('input').value || undefined });
      el.remove();
    };
    $('#permissionArea').appendChild(el);
    el.querySelector('button.primary').focus();
    scrollDown(true);
  }

  // ------------------------------------------------------------------
  // 입력창
  // ------------------------------------------------------------------
  const input = $('#input');
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 240) + 'px';
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });

  $('#composer').onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || state.busy) return;
    if (!state.cwd) return openProjectDialog();
    await state.accountReady;
    if (authMode() === 'none') return openLogin();
    try {
      setBusy(true);
      await ensureSession();
      input.value = '';
      input.style.height = 'auto';
      addUser(text);
      wsSend({ type: 'user_message', text });
    } catch (err) {
      setBusy(false);
      addMsg('error', esc(err.message));
    }
  };

  $('#stopBtn').onclick = () => {
    try { wsSend({ type: 'interrupt' }); } catch {}
    document.querySelectorAll('.perm').forEach((p) => p.remove());
  };

  // ------------------------------------------------------------------
  // 모델 / 권한 모드
  // ------------------------------------------------------------------
  // 대화를 열기 전에도 실제 모델 목록이 보이도록 서버(SDK)에서 받아 온다
  async function loadModels() {
    const models = await api('/api/models').catch(() => []);
    if (models.length) populateModels(models);
  }
  function populateModels(models) {
    const sel = $('#modelSelect');
    const opts = [{ value: '', displayName: i18n.t('modelDefault') }];
    for (const m of models) {
      if (m.value === '' || m.value === 'default' || opts.some((o) => o.value === m.value)) continue;
      opts.push(m);
    }
    if (state.model && !opts.some((o) => o.value === state.model)) opts.push({ value: state.model, displayName: state.model });
    sel.innerHTML = opts.map((m) => `<option value="${esc(m.value)}" title="${esc(m.description || '')}">${esc(m.displayName || m.value)}</option>`).join('');
    sel.value = state.model;
  }

  $('#modelSelect').onchange = (e) => {
    state.model = e.target.value;
    localStorage.setItem('model', state.model);
    if (state.sessionOpen) wsSend({ type: 'set_model', model: state.model });
  };

  $('#permSelect').onchange = (e) => {
    state.permissionMode = e.target.value;
    localStorage.setItem('permissionMode', state.permissionMode);
    if (state.sessionOpen) wsSend({ type: 'set_permission_mode', mode: state.permissionMode });
  };

  // ------------------------------------------------------------------
  // 알림·확인 모달 (브라우저의 alert / confirm 대신 쓴다)
  // ------------------------------------------------------------------
  const msgDlg = $('#messageDialog');
  function showMessage(text, { ok = i18n.t('ok'), cancel = null, danger = false } = {}) {
    return new Promise((resolve) => {
      $('#messageText').textContent = text;
      const okBtn = $('#messageOk');
      const cancelBtn = $('#messageCancel');
      okBtn.textContent = ok;
      okBtn.className = danger ? 'danger' : 'primary';
      cancelBtn.hidden = !cancel;
      cancelBtn.textContent = cancel || '';
      msgDlg.returnValue = '';
      okBtn.onclick = () => msgDlg.close('ok');
      cancelBtn.onclick = () => msgDlg.close('');
      msgDlg.onclose = () => resolve(msgDlg.returnValue === 'ok'); // Esc 는 취소로 처리된다
      if (msgDlg.open) msgDlg.close();
      msgDlg.showModal();
      okBtn.focus();
    });
  }
  const showAlert = (text) => showMessage(String(text));
  const showConfirm = (text, opts = {}) => showMessage(text, { cancel: i18n.t('cancel'), ...opts });

  // ------------------------------------------------------------------
  // 계정: 로그인 / 로그아웃
  //  - 'key'    이 컴퓨터의 .env 파일에 저장한 API 키로 대화
  //  - 'none'   로그아웃 상태 (메시지를 보내려 하면 로그인 창이 뜬다)
  // 이 컴퓨터의 Claude Code 로그인은 쓰지 않는다 (API 크레딧 대신 구독 한도가 쓰이므로)
  // ------------------------------------------------------------------
  const loginDlg = $('#loginDialog');

  function authMode() {
    return state.key.saved ? 'key' : 'none';
  }

  function renderAccount() {
    const mode = authMode();
    let name = i18n.t('notLoggedIn');
    let sub = '';
    if (mode === 'key') {
      name = i18n.t('apiKeyAccount', { hint: state.key.hint });
      sub = state.keyAccount?.organization || i18n.t('usingCredits');
    }
    $('#acctName').textContent = name;
    $('#acctName').title = name;
    $('#acctSub').textContent = sub;
    $('#authBtn').hidden = false;
    $('#authBtn').textContent = mode === 'none' ? i18n.t('login') : i18n.t('logout');
  }

  // 떠 있는 에이전트는 이전 인증으로 실행 중이므로 내리고, 다음 전송 때 새 인증으로 다시 연다
  function dropAgent() {
    state.sessionOpen = false;
    // 연결을 끊으면 서버가 그 연결의 에이전트를 내린다. 곧바로 새 연결을 맺는다
    state.wsRestart = true;
    try { state.ws?.close(); } catch {}
    if (!messagesEl.querySelector('.msg.user')) state.session = null; // 아직 저장된 적 없는 빈 세션
  }

  // 키는 서버가 .env 파일에 저장하거나 지운다. 실패하면 오류를 던지고 상태는 바꾸지 않는다
  async function setAuth(mode, key = '') {
    state.key = mode === 'key'
      ? await api('/api/auth/key', { method: 'POST', body: { key } })
      : await api('/api/auth/key', { method: 'DELETE' });
    state.keyAccount = null;
    dropAgent();
    renderAccount();
    if (mode === 'key') loadModels(); // 로그인하면 모델 목록을 받아 온다
  }

  function openLogin() {
    $('#apiKeyInput').value = '';
    $('#apiKeyInput').type = 'password';
    $('#apiKeyShow').textContent = i18n.t('show');
    $('#keyStorageNote').textContent = i18n.t('keyStorageNote', { file: state.key.file || i18n.t('envFile') });
    loginDlg.showModal();
    $('#apiKeyInput').focus();
  }

  $('#authBtn').onclick = async () => {
    if (authMode() === 'none') return openLogin();
    if (state.busy) return showAlert(i18n.t('cantLogoutBusy'));
    if (!(await showConfirm(i18n.t('confirmLogout'), { ok: i18n.t('logout') }))) return;
    try {
      await setAuth('none');
      addMsg('notice', esc(i18n.t('loggedOut')));
    } catch (e) {
      showAlert(i18n.t('logoutFailed', { msg: e.message }));
    }
  };
  $('#apiKeyShow').onclick = () => {
    const el = $('#apiKeyInput');
    el.type = el.type === 'password' ? 'text' : 'password';
    $('#apiKeyShow').textContent = el.type === 'password' ? i18n.t('show') : i18n.t('hide');
  };
  $('#loginCancel').onclick = () => loginDlg.close();
  $('#apiKeySave').onclick = async () => {
    const key = $('#apiKeyInput').value.trim();
    if (!key) return $('#apiKeyInput').focus();
    try {
      await setAuth('key', key);
      $('#apiKeyInput').value = '';
      loginDlg.close();
      addMsg('notice', esc(i18n.t('loggedIn')));
    } catch (e) {
      showAlert(i18n.t('loginFailed', { msg: e.message }));
    }
  };
  // 주의: onkeydown 핸들러가 false 를 돌려주면 그 키 입력이 취소된다. 그래서 값을 돌려주지 않는 형태로 쓴다
  $('#apiKeyInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('#apiKeySave').click();
    }
  });

  // ------------------------------------------------------------------
  // 작은 팝업 메뉴 (대화 목록의 ⋯ 버튼)
  // ------------------------------------------------------------------
  let menuEl = null;
  function closeMenu() {
    menuEl?.remove();
    menuEl = null;
    document.querySelector('.session-list li.menu-open')?.classList.remove('menu-open');
  }
  function openMenu(anchor, items) {
    const wasOpenHere = menuEl && menuEl.anchor === anchor;
    closeMenu();
    if (wasOpenHere) return; // 같은 버튼을 다시 누르면 닫기만 한다
    menuEl = document.createElement('div');
    menuEl.className = 'popup-menu';
    menuEl.anchor = anchor;
    for (const it of items) {
      const b = document.createElement('button');
      b.textContent = it.label;
      if (it.danger) b.classList.add('danger-text');
      b.onclick = (e) => {
        e.stopPropagation();
        closeMenu();
        it.run();
      };
      menuEl.appendChild(b);
    }
    document.body.appendChild(menuEl);
    anchor.closest('li')?.classList.add('menu-open');
    // 버튼 바로 아래에 띄우되 화면 밖으로 나가지 않게 한다
    const r = anchor.getBoundingClientRect();
    const w = menuEl.offsetWidth;
    const h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    menuEl.style.top = `${r.bottom + 4 + h > window.innerHeight ? r.top - h - 4 : r.bottom + 4}px`;
  }
  document.addEventListener('click', closeMenu);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
  window.addEventListener('resize', closeMenu);
  $('#sessionList').addEventListener('scroll', closeMenu);

  // ------------------------------------------------------------------
  // 세션 목록
  // ------------------------------------------------------------------
  async function loadSessions() {
    // 모든 폴더의 대화를 한 목록에 보여 주고, 대화마다 작업 폴더를 표시한다
    const list = await api('/api/sessions').catch(() => []);
    const ul = $('#sessionList');
    ul.innerHTML = list.length ? '' : `<li class="muted small">${esc(i18n.t('noChats'))}</li>`;
    for (const s of list) {
      const li = document.createElement('li');
      if (state.session?.id === s.id) li.classList.add('active');
      li.title = s.cwd;
      li.innerHTML = `<span class="s-title">${esc(showTitle(s.title))}</span>
        <span class="s-meta">📁 ${esc(folderName(s.cwd))}</span>
        <button class="s-more" title="${esc(i18n.t('more'))}" aria-label="${esc(i18n.t('more'))}">⋯</button>`;
      li.onclick = () => resumeSession(s.id);
      const removeSession = async () => {
        if (!(await showConfirm(i18n.t('confirmDeleteChat', { title: showTitle(s.title) }), { ok: i18n.t('delete'), danger: true }))) return;
        await api(`/api/sessions/${s.id}`, { method: 'DELETE' });
        if (state.session?.id === s.id) newChat();
        loadSessions();
      };
      // 이름 변경: ⋯ 메뉴나 더블클릭 → 제목 자리에서 바로 고친다 (Enter 저장, Esc 취소)
      const startRename = (e) => {
        e?.stopPropagation();
        const span = li.querySelector('.s-title');
        if (!span) return; // 이미 편집 중
        const box = document.createElement('input');
        box.className = 's-rename';
        box.value = showTitle(s.title);
        box.maxLength = 100;
        span.replaceWith(box);
        li.classList.add('editing'); // 편집 중에는 ⋯ 버튼을 숨겨 입력 칸을 가리지 않게 한다
        box.focus();
        box.select();
        let finished = false;
        const finish = async (save) => {
          if (finished) return;
          finished = true;
          const t = box.value.trim();
          if (save && t && t !== showTitle(s.title)) {
            await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: { title: t } }).catch((err) => showAlert(err.message));
            if (state.session?.id === s.id) {
              state.session.title = t;
              $('#sessionTitle').textContent = t;
            }
          }
          loadSessions();
        };
        box.addEventListener('click', (ev) => ev.stopPropagation());
        box.addEventListener('keydown', (ev) => {
          if (ev.isComposing) return;
          if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
          else if (ev.key === 'Escape') finish(false);
        });
        box.addEventListener('blur', () => finish(true));
      };
      li.querySelector('.s-more').onclick = (e) => {
        e.stopPropagation();
        openMenu(e.currentTarget, [
          { label: i18n.t('rename'), run: () => startRename() },
          { label: i18n.t('delete'), danger: true, run: removeSession },
        ]);
      };
      li.ondblclick = startRename;
      ul.appendChild(li);
    }
  }

  async function resumeSession(id) {
    if (state.busy && !(await showConfirm(i18n.t('confirmLeaveBusy'), { ok: i18n.t('leave') }))) return;
    try {
      const s = await api(`/api/sessions/${id}`);
      state.session = s;
      state.sessionOpen = false;
      setBusy(false);
      $('#permissionArea').innerHTML = '';
      renderTranscript(s);
      $('#sessionTitle').textContent = showTitle(s.title);
      updateCost(s.totalCostUsd, s.usage);
      state.model = s.model || '';
      state.permissionMode = s.permissionMode || 'default';
      $('#modelSelect').value = state.model;
      $('#permSelect').value = state.permissionMode;
      if (s.cwd !== state.cwd) setProject(s.cwd, false);
      localStorage.setItem('lastSession', id);
      if (authMode() !== 'none') await ensureSession(); // 서버에서 SDK resume 으로 재개
    } catch (e) {
      addMsg('error', esc(e.message));
    }
  }

  function newChat() {
    if (state.sessionOpen) {
      try { wsSend({ type: 'interrupt' }); } catch {}
    }
    state.session = null;
    state.sessionOpen = false;
    setBusy(false);
    localStorage.removeItem('lastSession');
    $('#permissionArea').innerHTML = '';
    $('#sessionTitle').textContent = i18n.t('newChat');
    updateCost(0, null);
    messagesEl.innerHTML = `<div class="empty" id="emptyState"><h2>${esc(i18n.t('emptyTitle'))}</h2><p class="muted">${esc(state.cwd || i18n.t('emptyPickFolder'))}</p></div>`;
    loadSessions();
    input.focus();
  }
  $('#newChatBtn').onclick = newChat;

  // ------------------------------------------------------------------
  // 프로젝트 선택
  // ------------------------------------------------------------------
  function setProject(p, resetChat = true) {
    state.cwd = p;
    localStorage.setItem('cwd', p);
    $('#projectName').textContent = folderName(p);
    $('#projectBtn').title = i18n.t('folderTitle', { path: p });
    $('#filePathLabel').textContent = p;
    api('/api/projects', { method: 'POST', body: { path: p } }).catch(() => {});
    if (resetChat) newChat();
    else loadSessions();
    loadTree();
  }

  const dlg = $('#projectDialog');
  let browseCur = '';
  async function browse(p) {
    try {
      const r = await api(`/api/browse?path=${encodeURIComponent(p)}`);
      browseCur = r.path;
      $('#browsePath').value = r.path;
      $('#browseUp').disabled = !r.parent;
      $('#browseUp').onclick = () => r.parent && browse(r.parent);
      const ul = $('#browseList');
      ul.innerHTML = r.dirs.length ? '' : `<li class="muted small">${esc(i18n.t('noSubfolders'))}</li>`;
      for (const d of r.dirs) {
        const li = document.createElement('li');
        li.textContent = `📁 ${d}`;
        li.onclick = () => browse(`${r.path.replace(/\/$/, '')}/${d}`);
        ul.appendChild(li);
      }
    } catch (e) {
      // 없어진 폴더(옮기거나 지운 경우)면 홈 폴더부터 탐색한다
      const home = state.config?.home;
      if (home && p !== home) return browse(home);
      showAlert(e.message);
    }
  }
  async function openProjectDialog() {
    const recent = await api('/api/projects').catch(() => []);
    const ul = $('#recentProjects');
    const emptyRecent = `<li class="muted small">${esc(i18n.t('noRecent'))}</li>`;
    ul.innerHTML = recent.length ? '' : emptyRecent;
    for (const p of recent) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="r-name">📂 ${esc(p.name)}</span><span class="path">${esc(p.path)}</span><button class="r-del" title="${esc(i18n.t('removeRecent'))}">✕</button>`;
      li.onclick = () => {
        dlg.close();
        if (p.path !== state.cwd) setProject(p.path);
      };
      li.querySelector('.r-del').onclick = async (e) => {
        e.stopPropagation();
        await api(`/api/projects?path=${encodeURIComponent(p.path)}`, { method: 'DELETE' }).catch((err) => showAlert(err.message));
        li.remove();
        if (!ul.children.length) ul.innerHTML = emptyRecent;
      };
      ul.appendChild(li);
    }
    await browse(state.cwd || state.config?.home || '/');
    dlg.showModal();
  }
  $('#projectBtn').onclick = openProjectDialog;
  $('#projectCancel').onclick = () => dlg.close();
  $('#browseGo').onclick = () => browse($('#browsePath').value);
  $('#browsePath').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      browse(e.target.value);
    }
  });
  $('#projectChoose').onclick = () => {
    dlg.close();
    if (browseCur && browseCur !== state.cwd) setProject(browseCur);
  };

  // ------------------------------------------------------------------
  // 오른쪽 패널: 파일 탐색기 / 편집기
  // ------------------------------------------------------------------
  // 언어 선택: 저장하고 화면을 다시 불러온다 (대화는 그대로 이어진다)
  $('#langSelect').value = LANG;
  $('#langSelect').onchange = (e) => {
    if (state.busy) {
      e.target.value = LANG;
      return showAlert(i18n.t('cantSwitchLangBusy'));
    }
    localStorage.setItem('lang', e.target.value);
    location.reload();
  };

  $('#panelBtn').onclick = () => {
    $('#panel').hidden = !$('#panel').hidden;
    localStorage.setItem('panel', $('#panel').hidden ? '0' : '1');
    if (!$('#panel').hidden) loadTree();
  };
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
      $('#tab-files').hidden = t.dataset.tab !== 'files';
      $('#tab-terminal').hidden = t.dataset.tab !== 'terminal';
      if (t.dataset.tab === 'terminal') $('#termInput').focus();
    };
  });

  const expanded = new Set();
  async function renderDir(container, rel, depth) {
    const items = await api(`/api/files?cwd=${encodeURIComponent(state.cwd)}&path=${encodeURIComponent(rel)}`).catch(() => []);
    for (const it of items) {
      const p = rel ? `${rel}/${it.name}` : it.name;
      const node = document.createElement('div');
      node.className = 'node';
      node.style.paddingLeft = `${8 + depth * 14}px`;
      node.textContent = `${it.dir ? (expanded.has(p) ? '▾ 📁' : '▸ 📁') : '　📄'} ${it.name}`;
      container.appendChild(node);
      if (it.dir) {
        const kids = document.createElement('div');
        container.appendChild(kids);
        if (expanded.has(p)) await renderDir(kids, p, depth + 1);
        node.onclick = async () => {
          if (expanded.has(p)) { expanded.delete(p); kids.innerHTML = ''; }
          else { expanded.add(p); await renderDir(kids, p, depth + 1); }
          node.textContent = `${expanded.has(p) ? '▾ 📁' : '▸ 📁'} ${it.name}`;
        };
      } else {
        node.onclick = () => openFile(p);
      }
    }
  }
  let treeTimer;
  function refreshTree() {
    clearTimeout(treeTimer);
    treeTimer = setTimeout(loadTree, 300);
  }
  async function loadTree() {
    if ($('#panel').hidden || !state.cwd) return;
    const tree = $('#fileTree');
    const frag = document.createElement('div');
    await renderDir(frag, '', 0);
    tree.innerHTML = '';
    tree.appendChild(frag);
  }
  $('#fileRefresh').onclick = loadTree;

  async function openFile(p) {
    if (state.editor.dirty && state.editor.path !== p && !(await showConfirm(i18n.t('confirmDiscard'), { ok: i18n.t('discard'), danger: true }))) return;
    try {
      const r = await api(`/api/file?cwd=${encodeURIComponent(state.cwd)}&path=${encodeURIComponent(p)}`);
      state.editor = { path: p, dirty: false };
      $('#editorWrap').hidden = false;
      $('#editorName').textContent = p;
      $('#editorState').textContent = '';
      $('#editor').value = r.content;
    } catch (e) {
      showAlert(e.message);
    }
  }
  $('#editor').addEventListener('input', () => {
    state.editor.dirty = true;
    $('#editorState').textContent = i18n.t('modified');
  });
  $('#editor').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); saveFile(); }
    if (e.key === 'Tab') {
      e.preventDefault();
      const t = e.target, s = t.selectionStart;
      t.setRangeText('  ', s, t.selectionEnd, 'end');
      t.dispatchEvent(new Event('input'));
    }
  });
  async function saveFile() {
    if (!state.editor.path) return;
    try {
      await api('/api/file', { method: 'PUT', body: { cwd: state.cwd, path: state.editor.path, content: $('#editor').value } });
      state.editor.dirty = false;
      $('#editorState').textContent = i18n.t('saved');
    } catch (e) {
      showAlert(i18n.t('saveFailed', { msg: e.message }));
    }
  }
  $('#editorSave').onclick = saveFile;
  $('#editorClose').onclick = async () => {
    if (state.editor.dirty && !(await showConfirm(i18n.t('confirmCloseDirty'), { ok: i18n.t('close'), danger: true }))) return;
    state.editor = { path: null, dirty: false };
    $('#editorWrap').hidden = true;
  };

  // ------------------------------------------------------------------
  // 터미널
  // ------------------------------------------------------------------
  const termOut = $('#termOut');
  const history = [];
  let histIdx = 0;
  function termWrite(text, cls) {
    const span = document.createElement('span');
    if (cls) span.className = cls;
    span.textContent = text;
    termOut.appendChild(span);
    termOut.scrollTop = termOut.scrollHeight;
  }
  $('#termForm').onsubmit = (e) => {
    e.preventDefault();
    const cmd = $('#termInput').value.trim();
    if (!cmd) return;
    if (cmd === 'clear') { termOut.innerHTML = ''; $('#termInput').value = ''; return; }
    if (state.term.id) return showAlert(i18n.t('termBusy'));
    history.push(cmd);
    histIdx = history.length;
    const id = Math.random().toString(36).slice(2);
    state.term.id = id;
    $('#termKill').hidden = false;
    termWrite(`\n$ ${cmd}\n`, 'cmd');
    try {
      wsSend({ type: 'term_run', id, command: cmd, cwd: state.cwd });
    } catch (err) {
      termWrite(err.message + '\n', 'err');
      state.term.id = null;
    }
    $('#termInput').value = '';
  };
  $('#termInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && histIdx > 0) { e.preventDefault(); e.target.value = history[--histIdx]; }
    if (e.key === 'ArrowDown') { e.preventDefault(); histIdx = Math.min(history.length, histIdx + 1); e.target.value = history[histIdx] || ''; }
  });
  $('#termKill').onclick = () => state.term.id && wsSend({ type: 'term_kill', id: state.term.id });

  // 코드 블록 복사 버튼
  messagesEl.addEventListener('click', (e) => {
    if (!e.target.classList.contains('copy-btn')) return;
    const code = e.target.closest('pre').querySelector('code').textContent;
    navigator.clipboard.writeText(code).then(() => {
      e.target.textContent = i18n.t('copied');
      setTimeout(() => (e.target.textContent = i18n.t('copy')), 1200);
    });
  });

  // ------------------------------------------------------------------
  // 초기화
  // ------------------------------------------------------------------
  (async () => {
    state.config = await api('/api/config');
    // 저장된 API 키가 있는지 확인
    state.accountReady = api('/api/account')
      .catch(() => ({}))
      .then(async (m) => {
        if (m.key) state.key = m.key;
        // 예전 버전이 브라우저(localStorage)에 남긴 키가 있으면 .env 파일로 옮기고 브라우저에서는 지운다
        const old = localStorage.getItem('apiKey');
        if (old) {
          try {
            state.key = await api('/api/auth/key', { method: 'POST', body: { key: old } });
          } catch {
            /* 옮기지 못해도 브라우저에는 남기지 않는다 */
          }
          localStorage.removeItem('apiKey');
        }
        renderAccount();
      });
    populateModels([]);
    state.accountReady.then(loadModels);
    checkSdk();
    $('#permSelect').value = state.permissionMode;
    if (localStorage.getItem('panel') === '1') $('#panel').hidden = false;
    if (!state.cwd) {
      const recent = await api('/api/projects').catch(() => []);
      state.cwd = recent[0]?.path || state.config.defaultCwd;
    }
    // 기억해 둔 폴더가 없어졌으면 서버 기본 폴더로 되돌린다
    const exists = await api(`/api/browse?path=${encodeURIComponent(state.cwd)}`).then(() => true, () => false);
    if (!exists) state.cwd = state.config.defaultCwd;
    setProject(state.cwd, false);
    connect();
    const last = localStorage.getItem('lastSession');
    if (last) {
      const s = await api(`/api/sessions/${last}`).catch(() => null);
      if (s) {
        if (s.cwd !== state.cwd) setProject(s.cwd, false);
        state.session = s;
        renderTranscript(s);
        $('#sessionTitle').textContent = showTitle(s.title);
        updateCost(s.totalCostUsd, s.usage);
        state.model = s.model || '';
        $('#modelSelect').value = state.model;
        $('#permSelect').value = (state.permissionMode = s.permissionMode || 'default');
        loadSessions();
      }
    }
    input.focus();
  })();
})();
