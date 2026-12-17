import { escapeHtml } from './escape-html';

describe('escapeHtml', () => {
  it('should escape & < > " and \'', () => {
    expect(escapeHtml(`a<b>"c'&d`)).toBe('a&lt;b&gt;&quot;c&#39;&amp;d');
  });

  it('should escape an ampersand that is already part of an entity', () => {
    expect(escapeHtml('&amp;')).toBe('&amp;amp;');
  });

  it('should return an empty string for undefined and null', () => {
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml(null)).toBe('');
  });

  it('should leave ordinary text unchanged', () => {
    expect(escapeHtml('user@example.com')).toBe('user@example.com');
  });

  it('should convert non-string values to text', () => {
    expect(escapeHtml(42)).toBe('42');
  });
});
