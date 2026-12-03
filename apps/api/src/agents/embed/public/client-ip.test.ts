import { limitKeyForIp } from './client-ip';

describe('limitKeyForIp', () => {
  it('keeps an IPv4 address whole, also when written as IPv4-mapped IPv6', () => {
    expect(limitKeyForIp('203.0.113.7')).toBe('203.0.113.7');
    expect(limitKeyForIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });
  it('keys an IPv6 address on its /64, so rotating the host part does not reset the limit', () => {
    expect(limitKeyForIp('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(limitKeyForIp('2001:db8:1:2:bbbb:cccc:dddd:eeee')).toBe('2001:db8:1:2::/64');
    expect(limitKeyForIp('2001:db8::5')).toBe('2001:db8:0:0::/64');
  });
});
