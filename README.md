# claude-api-credit-code

**English** | [한국어](#claude-api-credit-code-1)

A **local web app** for coding with Claude in a Claude Code-style chat, paid for with a Claude API key (API credits).
You run a small server on your own computer, open it in a browser, pick a folder, and let Claude read files, edit them and run commands there.

> This is not an official Anthropic product. It is a personal tool built on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview).

## Why

Claude Max, Ultra and Team plans include monthly Claude API credits. Those credits can't be spent in Claude Code, but they can be spent through the Claude Agent SDK.
This app exists so that, once the Claude Code usage limit runs out, the same kind of work can continue on the included API credits.

See [API credits for Max, Ultra, and Team plans](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) for how to claim the credits and what they cover.

## Features

- **Conversational coding**: streaming replies, tool call history, diffs for file edits
- **Permission prompts**: asks before writing files or running commands, with four permission modes (ask every time / auto-accept file edits / plan mode / allow everything)
- **A working folder per conversation**: each conversation has its own folder; rename or delete conversations from the list on the left
- **Saved conversations**: conversations are stored as local files and resume with their context
- **Model picker**: switch models mid-conversation
- **SDK update button**: when a newer Claude Agent SDK is out, an **Update** button appears at the bottom left; one click updates it and restarts the server
- **Cost display**: running cost per conversation (an estimate)
- **File panel and terminal**: folder browser, a simple editor, command runner
- **Sign in / sign out**: enter an API key in the browser (stored in a `.env` file)
- English and Korean interface, dark and light themes

## Requirements

