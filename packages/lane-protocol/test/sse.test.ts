import { describe, expect, it } from 'vitest';
import { createEventDecoder, encodeEvent, type LaneEvent } from '@lane/lane-protocol';

const ev = (over: Partial<LaneEvent> = {}): LaneEvent => ({
  id: 'e1',
  seq: 1,
  created: 1700000000000,
  type: 'text.delta',
  data: { delta: 'hi' },
  ...over,
});

describe('encodeEvent', () => {
  it('序列化为单条 data 帧，以 \\n\\n 结尾', () => {
    const frame = encodeEvent(ev());
    expect(frame.startsWith('data: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    expect(JSON.parse(frame.slice('data: '.length).trim())).toEqual(ev());
  });
});

describe('createEventDecoder', () => {
  it('完整帧一次 push 即返回一个事件', () => {
    const dec = createEventDecoder();
    const out = dec.push(encodeEvent(ev()));
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(ev());
  });

  it('半包：帧拆两段，第一段返回空，第二段返回完整事件', () => {
    const dec = createEventDecoder();
    const frame = encodeEvent(ev());
    const cut = Math.floor(frame.length / 2);
    expect(dec.push(frame.slice(0, cut))).toEqual([]);
    const out = dec.push(frame.slice(cut));
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(ev());
  });

  it('粘包：一个 chunk 含两帧，按序返回两个事件', () => {
    const dec = createEventDecoder();
    const a = encodeEvent(ev({ id: 'a', seq: 1 }));
    const b = encodeEvent(ev({ id: 'b', seq: 2 }));
    const out = dec.push(a + b);
    expect(out.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('忽略注释行与多余空行', () => {
    const dec = createEventDecoder();
    const out = dec.push(': keepalive\n\n' + encodeEvent(ev()) + '\n\n');
    expect(out.map((e) => e.id)).toEqual(['e1']);
  });

  it('事件字段在解码后完整保留', () => {
    const dec = createEventDecoder();
    const out = dec.push(
      encodeEvent(ev({ id: 'x', seq: 7, type: 'tool.succeeded', data: { ok: true } }))
    );
    expect(out[0]).toEqual({
      id: 'x',
      seq: 7,
      created: 1700000000000,
      type: 'tool.succeeded',
      data: { ok: true },
    });
  });
});
