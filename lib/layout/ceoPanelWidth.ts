export const CEO_PANEL_WIDTH_STORAGE_KEY = 'growth_ceo_panel_width';
export const CEO_PANEL_OPEN_STORAGE_KEY = 'growth_ceo_panel_open_v2';
export const CEO_PANEL_WIDTH_DEFAULT = 480;
export const CEO_PANEL_WIDTH_MIN = 320;
export const CEO_PANEL_WIDTH_MAX = 800;
export const CEO_PANEL_DOCK_MIN_VIEWPORT = 1280;
export const CENTER_MIN_WIDTH = 640;

export function ceoPanelLeftWidth(viewportWidth: number): number {
  return viewportWidth >= 1536 ? 288 : 256;
}

export function maxCeoPanelWidth(viewportWidth: number): number {
  return Math.max(CEO_PANEL_WIDTH_MIN, Math.min(CEO_PANEL_WIDTH_MAX, Math.floor(viewportWidth * 0.5)));
}

export function clampCeoPanelWidth(width: number, viewportWidth: number): number {
  return Math.round(Math.min(maxCeoPanelWidth(viewportWidth), Math.max(CEO_PANEL_WIDTH_MIN, width)));
}

export function parseStoredCeoPanelWidth(raw: string | null, viewportWidth: number): number {
  const parsed = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return clampCeoPanelWidth(Number.isFinite(parsed) ? parsed : CEO_PANEL_WIDTH_DEFAULT, viewportWidth);
}

/* 1280px以上は常設表示のため開閉状態を持たない。未満のみ保存された開閉状態（JSON文字列）を復元する。 */
export function restoredCeoPanelOpen(raw: string | null, viewportWidth: number): boolean {
  if (viewportWidth >= CEO_PANEL_DOCK_MIN_VIEWPORT) return false;
  return raw === 'true';
}

/* 常設時に中央画面の最低幅を確保できる表示幅の上限。 */
export function maxDisplayedCeoPanelWidth(viewportWidth: number): number {
  const byCenter = Math.floor(viewportWidth - ceoPanelLeftWidth(viewportWidth) - CENTER_MIN_WIDTH);
  return Math.round(Math.max(CEO_PANEL_WIDTH_MIN, Math.min(maxCeoPanelWidth(viewportWidth), byCenter)));
}

/* 表示幅だけを、中央画面の最低幅に応じて制限する。保存されている幅は変更しない。 */
export function displayedCeoPanelWidth(width: number, viewportWidth: number): number {
  return Math.min(clampCeoPanelWidth(width, viewportWidth), maxDisplayedCeoPanelWidth(viewportWidth));
}

/* ドラッグ・キーボードで設定できる上限。常設時は表示上限と一致させ、操作しても見た目が変わらない領域を作らない。 */
export function maxResizableCeoPanelWidth(viewportWidth: number): number {
  return viewportWidth >= CEO_PANEL_DOCK_MIN_VIEWPORT
    ? maxDisplayedCeoPanelWidth(viewportWidth)
    : maxCeoPanelWidth(viewportWidth);
}

export function clampResizableCeoPanelWidth(width: number, viewportWidth: number): number {
  return Math.round(Math.min(maxResizableCeoPanelWidth(viewportWidth), Math.max(CEO_PANEL_WIDTH_MIN, width)));
}
