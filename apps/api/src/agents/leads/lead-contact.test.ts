import { emailAppearsIn, findTypedPhone, samePhone } from './lead-contact';

describe('emailAppearsIn', () => {
  it.each([
    ['my email is Sara@Example.com.', 'sara@example.com', true],
    ['<sara@example.com>, thanks', 'sara@example.com', true],
    ['mail a@b.com', 'a@b.co', false],
    ['mail xa@b.com', 'a@b.com', false],
    ['no address here', 'a@b.com', false],
  ])('%s → %s is %s', (message, email, expected) => {
    expect(emailAppearsIn(email, [message])).toBe(expected);
  });
});

describe('findTypedPhone', () => {
  const unrelated = 'Order 1234 shipped to 567 Main St, ZIP 890. Call me on 0300 765-4321';
  it.each([
    [unrelated, '03007654321', '03007654321'],
    [unrelated, '+923007654321', '03007654321'],
    [unrelated, '1234567890', null],
    [unrelated, '0300765', null],
    ['call (0300) 765.4321 after 5', '03007654321', '03007654321'],
    ['+92 300 765 4321', '03007654321', '+923007654321'],
    ['0300 765 4321\n0301 111 2222', '03011112222', '03011112222'],
  ])('%j with %s finds %s', (message, phone, expected) => {
    expect(findTypedPhone(phone, [message])).toBe(expected);
  });

  it("prefers the visitor's exact form when they typed the number twice", () => {
    expect(findTypedPhone('+923007654321', ['0300 7654321', 'or +92 300 7654321'])).toBe('+923007654321');
  });
});

describe('samePhone', () => {
  it('matches a country code against a trunk prefix, and never short numbers by suffix', () => {
    expect(samePhone('03001234567', '+923001234567')).toBe(true);
    expect(samePhone('03001234567', '03001234568')).toBe(false);
    expect(samePhone('1234567', '91234567')).toBe(false);
  });
});
