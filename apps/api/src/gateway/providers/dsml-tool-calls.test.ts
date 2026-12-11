import { parseDsmlToolCalls } from './dsml-tool-calls';

const offered = new Set(['search', 'lookup']);
const B = '｜';
const invoke = (name: string, params: string) => `<${B}DSML${B}invoke name="${name}">${params}</${B}DSML${B}invoke>`;
const param = (name: string, value: string, isString = true) =>
  `<${B}DSML${B}parameter name="${name}" string="${isString}">${value}</${B}DSML${B}parameter>`;

describe('parseDsmlToolCalls', () => {
  it('reads string and JSON parameters, and two calls inside a function_calls wrapper', () => {
    const text = `Let me check.\n<${B}DSML${B}function_calls>\n${invoke('search', param('query', 'opening hours'))}\n${invoke(
      'lookup',
      param('order', '1042', false) + param('opts', '{"deep":true}', false) + param('bad', '{not json', false),
    )}\n</${B}DSML${B}function_calls>`;
    const out = parseDsmlToolCalls(text, offered)!;
    expect(out.content).toBe('Let me check.');
    expect(out.toolCalls.map((c) => [c.function.name, JSON.parse(c.function.arguments)])).toEqual([
      ['search', { query: 'opening hours' }],
      ['lookup', { order: 1042, opts: { deep: true }, bad: '{not json' }],
    ]);
    expect(new Set(out.toolCalls.map((c) => c.id)).size).toBe(2);
    expect(out.toolCalls[0]).toMatchObject({ type: 'function' });
  });

  it('accepts the ASCII bar and a call with no parameters', () => {
    expect(parseDsmlToolCalls('<|DSML|invoke name="search"></|DSML|invoke>', offered)?.toolCalls[0]?.function).toEqual({ name: 'search', arguments: '{}' });
  });

  it.each([
    ['plain text', 'We open at 9:00.'],
    ['a tool that was not offered', invoke('drop_tables', param('x', '1'))],
    ['one offered and one not', invoke('search', param('q', 'a')) + invoke('drop_tables', '')],
    ['an unclosed call', `<${B}DSML${B}invoke name="search">${param('q', 'a')}`],
  ])('returns null for %s', (_label, text) => {
    expect(parseDsmlToolCalls(text, offered)).toBeNull();
  });
});
