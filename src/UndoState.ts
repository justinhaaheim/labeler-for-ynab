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
        (log) =>
          log.updateSucceeded ||
          log.undoFailure === 'original-gone' ||
          log.undoFailure === 'was-not-saved' ||
          log.undoFailure === 'memo-left-as-it-is',
      )
      .map((log) => log.previousTransactionDetail.id),
  );

  return chunk.logs.filter(
    (log) =>
      (log.updateSucceeded || log.isOutcomeUnknown === true) &&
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
  allLogs: UpdateLogEntryV1[],
): string {
  const replacedBy = new Map(
    allLogs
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
 * Which updates offer Undo. There are two kinds of updates: a sync writes labels
 * and an undo takes them out. (The undo of an undo writes them again.)
 *
 * - An undo that is not complete has to be completed first, with the button of
 *   the update that it undoes. Until then the undo itself cannot be undone.
 * - Of the updates that wrote labels, only the newest one that is not undone.
 *   It may have changed the same transactions after the older ones.
 * - An undo, as long as nothing else was done after it.
 */
export function getUndoableUpdateIDs(chunks: UpdateLogChunkV1[]): Set<string> {
  const chunksByID = new Map(chunks.map((c) => [c.updateID, c]));
  const getSource = (chunk: UpdateLogChunkV1) =>
    chunk.revertSourceInfo == null
      ? null
      : chunksByID.get(chunk.revertSourceInfo.updateID) ?? null;
  const didWriteLabels = (chunk: UpdateLogChunkV1): boolean => {
    const source = getSource(chunk);
    return source == null || !didWriteLabels(source);
  };
  const isAnythingLeft = (chunk: UpdateLogChunkV1) =>
    getLogsLeftToUndo(chunk, chunks).length > 0;

  return new Set(
    chunks
      .filter((chunk, i) => {
        const source = getSource(chunk);
        if (
          !isAnythingLeft(chunk) ||
          (source != null && isAnythingLeft(source))
        ) {
          return false;
        }
        const laterChunks = chunks.slice(i + 1);
        return didWriteLabels(chunk)
          ? !laterChunks.some((c) => didWriteLabels(c) && isAnythingLeft(c))
          : laterChunks.every((c) => getSource(c) === chunk);
      })
      .map((chunk) => chunk.updateID),
  );
}

/**
 * The transactions that cannot be the copy that an attempt may have made: those
 * that were known before it, and those that replaced one of them later.
 */
export function getTransactionIDsKnownBefore(
  attempt: UpdateLogEntryV1,
  allLogs: UpdateLogEntryV1[],
): Set<string> {
  const position = allLogs.indexOf(attempt);
  const knownIDs = new Set<string>();
  allLogs.forEach((log, i) => {
    const previousID = log.previousTransactionDetail.id;
    if (i <= position) {
      knownIDs.add(previousID);
    }
    if (i <= position || knownIDs.has(previousID)) {
      knownIDs.add(log.transactionID);
    }
  });
  return knownIDs;
}

function didSplitTransactions(chunk: UpdateLogChunkV1): boolean {
  return chunk.logs.some(
    (log) => log.transactionUpdatesApplied?.subtransactions != null,
  );
}

/** What the user has to know or do about a transaction whose undo did not go through */
function getUndoFailureMessage(log: UpdateLogEntryV1): string | null {
  if (log.undoFailure == null && log.isLabelLeftInMemo !== true) {
    return null;
  }

  const {amount, date, payee_name: payee} = log.previousTransactionDetail;
  const name = [
    date,
    payee ?? 'no payee',
    getFormattedAmount(ynab.utils.convertMilliUnitsToCurrencyAmount(amount)),
  ].join(', ');

  if (log.undoFailure == null) {
    return `${name}: the memo was changed in YNAB, so it was kept as it is. Look whether the label in it is right.`;
  }

  const linesNote =
    log.previousTransactionDetail.subtransactions.length > 0
      ? ' It has split lines: look in YNAB whether they are from the sync.'
      : '';

  switch (log.undoFailure) {
    case 'nothing-changed':
      return `${name}: not undone, and nothing was changed. ${getYNABErrorMessage(
        log.error,
      )}`;
    case 'copy-may-exist':
      return `${name}: not undone. YNAB may have made a copy of it. If this transaction is in YNAB twice, delete the one with the split lines.`;
    case 'original-not-deleted':
      return `${name}: this transaction is in YNAB twice now, once with the split lines and once without. Press Undo again, or delete the one with the lines in YNAB.`;
    case 'memo-left-as-it-is':
      return `${name}: the memo was changed in YNAB, so it was left as it is.${linesNote}`;
    case 'was-not-saved':
      return `${name}: this label is not in YNAB, so there was nothing to undo.${linesNote}`;
    case 'original-changed':
      return `${name}: this transaction is in YNAB twice now. The one with the split lines was changed since, so it was not deleted. Move over what you want to keep, then delete it in YNAB.`;
    case 'original-gone':
      return `${name}: this transaction is no longer in YNAB. If a copy of it is there, look whether the label is still in its memo.`;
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
  const laterTries =
    sourceID == null
      ? []
      : allChunks
          .slice(allChunks.indexOf(chunk) + 1)
          .filter((c) => c.revertSourceInfo?.updateID === sourceID);

  // A message stays until a later try got to the same transaction
  const triedAgainIDs = new Set(
    laterTries.flatMap((c) =>
      c.logs.map((log) => log.previousTransactionDetail.id),
    ),
  );
  const failureMessages = chunk.logs
    .filter((log) => !triedAgainIDs.has(log.previousTransactionDetail.id))
    .map(getUndoFailureMessage);

  const copyMessage = !didSplitTransactions(chunk)
    ? null
    : sourceID == null
    ? 'To undo a split, the transaction is replaced with a copy that has no import number from your bank.'
    : 'The new copies have no import number from your bank. If the same amount is imported within 10 days, check that YNAB did not merge the two.';

  return [
    ...failureMessages,
    laterTries.length === 0 ? chunk.stoppedEarlyReason : null,
    copyMessage,
  ].filter(isNonNullable);
}
