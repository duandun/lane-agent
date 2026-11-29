/**
 * 服务端 message.list 的游标：只要本页有数据就返回 next，不满一页才说明没有更早的消息了。
 */
export function olderMessageCursor(
  dataLength: number,
  pageSize: number,
  next: string | null | undefined
): string | null {
  return dataLength < pageSize ? null : (next ?? null);
}

/** 重建最近一页时保留已往前翻出来的更早 block，丢掉不在当前快照里的乐观状态。 */
export function keepOlderBlocks<T extends { meta?: { messageID?: string } }>(
  current: T[],
  latest: T[],
  olderMessageIDs: ReadonlySet<string>
): T[] {
  return [
    ...current.filter(
      (block) => block.meta?.messageID && olderMessageIDs.has(block.meta.messageID)
    ),
    ...latest,
  ];
}

/** 同上，steps 按 messageID 保留更早的部分，最新一页覆盖。 */
export function keepOlderSteps<T>(
  current: Record<string, T>,
  latest: Record<string, T>,
  olderMessageIDs: ReadonlySet<string>
): Record<string, T> {
  return {
    ...Object.fromEntries(
      Object.entries(current).filter(([messageID]) => olderMessageIDs.has(messageID))
    ),
    ...latest,
  };
}
