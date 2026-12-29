// 세션/프로젝트 정보를 data/ 디렉터리의 JSON 파일로 저장한다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.sessionsDir = path.join(dir, 'sessions');
    this.projectsFile = path.join(dir, 'projects.json');
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  // ---------- 프로젝트 ----------
  listProjects() {
    try {
      return JSON.parse(fs.readFileSync(this.projectsFile, 'utf8'));
    } catch {
      return [];
    }
  }

  touchProject(projectPath) {
    const list = this.listProjects().filter((p) => p.path !== projectPath);
    list.unshift({ path: projectPath, name: path.basename(projectPath) || projectPath, lastUsed: Date.now() });
    this.#writeAtomic(this.projectsFile, list.slice(0, 30));
    return list;
  }

  removeProject(projectPath) {
    const list = this.listProjects().filter((p) => p.path !== projectPath);
    this.#writeAtomic(this.projectsFile, list);
    return list;
  }

  // ---------- 세션 ----------
  newSession({ cwd, model, permissionMode }) {
    const now = Date.now();
    return {
      id: crypto.randomUUID(),
      sdkSessionId: null,
      cwd,
      model,
      permissionMode,
      title: '새 대화',
      createdAt: now,
      updatedAt: now,
      totalCostUsd: 0,
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      transcript: [],
    };
  }

  #file(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('잘못된 세션 ID');
    return path.join(this.sessionsDir, `${id}.json`);
  }

  getSession(id) {
    try {
      return JSON.parse(fs.readFileSync(this.#file(id), 'utf8'));
    } catch {
      return null;
    }
  }

  saveSession(session) {
    session.updatedAt = Date.now();
    this.#writeAtomic(this.#file(session.id), session);
  }

  deleteSession(id) {
    fs.rmSync(this.#file(id), { force: true });
  }

  listSessions(cwd) {
    const out = [];
    for (const f of fs.readdirSync(this.sessionsDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const s = JSON.parse(fs.readFileSync(path.join(this.sessionsDir, f), 'utf8'));
        if (cwd && s.cwd !== cwd) continue;
        out.push({
          id: s.id,
          title: s.title,
          cwd: s.cwd,
          model: s.model,
          updatedAt: s.updatedAt,
          totalCostUsd: s.totalCostUsd,
          messageCount: s.transcript.filter((t) => t.kind === 'user').length,
        });
      } catch {
        /* 손상된 파일은 건너뜀 */
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  #writeAtomic(file, data) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }
}
