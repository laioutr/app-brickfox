/**
 * What an order's position is called in brickfox: Checkoutr's id of the order and the line's place in it, which never
 * changes. brickfox hands it back with the status, and Checkoutr finds an order by its id alone. A line may have two
 * positions.
 */
export const positionIdOf = (orderId: string, line: number, part: number) => `${orderId}:${line + 1}${part > 0 ? `:${part + 1}` : ''}`;

const POSITION_ID = /^([\w-]{1,64}):(\d{1,5})(?::\d)?$/;

/** The order and the line's place in it; undefined for a position this app did not send. */
export function lineOfPosition(positionId: unknown): { orderId: string; line: number } | undefined {
  const [, orderId, line] = (typeof positionId === 'string' && POSITION_ID.exec(positionId)) || [];
  return orderId && line ? { orderId, line: Number(line) - 1 } : undefined;
}
