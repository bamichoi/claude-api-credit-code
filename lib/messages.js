// 서버가 화면으로 보내는 문구 (한국어 / 영어). 화면에서 고른 언어를 따른다.
const MESSAGES = {
  ko: {
    badOrigin: '허용되지 않은 출처입니다',
    noSuchFolder: '존재하지 않는 폴더입니다',
    cantOpenFolder: '폴더를 열 수 없습니다: {msg}',
    sessionNotFound: '세션을 찾을 수 없습니다',
    outsideProject: '프로젝트 폴더 밖의 경로입니다',
    fileTooBig: '2MB 보다 큰 파일은 열 수 없습니다',
    binaryFile: '바이너리 파일은 편집할 수 없습니다',
    noContent: '내용이 없습니다',
    badMessage: '잘못된 메시지 형식',
    sdkUpdateBusy: '이미 업데이트하는 중입니다',
    sdkUpdateFailed: 'SDK 업데이트에 실패했습니다: {msg}',
    projectMissing: '프로젝트 폴더가 존재하지 않습니다',
    keyRequired: 'API 키가 필요합니다. 왼쪽 아래에서 로그인하세요.',
    noOpenSession: '열린 세션이 없습니다',
    unknownRequest: '알 수 없는 요청: {type}',
    badKeyFormat: 'API 키 형식이 올바르지 않습니다',
    agentError: '에이전트 오류: {msg}',
    sessionClosed: '세션이 종료되었습니다',
    interruptFailed: '중단 실패: {msg}',
    modelChanged: '모델을 {model}(으)로 변경했습니다',
    modelDefault: '기본값',
    modelChangeFailed: '모델 변경 실패: {msg}',
    permChangeFailed: '권한 모드 변경 실패: {msg}',
    truncated: '… (생략됨: {n}자)',
  },
  en: {
    badOrigin: 'This origin is not allowed',
    noSuchFolder: 'That folder does not exist',
    cantOpenFolder: 'Couldn’t open the folder: {msg}',
    sessionNotFound: 'Chat not found',
    outsideProject: 'That path is outside the project folder',
    fileTooBig: 'Files larger than 2 MB can’t be opened',
    binaryFile: 'Binary files can’t be edited',
    noContent: 'No content',
    badMessage: 'Malformed message',
    sdkUpdateBusy: 'An update is already running',
    sdkUpdateFailed: 'The SDK update failed: {msg}',
    projectMissing: 'The project folder does not exist',
    keyRequired: 'An API key is required. Sign in at the bottom left.',
    noOpenSession: 'No chat is open',
    unknownRequest: 'Unknown request: {type}',
    badKeyFormat: 'That doesn’t look like a valid API key',
    agentError: 'Agent error: {msg}',
    sessionClosed: 'The chat has ended',
    interruptFailed: 'Couldn’t stop: {msg}',
    modelChanged: 'Model changed to {model}',
    modelDefault: 'the default',
    modelChangeFailed: 'Couldn’t change the model: {msg}',
    permChangeFailed: 'Couldn’t change the permission mode: {msg}',
    truncated: '… (truncated: {n} characters)',
  },
};

export const pickLang = (value) => (value === 'en' ? 'en' : 'ko');

export function tr(lang, key, vars = {}) {
  const s = MESSAGES[pickLang(lang)][key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
}
