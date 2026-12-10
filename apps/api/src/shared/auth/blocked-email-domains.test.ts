import {
  DEFAULT_BLOCKED_EMAIL_DOMAINS,
  isBlockedEmailDomain,
  isDisposableEmailDomain,
  resolveBlockedEmailDomains,
} from './blocked-email-domains';

describe('resolveBlockedEmailDomains', () => {
  it('blocks the reserved and scripted-signup domains by default in production', () => {
    const list = resolveBlockedEmailDomains(undefined, 'production');
    expect(list).toEqual(expect.arrayContaining(['euploading.com', 'example.com']));
    expect(list).toEqual([...DEFAULT_BLOCKED_EMAIL_DOMAINS]);
  });

  it('blocks nothing by default outside production, where scripts and fixtures sign up with example.com', () => {
    for (const nodeEnv of ['development', 'test', undefined]) {
      expect(resolveBlockedEmailDomains(undefined, nodeEnv)).toEqual([]);
      expect(resolveBlockedEmailDomains('', nodeEnv)).toEqual([]);
    }
  });

  it('applies extras in every environment', () => {
    expect(resolveBlockedEmailDomains('spam.example', 'development')).toEqual(['spam.example']);
  });

  it('adds extras to the defaults rather than replacing them, lowercased and trimmed', () => {
    const list = resolveBlockedEmailDomains(' Spam.Example , @other.test,example.com', 'production');
    expect(list).toEqual([...DEFAULT_BLOCKED_EMAIL_DOMAINS, 'spam.example', 'other.test']);
  });
});

describe('isBlockedEmailDomain', () => {
  const blocked = ['euploading.com', 'example.com'];

  it('matches the domain and its subdomains, case-insensitively', () => {
    expect(isBlockedEmailDomain('a@euploading.com', blocked)).toBe(true);
    expect(isBlockedEmailDomain('a@mx.EUPLOADING.com', blocked)).toBe(true);
    expect(isBlockedEmailDomain('A@Example.COM', blocked)).toBe(true);
  });

  it('does not match a domain that merely ends with the same letters', () => {
    expect(isBlockedEmailDomain('a@notexample.com', blocked)).toBe(false);
    expect(isBlockedEmailDomain('a@example.com.au', blocked)).toBe(false);
    expect(isBlockedEmailDomain('a@gmail.com', blocked)).toBe(false);
  });

  it('reads the domain after the last @', () => {
    expect(isBlockedEmailDomain('"x@gmail.com"@euploading.com', blocked)).toBe(true);
  });

  it('blocks nothing when the list is empty', () => {
    expect(isBlockedEmailDomain('a@euploading.com', [])).toBe(false);
  });
});

describe('isDisposableEmailDomain (the bundled list)', () => {
  it('catches well-known throwaway inboxes, including the one the scripted sign-ups used', () => {
    for (const email of [
      'a@euploading.com',
      'a@mailinator.com',
      'a@guerrillamail.com',
      'a@yopmail.com',
      'a@10minutemail.com',
      'A@MAILINATOR.COM',
    ]) {
      expect({ email, disposable: isDisposableEmailDomain(email) }).toEqual({ email, disposable: true });
    }
  });

  it('catches a subdomain of a listed domain, but not a look-alike', () => {
    expect(isDisposableEmailDomain('a@in.mailinator.com')).toBe(true);
    // (notmailinator.com is itself on the list, so the look-alike here is a yopmail one.)
    expect(isDisposableEmailDomain('a@notyopmail.com')).toBe(false);
  });

  it('lets ordinary mail providers and company domains through', () => {
    for (const email of [
      'a@gmail.com',
      'a@outlook.com',
      'a@proton.me',
      'a@yahoo.com',
      'a@icloud.com',
      'a@acruxcore.com',
    ]) {
      expect({ email, disposable: isDisposableEmailDomain(email) }).toEqual({ email, disposable: false });
    }
  });
});
