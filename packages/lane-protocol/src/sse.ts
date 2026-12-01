import type { LaneEvent } from './types';

const FRAME_END = /\r?\n\r?\n/;

/** 序列化为单条 SSE data 帧。 */
export function encodeEvent(event: LaneEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/** 有状态解码器：跨 chunk 缓冲，按空行切帧，非 data 行（注释/心跳）忽略。 */
export function createEventDecoder(): { push(chunk: string): LaneEvent[] } {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      const events: LaneEvent[] = [];
      let match = FRAME_END.exec(buffer);
      while (match) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).replace(/^ /, ''))
          .join('\n');
        if (data) events.push(JSON.parse(data) as LaneEvent);
        match = FRAME_END.exec(buffer);
      }
      return events;
    },
  };
}
