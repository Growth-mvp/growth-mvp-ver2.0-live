import { isVoiceStagePath, keepsLiveOnPathChange, keepsVoiceOnPathChange } from './conversationScope';

describe('音声会話を続けてよい画面移動', () => {
  it('STAGE1〜4の画面は、音声会話の対象になる', () => {
    ['/stage1', '/stage2', '/stage3', '/cascade', '/stage4', '/okr'].forEach((p) => expect(isVoiceStagePath(p)).toBe(true));
    expect(isVoiceStagePath('/okr/detail')).toBe(true);
  });

  it('STAGE1〜4の間の移動は会話を続け、それ以外へ出るときは止める', () => {
    expect(keepsVoiceOnPathChange('/stage1', '/stage2')).toBe(true);
    expect(keepsVoiceOnPathChange('/stage2', '/cascade')).toBe(true);
    expect(keepsVoiceOnPathChange('/stage4', '/stage1')).toBe(true);
    expect(keepsVoiceOnPathChange('/stage1', '/login')).toBe(false);
    expect(keepsVoiceOnPathChange('/stage1', '/')).toBe(false);
    expect(keepsVoiceOnPathChange('/stage2', '/admin/members')).toBe(false);
    expect(keepsVoiceOnPathChange(null, '/stage1')).toBe(false);
  });

  it('似た名前の別画面は、STAGE画面として扱わない', () => {
    expect(isVoiceStagePath('/stage10')).toBe(false);
    expect(isVoiceStagePath('/stage1-old')).toBe(false);
  });
});

describe('GPT-Live を続けてよい画面移動', () => {
  it('STAGE0〜6と報告画面の間の移動は、GPT-Live を続ける', () => {
    expect(keepsLiveOnPathChange('/stage1', '/stage2')).toBe(true);
    expect(keepsLiveOnPathChange('/stage3', '/execution')).toBe(true);
    expect(keepsLiveOnPathChange('/execution', '/stage6')).toBe(true);
    expect(keepsLiveOnPathChange('/stage6', '/report/execution')).toBe(true);
    expect(keepsLiveOnPathChange('/stage0', '/okr/detail')).toBe(true);
  });

  it('STAGE以外の画面へ出るときは止める', () => {
    expect(keepsLiveOnPathChange('/stage2', '/login')).toBe(false);
    expect(keepsLiveOnPathChange('/stage2', '/')).toBe(false);
    expect(keepsLiveOnPathChange('/stage2', '/admin/members')).toBe(false);
    expect(keepsLiveOnPathChange('/org-transformation', '/stage3')).toBe(false);
    expect(keepsLiveOnPathChange(null, '/stage1')).toBe(false);
  });

  it('似た名前の別画面は、STAGE画面として扱わない', () => {
    expect(keepsLiveOnPathChange('/stage1', '/stage10')).toBe(false);
    expect(keepsLiveOnPathChange('/stage1', '/report-old')).toBe(false);
  });
});
