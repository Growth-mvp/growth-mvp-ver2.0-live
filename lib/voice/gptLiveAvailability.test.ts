import { gptLiveAllowedFor } from './gptLiveAvailability';

describe('gptLiveAllowedFor', () => {
  it('allows only the listed companies when enabled', () => {
    expect(gptLiveAllowedFor('company-1', 'true', 'company-1, company-2')).toBe(true);
    expect(gptLiveAllowedFor('company-3', 'true', 'company-1, company-2')).toBe(false);
  });

  it('is off when the flag is not exactly true, the list is empty, or no company is selected', () => {
    expect(gptLiveAllowedFor('company-1', undefined, 'company-1')).toBe(false);
    expect(gptLiveAllowedFor('company-1', 'false', 'company-1')).toBe(false);
    expect(gptLiveAllowedFor('company-1', 'true', '')).toBe(false);
    expect(gptLiveAllowedFor(null, 'true', 'company-1')).toBe(false);
  });
});

describe('gptLiveAllowedFor wildcard', () => {
  it('allows every company when the public list is the wildcard', () => {
    expect(gptLiveAllowedFor('company-new', 'true', '*')).toBe(true);
    expect(gptLiveAllowedFor('company-new', 'false', '*')).toBe(false);
  });
});
