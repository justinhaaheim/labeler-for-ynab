import type {UpdateLogChunkV1, UpdateLogEntryV1} from './Sync';

import * as ynab from 'ynab';

import {getFormattedAmount} from './Currency';
import exhaustivenessCheck from './exhaustivenessCheck';
import isNonNullable from './isNonNullable';
import {getYNABErrorMessage} from './YnabHelpers';

/** The entries of every undo of this update, from the oldest to the newest */
export function getUndoLogsOfUpdate(
  chunk: UpdateLogChunkV1,
  allChunks: UpdateLogChunkV1[],
): UpdateLogEntryV1[] {
  return allChunks
    .filter((c) => c.revertSourceInfo?.updateID === chunk.updateID)
    .flatMap((c) => c.logs);
}

/**
 * The entries of an update that can still be undone. An undo can stop before it
 * is complete, so this can be a part of the update.
 */
export function getLogsLeftToUndo(
  chunk: UpdateLogChunkV1,
  allChunks: UpdateLogChunkV1[],
): UpdateLogEntryV1[] {
  const settledTransactionIDs = new Set(
    getUndoLogsOfUpdate(chunk, allChunks)
      .filter(
        (log) => log.updateSucceeded || log.undoFailure === 'original-gone',
      )
      .map((log) => log.previousTransactionDetail.id),
  );

  return chunk.logs.filter(
    (log) =>
      log.updateSucceeded &&
      log.newTransactionDetail != null &&
      log.transactionUpdatesApplied != null &&
      !settledTransactionIDs.has(log.transactionID),
  );
}

/**
 * The id that a transaction has in YNAB now. The undo of a split replaces the
 * transaction with a copy, so an update from before that knows an old id.
 */
export function getCurrentTransactionID(
  transactionID: string,
  allChunks: UpdateLogChunkV1[],
): string {
  const replacedBy = new Map(
    allChunks
      .flatMap((c) => c.logs)
      .filter(
        (log) =>
          log.updateSucceeded && log.updateMethod === 'delete-and-recreate',
      )
      .map((log) => [log.previousTransactionDetail.id, log.transactionID]),
  );

  let currentID = transactionID;
  let nextID = replacedBy.get(currentID);
  while (nextID != null) {
    currentID = nextID;
    nextID = replacedBy.get(currentID);
  }
  return currentID;
}

/**
 * Which updates offer Undo:
 *
 * - The newest one whose labels are still in YNAB. Older ones have to wait for
 *   it, because it may have changed the same transactions after them.
 * - The last update, when it is an undo. Undoing that writes the labels again.
 */
export function getUndoableUpdateIDs(chunks: UpdateLogChunkV1[]): Set<string> {
  const chunksByID = new Map(chunks.map((c) => [c.updateID, c]));

  // A sync writes labels, an undo takes them out, the undo of an undo writes them again
  const didWriteLabels = (chunk: UpdateLogChunkV1): boolean => {
    if (chunk.revertSourceInfo == null) {
      return true;
    }
    const source = chunksByID.get(chunk.revertSourceInfo.updateID);
    return source != null && !didWriteLabels(source);
  };

  const canUndo = (chunk: UpdateLogChunkV1) =>
    getLogsLeftToUndo(chunk, chunks).length > 0;

  const undoableUpdateIDs = new Set<string>();

  const newestWithLabels = chunks
    .slice()
    .reverse()
    .find((chunk) => didWriteLabels(chunk) && canUndo(chunk));
  if (newestWithLabels != null) {
    undoableUpdateIDs.add(newestWithLabels.updateID);
  }

  const lastChunk = chunks[chunks.length - 1];
  if (lastChunk != null && !didWriteLabels(lastChunk) && canUndo(lastChunk)) {
    undoableUpdateIDs.add(lastChunk.updateID);
  }

  return undoableUpdateIDs;
}

function didSplitTransactions(chunk: UpdateLogChunkV1): boolean {
  return chunk.logs.some(
    (log) => log.transactionUpdatesApplied?.subtransactions != null,
  );
}

/** What the user has to know or do about a transaction whose undo did not go through */
function getUndoFailureMessage(log: UpdateLogEntryV1): string | null {
  if (log.undoFailure == null) {
    return null;
  }

  const {amount, date, payee_name: payee} = log.previousTransactionDetail;
  const name = [
    date,
    payee ?? 'no payee',
    getFormattedAmount(ynab.utils.convertMilliUnitsToCurrencyAmount(amount)),
  ].join(', ');

  switch (log.undoFailure) {
    case 'nothing-changed':
      return `${name}: not undone, and nothing was changed. ${getYNABErrorMessage(
        log.error,
      )}`;
    case 'copy-may-exist':
      return `${name}: not undone. YNAB may have made a copy of it. If this transaction is in YNAB twice, delete the one with the split lines.`;
    case 'original-not-deleted':
      return `${name}: this transaction is in YNAB twice now, once with the split lines and once without. Press Undo again, or delete the one with the lines in YNAB.`;
    case 'original-gone':
      return `${name}: no longer in YNAB, so there was nothing to undo.`;
    default:
      return exhaustivenessCheck(log.undoFailure);
  }
}

/** What the list of updates says about one update */
export function getUpdateMessages(
  chunk: UpdateLogChunkV1,
  allChunks: UpdateLogChunkV1[],
): string[] {
  const sourceID = chunk.revertSourceInfo?.updateID;

  const messages =
    sourceID == null
      ? []
      : [...chunk.logs.map(getUndoFailureMessage), chunk.stoppedEarlyReason];

  // Once the undo was tried again, only the last try says what is left to do
  const wasTriedAgain =
    sourceID != null &&
    allChunks
      .slice(allChunks.indexOf(chunk) + 1)
      .some((c) => c.revertSourceInfo?.updateID === sourceID);

  const copyMessage = !didSplitTransactions(chunk)
    ? null
    : sourceID == null
    ? 'To undo a split, the transaction is replaced with a copy that has no import number from your bank.'
    : 'The new copies have no import number from your bank. If the same amount is imported within 10 days, check that YNAB did not merge the two.';

  return [...(wasTriedAgain ? [] : messages), copyMessage].filter(
    isNonNullable,
  );
}
