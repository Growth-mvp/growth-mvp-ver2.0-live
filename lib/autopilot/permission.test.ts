import { canRunAutoPilot } from './permission';

test('AutoPilotを実行できるのは会社の admin だけ', () => {
  expect(canRunAutoPilot('admin')).toBe(true);
  expect(canRunAutoPilot('manager')).toBe(false);
  expect(canRunAutoPilot('member')).toBe(false);
  expect(canRunAutoPilot(null)).toBe(false);
  expect(canRunAutoPilot(undefined)).toBe(false);
});
