import {
  CEO_PANEL_DOCK_MIN_VIEWPORT,
  CEO_PANEL_WIDTH_DEFAULT,
  CEO_PANEL_WIDTH_MAX,
  CEO_PANEL_WIDTH_MIN,
  CENTER_MIN_WIDTH,
  ceoPanelLeftWidth,
  clampCeoPanelWidth,
  clampResizableCeoPanelWidth,
  displayedCeoPanelWidth,
  maxCeoPanelWidth,
  maxDisplayedCeoPanelWidth,
  maxResizableCeoPanelWidth,
  parseStoredCeoPanelWidth,
  restoredCeoPanelOpen,
} from './ceoPanelWidth';

describe('ceoPanelWidth', () => {
  it('既定幅は480pxで、最小幅より広い（1280pxでは中央画面の最低幅に合わせて制限される）', () => {
    expect(CEO_PANEL_WIDTH_DEFAULT).toBe(480);
    expect(CEO_PANEL_WIDTH_DEFAULT).toBeGreaterThan(CEO_PANEL_WIDTH_MIN);
    expect(displayedCeoPanelWidth(CEO_PANEL_WIDTH_DEFAULT, 1280)).toBe(1280 - 256 - CENTER_MIN_WIDTH);
    expect(displayedCeoPanelWidth(CEO_PANEL_WIDTH_DEFAULT, 1366)).toBe(1366 - 256 - CENTER_MIN_WIDTH);
    expect(displayedCeoPanelWidth(CEO_PANEL_WIDTH_DEFAULT, 1536)).toBe(480);
  });

  it('1280px以上で右ペインを常設表示する', () => {
    expect(CEO_PANEL_DOCK_MIN_VIEWPORT).toBe(1280);
  });

  it('最小幅・最大幅の範囲に収める', () => {
    expect(clampCeoPanelWidth(10, 1920)).toBe(CEO_PANEL_WIDTH_MIN);
    expect(clampCeoPanelWidth(5000, 1920)).toBe(CEO_PANEL_WIDTH_MAX);
    expect(clampCeoPanelWidth(420.4, 1920)).toBe(420);
  });

  it('狭い画面では画面幅の半分まで（最小幅は下回らない）に収める', () => {
    expect(maxCeoPanelWidth(1024)).toBe(512);
    expect(maxCeoPanelWidth(768)).toBe(384);
    expect(maxCeoPanelWidth(600)).toBe(CEO_PANEL_WIDTH_MIN);
    expect(clampCeoPanelWidth(500, 768)).toBe(384);
  });

  it('保存値が無い・空・不正な場合は既定幅を使う', () => {
    expect(parseStoredCeoPanelWidth(null, 1920)).toBe(CEO_PANEL_WIDTH_DEFAULT);
    expect(parseStoredCeoPanelWidth('', 1920)).toBe(CEO_PANEL_WIDTH_DEFAULT);
    expect(parseStoredCeoPanelWidth('abc', 1920)).toBe(CEO_PANEL_WIDTH_DEFAULT);
  });

  it('保存された幅を復元し、範囲外の値は補正する', () => {
    expect(parseStoredCeoPanelWidth('450', 1920)).toBe(450);
    expect(parseStoredCeoPanelWidth('100', 1920)).toBe(CEO_PANEL_WIDTH_MIN);
    expect(parseStoredCeoPanelWidth('9999', 1920)).toBe(CEO_PANEL_WIDTH_MAX);
  });

  it('左サイドバーの幅は2xl未満で16rem、2xl以上で18rem', () => {
    expect(ceoPanelLeftWidth(1280)).toBe(256);
    expect(ceoPanelLeftWidth(1535)).toBe(256);
    expect(ceoPanelLeftWidth(1536)).toBe(288);
  });

  it('表示幅は中央画面の最低幅を確保する範囲に制限する（保存値は変えない）', () => {
    // 1280px: 1280 − 256 − 640 = 384 が上限。保存値 800 は表示上 384 になる
    expect(displayedCeoPanelWidth(CEO_PANEL_WIDTH_MAX, 1280)).toBe(1280 - 256 - CENTER_MIN_WIDTH);
    // 1920px: 制限に届かないので保存値のまま
    expect(displayedCeoPanelWidth(560, 1920)).toBe(560);
    expect(displayedCeoPanelWidth(CEO_PANEL_WIDTH_MAX, 1920)).toBe(CEO_PANEL_WIDTH_MAX);
    expect(displayedCeoPanelWidth(10, 1280)).toBe(CEO_PANEL_WIDTH_MIN);
  });

  it('常設時のドラッグ上限は表示上限と一致する（操作しても見た目が変わらない領域を作らない）', () => {
    expect(maxResizableCeoPanelWidth(1280)).toBe(maxDisplayedCeoPanelWidth(1280));
    expect(maxResizableCeoPanelWidth(1366)).toBe(maxDisplayedCeoPanelWidth(1366));
    expect(maxResizableCeoPanelWidth(1920)).toBe(CEO_PANEL_WIDTH_MAX);
    expect(clampResizableCeoPanelWidth(900, 1280)).toBe(maxDisplayedCeoPanelWidth(1280));
    expect(displayedCeoPanelWidth(clampResizableCeoPanelWidth(900, 1280), 1280)).toBe(
      clampResizableCeoPanelWidth(900, 1280),
    );
  });

  it('1280px未満のドロワーは中央画面の制限を受けず、画面幅の半分まで操作できる', () => {
    expect(maxResizableCeoPanelWidth(1024)).toBe(512);
    expect(clampResizableCeoPanelWidth(500, 1024)).toBe(500);
    expect(clampResizableCeoPanelWidth(10, 1024)).toBe(CEO_PANEL_WIDTH_MIN);
  });

  it('1280px以上は保存された閉じた状態を復元しない（常設表示）', () => {
    expect(restoredCeoPanelOpen('false', 1280)).toBe(false);
    expect(restoredCeoPanelOpen('true', 1920)).toBe(false);
    expect(restoredCeoPanelOpen(null, 1536)).toBe(false);
  });

  it('1280px未満は保存された開閉状態を復元する', () => {
    expect(restoredCeoPanelOpen('true', 768)).toBe(true);
    expect(restoredCeoPanelOpen('false', 768)).toBe(false);
    expect(restoredCeoPanelOpen(null, 768)).toBe(false);
  });
});
