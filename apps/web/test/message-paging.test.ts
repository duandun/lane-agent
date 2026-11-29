import { describe, expect, it } from 'vitest';
import { keepOlderBlocks, keepOlderSteps, olderMessageCursor } from '@core/lib/messagePaging';

const block = (id: string, messageID?: string) => ({
  id,
  meta: messageID ? { messageID } : undefined,
});

describe('olderMessageCursor', () => {
  it('不满一页时没有更早的消息', () => {
    expect(olderMessageCursor(3, 200, 'cursor')).toBeNull();
    expect(olderMessageCursor(0, 200, 'cursor')).toBeNull();
  });

  it('整页时才保留 next 游标，服务端没给游标也不能继续', () => {
    expect(olderMessageCursor(200, 200, 'cursor')).toBe('cursor');
    expect(olderMessageCursor(200, 200, undefined)).toBeNull();
    expect(olderMessageCursor(200, 200, null)).toBeNull();
  });
});

describe('keepOlderBlocks', () => {
  it('保留已翻出来的更早 block，丢掉不在快照里的乐观 block', () => {
    const current = [block('old', 'm1'), block('stale', 'm9'), block('latest-old', 'm5')];
    const latest = [block('fresh', 'm5')];

    expect(keepOlderBlocks(current, latest, new Set(['m1']))).toEqual([
      block('old', 'm1'),
      block('fresh', 'm5'),
    ]);
  });

  it('没有加载过更早消息时直接使用最新一页', () => {
    expect(keepOlderBlocks([block('stale', 'm9')], [block('fresh', 'm5')], new Set())).toEqual([
      block('fresh', 'm5'),
    ]);
  });
});

describe('keepOlderSteps', () => {
  it('只保留更早消息的 step，最新一页覆盖同名 key', () => {
    const current = { m1: { value: 1 }, m9: { value: 9 }, m5: { value: 5 } };
    const latest = { m5: { value: 6 } };

    expect(keepOlderSteps(current, latest, new Set(['m1']))).toEqual({
      m1: { value: 1 },
      m5: { value: 6 },
    });
  });
});
