/* 音声会話を画面切替で続けてよい経路（同じ会社内のSTAGE1〜4）。それ以外へ移るときは会話を止める */
const VOICE_STAGE_PATHS = ['/stage1', '/stage2', '/stage3', '/cascade', '/stage4', '/okr'];
/* GPT-Live を画面切替で続けてよい経路（同じ会社内のSTAGE0〜6と、STAGE6の報告画面） */
const LIVE_STAGE_PATHS = ['/stage0', '/stage1', '/stage2', '/stage3', '/cascade', '/stage4', '/okr', '/execution', '/stage6', '/report'];

function isUnderPaths(paths: readonly string[], pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export function isVoiceStagePath(pathname: string | null | undefined): boolean {
  return isUnderPaths(VOICE_STAGE_PATHS, pathname);
}

export function keepsVoiceOnPathChange(from: string | null | undefined, to: string | null | undefined): boolean {
  return isVoiceStagePath(from) && isVoiceStagePath(to);
}

export function keepsLiveOnPathChange(from: string | null | undefined, to: string | null | undefined): boolean {
  return isUnderPaths(LIVE_STAGE_PATHS, from) && isUnderPaths(LIVE_STAGE_PATHS, to);
}
