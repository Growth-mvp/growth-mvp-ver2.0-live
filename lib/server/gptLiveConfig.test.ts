export {};
jest.mock('server-only', () => ({}));

import { gptLiveCompanyAllowed, liveLimitsFor } from './gptLiveConfig';

const ON = { GPT_LIVE_ENABLED: 'true' };

describe('gptLiveCompanyAllowed', () => {
  it('allows every company when the list is the wildcard', () => {
    expect(gptLiveCompanyAllowed('company-new', { ...ON, GPT_LIVE_COMPANY_IDS: '*' })).toBe(true);
  });

  it('allows only the listed companies otherwise', () => {
    const env = { ...ON, GPT_LIVE_COMPANY_IDS: 'company-1, company-2' };
    expect(gptLiveCompanyAllowed('company-1', env)).toBe(true);
    expect(gptLiveCompanyAllowed('company-3', env)).toBe(false);
  });

  it('denies everything when the feature is off or the list is empty', () => {
    expect(gptLiveCompanyAllowed('company-1', { GPT_LIVE_COMPANY_IDS: '*' })).toBe(false);
    expect(gptLiveCompanyAllowed('company-1', { ...ON, GPT_LIVE_COMPANY_IDS: '' })).toBe(false);
    expect(gptLiveCompanyAllowed('', { ...ON, GPT_LIVE_COMPANY_IDS: '*' })).toBe(false);
  });

  it('lets an emergency disable block one company even under the wildcard', () => {
    const env = { ...ON, GPT_LIVE_COMPANY_IDS: '*', GPT_LIVE_DISABLED_COMPANY_IDS: 'company-bad' };
    expect(gptLiveCompanyAllowed('company-bad', env)).toBe(false);
    expect(gptLiveCompanyAllowed('company-good', env)).toBe(true);
  });
});

describe('liveLimitsFor', () => {
  it('uses the defaults for companies without an override', () => {
    expect(liveLimitsFor('company-1', {})).toEqual({
      maxConcurrentUser: 1,
      maxConcurrentCompany: 5,
      monthlySecondsUser: 18000,
      monthlySecondsCompany: 180000,
    });
  });

  it('applies a per-company override and keeps the rest as defaults', () => {
    const env = { GPT_LIVE_COMPANY_LIMITS: JSON.stringify({ 'company-1': { monthlyMinutesUser: 120, maxConcurrentCompany: 3 } }) };
    expect(liveLimitsFor('company-1', env)).toEqual({
      maxConcurrentUser: 1,
      maxConcurrentCompany: 3,
      monthlySecondsUser: 7200,
      monthlySecondsCompany: 180000,
    });
    expect(liveLimitsFor('company-2', env)?.monthlySecondsUser).toBe(18000);
  });

  it('refuses the company when the override config is invalid instead of falling back silently', () => {
    expect(liveLimitsFor('company-1', { GPT_LIVE_COMPANY_LIMITS: '{bad json' })).toBeNull();
    expect(liveLimitsFor('company-1', { GPT_LIVE_COMPANY_LIMITS: '[]' })).toBeNull();
    expect(liveLimitsFor('company-1', { GPT_LIVE_COMPANY_LIMITS: JSON.stringify({ 'company-1': { monthlyMinutesUser: -5 } }) })).toBeNull();
    expect(liveLimitsFor('company-1', { GPT_LIVE_COMPANY_LIMITS: JSON.stringify({ 'company-1': { maxConcurrentUser: 1.5 } }) })).toBeNull();
  });
});