- [Node.js](https://nodejs.org) 18.14 or later
- A Claude API key, created in the [Claude Console](https://platform.claude.com/settings/keys)

## Install and run

```bash
git clone https://github.com/bamichoi/claude-api-credit-code.git
cd claude-api-credit-code
npm install
npm start
```

Then open <http://localhost:3939> in a browser.

## Usage

Pick the language (English or 한국어) from the menu at the top right.

1. Click **Sign in** at the bottom left and enter your API key.
2. Pick a working folder with the **📁 button** below the message box.
3. Type a message and press Enter. (Shift+Enter adds a new line.)
4. When Claude wants to edit a file or run a command, it asks for permission first.

### Signing in

The app works **only with an API key**, so everything you do in it is billed to API credits.
It never uses this computer's Claude Code login, even when one exists: without a stored key, no conversation can be started.

Whether the key is valid is only checked when you send the first message. Signing out removes the stored key.

### About the cost display

The amount on screen is an **estimate** that the app adds up from the tokens used by each reply, and it covers only conversations held in this app.
For the exact amount billed and your remaining credits, check the [Billing](https://platform.claude.com/spending/billing) page in the Console. There is no way to look up remaining credits with an API key.

### Updating the SDK

The model list comes from the installed Claude Agent SDK, so new models don't show up until the SDK is updated.
When a newer version is on npm, an **Update** button with the new version number appears at the bottom left. Clicking it runs `npm update @anthropic-ai/claude-agent-sdk` and then restarts the server, which stops any work in progress.

The automatic restart only works when the server was started with `npm start`. If you started it with `node server.js`, restart it yourself after updating.

## Configuration

Set through environment variables.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3939` | Server port |
| `HOST` | `127.0.0.1` | Address the server binds to |
| `DATA_DIR` | `./data` | Folder where conversations are stored |
| `DEFAULT_CWD` | The folder the server was started in | Working folder on first launch |
| `ENV_FILE` | `.env` in the app folder | File the API key is stored in |

```bash
PORT=4000 npm start
```

If `ANTHROPIC_BASE_URL` or `ANTHROPIC_AUTH_TOKEN` is set in your shell, it can take precedence over the stored key.

## Security

This app assumes **one person using it on their own computer**.

- The server listens on `127.0.0.1` only and rejects requests coming from other websites.
- The built-in terminal and Claude run real commands and change real files on this computer.
- Don't change `HOST` to expose the server. Anyone who can reach it can run commands on this computer.
- The "allow everything" permission mode runs every action without asking. Use it with care.

### How the API key is stored

The API key you enter when signing in is stored in **a `.env` file in the app folder on this computer**. It is not stored in the browser (no localStorage, no cookies).

```
ANTHROPIC_API_KEY=sk-ant-...
```

- **When it is written**: when you enter a key in the sign-in dialog, the server creates `.env` or replaces just that line. Signing out removes the line, and removes the file if nothing else is in it.
- **File permissions**: the file is created with mode `0600`, so only the file's owner (your user account) can read or write it.
- **Excluded from git**: `.env` is listed in `.gitignore` and is never committed.
- **You can write it yourself**: creating `.env` by hand in the same format has the same effect as signing in.
- **Where the key travels**: browser (once, when you type it) → the local server on this computer → the Anthropic API. It is sent nowhere else. The server never sends the key back to the browser; the screen shows only its last four characters.
- **Conversation history**: the key is not written to the conversation files in `data/`.

### Security notes

The key stays on this computer and is sent only to the Anthropic API, so ordinary use on your own machine is safe.
It is stored in `.env` as plain text, though, like most local developer tools do, so it is worth knowing where it could be exposed:

- **People and programs with access to this computer**: any program running under the same user account (malware included), and anyone signed in to that account, can read `.env`. File permissions only keep out other user accounts.
- **Backups and sync**: if the app folder is inside a synced or backed-up location such as iCloud or Dropbox, `.env` is copied along with it.
- **Sharing the whole folder**: zipping the folder or copying it somewhere takes `.env` with it. It is left out automatically only when you push with `git`.
- **Commands that Claude runs**: the key is passed to the agent process as an environment variable, so commands Claude runs can read it. If the working folder is this app's own folder, Claude can also read the `.env` file directly. When working with folders or documents you don't trust, keep the permission mode on "ask every time" and check each command before allowing it.
- **Exposing the server**: if you change `HOST`, the key crosses the network unencrypted when you sign in, and anyone who can reach the server can chat using the stored key.
- **While you type it**: browser extensions can see the key while you are entering it in the sign-in dialog. Once stored, it can't be read from the browser.

If you think a key has leaked, delete it in the [Claude Console](https://platform.claude.com/settings/keys) and create a new one. Setting a spend limit on the workspace in the Console limits the damage a leaked key can do.

## Project layout

```
start.js               What npm start runs: starts server.js and restarts it after an SDK update
server.js              Express server: static files, REST API, WebSocket
lib/agent-session.js   Claude Agent SDK session (chat, permission approval, model switching, cost tracking)
lib/keystore.js        Reads and writes the API key in the .env file
lib/messages.js        Server messages in English and Korean
lib/models.js          Asks the installed SDK which models it supports
lib/store.js           Stores conversations and recent folders as JSON files
public/                Browser UI (plain HTML, CSS and JS, no framework)
test/smoke.js          Integration test
```

## Tests

```bash
npm test
```

This starts the server and checks it by holding a real conversation. **It calls the real API, so it costs a small amount.** It needs an API key in the `ANTHROPIC_API_KEY` environment variable, and it does not touch your `.env`. It uses a Haiku model by default; set the `TEST_MODEL` environment variable to use another.

---

# claude-api-credit-code

[English](#claude-api-credit-code) | **한국어**

Claude API 키(API 크레딧)로 Claude Code처럼 대화하며 코딩하는 **로컬 웹 앱**입니다.
내 컴퓨터에서 서버를 띄우고 브라우저로 접속해, 폴더를 고르고 Claude에게 파일 읽기·수정·명령 실행을 맡길 수 있습니다.

> Anthropic의 공식 제품이 아닙니다. [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)를 사용해 만든 개인 도구입니다.

## 왜 만들었나

Claude Max·Ultra·Team 플랜에는 매달 Claude API 크레딧이 포함됩니다. 이 크레딧은 Claude Code에는 쓸 수 없지만 Claude Agent SDK에는 쓸 수 있습니다.
그래서 Claude Code 사용 한도를 다 썼을 때, 포함된 API 크레딧으로 같은 방식의 작업을 이어 가려고 만들었습니다.

크레딧을 받는 방법과 적용 범위는 [API credits for Max, Ultra, and Team plans](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) 문서를 참고하세요.

## 기능

- **대화형 코딩**: 실시간 스트리밍 응답, 도구 사용 내역, 파일 수정 diff 표시
- **권한 확인**: 파일 쓰기나 명령 실행 전에 허용 여부를 묻고, 권한 모드(매번 확인 / 파일 수정 자동 허용 / 계획 모드 / 모두 허용)를 고를 수 있음
- **대화별 작업 폴더**: 대화마다 작업할 폴더를 지정하고, 왼쪽 목록에서 대화 이름 변경·삭제
- **대화 저장과 이어 하기**: 대화가 로컬 파일로 저장되고, 나중에 같은 문맥으로 이어짐
- **모델 선택**: 대화 중에도 모델 변경 가능
- **SDK 업데이트 버튼**: 새 Claude Agent SDK가 나오면 왼쪽 아래에 **업데이트** 버튼이 나타나고, 누르면 업데이트한 뒤 서버를 다시 시작
- **비용 표시**: 대화별 누적 비용(추정치)
- **파일 패널과 터미널**: 폴더 탐색, 간단한 편집기, 명령 실행
- **로그인 / 로그아웃**: 브라우저에서 API 키 입력(키는 `.env` 파일에 저장)
- 한국어·영어 화면, 다크·라이트 모드

## 필요한 것

- [Node.js](https://nodejs.org) 18.14 이상
- Claude API 키 — [Claude Console](https://platform.claude.com/settings/keys)에서 발급

## 설치와 실행

```bash
git clone https://github.com/bamichoi/claude-api-credit-code.git
cd claude-api-credit-code
npm install
npm start
```

브라우저에서 <http://localhost:3939> 를 엽니다.

## 사용법

화면 오른쪽 위 메뉴에서 언어(한국어 또는 English)를 고를 수 있습니다.

1. 왼쪽 아래 **로그인**을 눌러 API 키를 넣습니다.
2. 입력창 아래 **📁 버튼**으로 작업할 폴더를 고릅니다.
3. 메시지를 입력하고 Enter를 누릅니다. (줄바꿈은 Shift+Enter)
4. Claude가 파일을 고치거나 명령을 실행하려 하면 허용할지 묻습니다.

### 로그인

이 앱은 **API 키로만** 동작하므로, 여기서 하는 모든 작업은 API 크레딧으로 과금됩니다.
이 컴퓨터에 Claude Code 로그인이 있어도 그 계정은 쓰지 않습니다. 저장된 키가 없으면 대화를 시작할 수 없습니다.

키가 맞는지는 첫 메시지를 보낼 때 확인됩니다. 로그아웃하면 저장된 키가 지워집니다.

### 비용 표시에 대해

화면의 금액은 응답마다 쓰인 토큰으로 앱이 계산해 더한 **추정치**이고, 이 앱에서 한 대화만 포함합니다.
정확한 청구액과 남은 크레딧은 Console의 [Billing](https://platform.claude.com/spending/billing) 페이지에서 확인하세요. 남은 크레딧을 API 키로 조회하는 방법은 없습니다.

### SDK 업데이트

모델 목록은 설치된 Claude Agent SDK가 알려 주는 것이라, SDK를 업데이트해야 새 모델이 보입니다.
npm에 새 버전이 올라오면 왼쪽 아래에 새 버전 번호가 적힌 **업데이트** 버튼이 나타납니다. 누르면 `npm update @anthropic-ai/claude-agent-sdk`를 실행한 뒤 서버를 다시 시작하고, 진행 중이던 작업은 중단됩니다.

자동 재시작은 `npm start`로 띄웠을 때만 동작합니다. `node server.js`로 띄웠다면 업데이트 뒤에 직접 다시 켜야 합니다.

## 설정

환경변수로 바꿀 수 있습니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `3939` | 서버 포트 |
| `HOST` | `127.0.0.1` | 바인딩 주소 |
| `DATA_DIR` | `./data` | 대화 기록 저장 폴더 |
| `DEFAULT_CWD` | 서버를 실행한 폴더 | 처음 열 때의 작업 폴더 |
| `ENV_FILE` | 앱 폴더의 `.env` | API 키를 저장하는 파일 |

```bash
PORT=4000 npm start
```

셸에 `ANTHROPIC_BASE_URL`이나 `ANTHROPIC_AUTH_TOKEN`이 설정되어 있으면 저장한 키보다 그쪽이 우선할 수 있습니다.

## 보안 안내

이 앱은 **내 컴퓨터에서 혼자 쓰는 것**을 전제로 합니다.

- 서버는 `127.0.0.1`에만 열리고, 다른 웹사이트에서 오는 요청은 거부합니다.
- 내장 터미널과 Claude는 이 컴퓨터에서 실제로 명령을 실행하고 파일을 고칩니다.
- `HOST`를 바꿔 외부에 노출하지 마세요. 접속한 누구나 이 컴퓨터에서 명령을 실행할 수 있게 됩니다.
- 권한 모드 "모두 허용"은 확인 없이 모든 작업을 실행하므로 주의해서 사용하세요.

### API 키 저장 방식

로그인할 때 넣은 API 키는 **이 컴퓨터의 앱 폴더에 있는 `.env` 파일**에 저장됩니다. 브라우저(localStorage, 쿠키)에는 저장하지 않습니다.

```
ANTHROPIC_API_KEY=sk-ant-...
```

- **만들어지는 때**: 로그인 창에 키를 넣으면 서버가 `.env`를 만들거나 그 줄만 고칩니다. 로그아웃하면 그 줄을 지우고, 다른 내용이 없으면 파일도 지웁니다.
- **파일 권한**: `0600`으로 만들어 파일 소유자(본인 계정)만 읽고 쓸 수 있습니다.
- **git 제외**: `.env`는 `.gitignore`에 들어 있어 커밋되지 않습니다.
- **직접 작성해도 됩니다**: 같은 형식으로 `.env`를 직접 만들어 두면 로그인한 것과 같습니다.
- **키가 이동하는 길**: 브라우저(입력할 때 한 번) → 이 컴퓨터의 로컬 서버 → Anthropic API. 그 밖의 서버로는 보내지 않습니다. 서버는 키를 브라우저에 다시 돌려주지 않고, 화면에는 끝 4자리만 보여 줍니다.
- **대화 기록**: `data/`의 대화 파일에는 키가 남지 않습니다.

### 보안 안내 사항

키는 이 컴퓨터 안에만 있고 Anthropic API로만 전송되므로, 내 컴퓨터에서 평소처럼 쓰는 데에는 문제가 없습니다.
다만 대부분의 로컬 개발 도구와 마찬가지로 `.env`에 암호화되지 않은 글자로 저장되므로, 어떤 경우에 노출될 수 있는지는 알아 두세요.

- **이 컴퓨터에 접근할 수 있는 사람과 프로그램**: 같은 사용자 계정으로 실행되는 프로그램(악성 코드 포함)과 그 계정으로 로그인한 사람은 `.env`를 읽을 수 있습니다. 파일 권한은 다른 사용자 계정만 막아 줍니다.
- **백업과 동기화**: 앱 폴더가 iCloud·Dropbox 같은 동기화 폴더나 백업 대상에 있으면 `.env`도 함께 복사됩니다.
- **폴더를 통째로 공유할 때**: 압축해서 보내거나 다른 곳에 복사하면 `.env`가 딸려 갑니다. `git`으로 올릴 때만 자동으로 빠집니다.
- **Claude가 실행하는 명령**: 키는 에이전트 프로세스의 환경변수로 전달되므로, Claude가 실행하는 명령이 그 값을 읽을 수 있습니다. 또 작업 폴더를 이 앱 폴더로 잡으면 Claude가 `.env` 파일 자체를 읽을 수 있습니다. 신뢰할 수 없는 폴더나 문서를 다룰 때는 권한 모드를 "매번 확인"으로 두고, 실행되는 명령을 확인하세요.
- **서버를 외부에 열었을 때**: `HOST`를 바꾸면 로그인할 때 키가 암호화 없이 네트워크를 지나가고, 접속한 누구나 저장된 키로 대화할 수 있습니다.
- **입력하는 순간**: 로그인 창에 키를 넣는 동안에는 브라우저 확장 프로그램이 그 값을 볼 수 있습니다. 저장된 뒤에는 브라우저에서 읽을 수 없습니다.

키가 새었다고 생각되면 [Claude Console](https://platform.claude.com/settings/keys)에서 그 키를 삭제하고 새로 만드세요. Console에서 워크스페이스별 지출 한도를 걸어 두면 피해 범위를 줄일 수 있습니다.

## 구조

```
start.js               npm start 가 실행하는 파일: server.js 를 띄우고 SDK 업데이트 뒤 다시 띄움
server.js              Express 서버: 정적 파일, REST API, WebSocket
lib/agent-session.js   Claude Agent SDK 세션 (대화, 권한 승인, 모델 변경, 비용 집계)
lib/keystore.js        API 키를 .env 파일에 저장하고 읽기
lib/messages.js        서버가 보내는 문구 (한국어·영어)
lib/models.js          설치된 SDK 가 지원하는 모델 목록 받아 오기
lib/store.js           대화와 최근 폴더를 JSON 파일로 저장
public/                브라우저 UI (프레임워크 없는 HTML·CSS·JS)
test/smoke.js          통합 테스트
```

## 테스트

```bash
npm test
```

서버를 띄워 실제로 대화를 주고받으며 검증합니다. **실제 API를 호출하므로 소량의 비용이 발생합니다.** `ANTHROPIC_API_KEY` 환경변수에 API 키가 있어야 하고, 실제 `.env`는 건드리지 않습니다. 기본으로 Haiku 모델을 쓰고, `TEST_MODEL` 환경변수로 바꿀 수 있습니다.
