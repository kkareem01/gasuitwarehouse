/**
 * What happens to a sent "it's ready" notice when tailoring or an order
 * changes status. Shared by both, since they follow the same rule.
 *
 * Going back out for more work makes the notice 'stale': the customer needs a
 * new one next time it is ready. It is not wiped straight away because the
 * change may be a mis-tap, and Undo must bring the notice back rather than
 * prompt staff to message the customer twice.
 */

export function noticeStatusSql(column) {
  return `CASE
    WHEN ? = 1 AND ${column} = 'sent' THEN 'stale'
    WHEN ? = 1 AND ${column} = 'stale' THEN ?
    ELSE ${column} END`;
}

/** Arguments for noticeStatusSql, in order. `ready` is the status that calls for a notice. */
export function noticeStatusArgs(status, { ready, undo }) {
  const wentBackOut = status !== ready && status !== 'picked_up';
  return [wentBackOut ? 1 : 0, status === ready ? 1 : 0, undo ? 'sent' : 'pending'];
}
