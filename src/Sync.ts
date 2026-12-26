import type {LabelElement} from './LabelElements';
import type {LabelTransactionMatchFinalized} from './Matching';

import dayjs from 'dayjs';
import nullthrows from 'nullthrows';
import {v4 as uuidv4} from 'uuid';
import {
  type API,
  type NewTransaction,
  type SaveTransactionWithIdOrImportId,
  type TransactionDetail,
} from 'ynab';

import {getDateString} from './DateUtils';
import isNonNullable from './isNonNullable';
import restoreMemo from './restoreMemo';
import {
  getCurrentTransactionID,
  getLogsLeftToUndo,
  getTransactionIDsKnownBefore,
  getUndoLogsOfUpdate,
} from './UndoState';
import {
  getRemainingServerRequests,
  isNotFoundByYNAB,
  isRefusedByYNAB,
  isRefusedForThisTransaction,
  mayHaveBeenSaved,
} from './YnabHelpers';

export const YNAB_MAX_MEMO_LENGTH = 200;

export const UPDATE_TYPE_PRETTY_STRING = {
  sync: 'Sync',
  'undo-sync': 'Undo Sync',
} as const;

export type UpdateType = keyof typeof UPDATE_TYPE_PRETTY_STRING;

export const CURRENT_UPDATE_LOG_VERSION = 2 as const;

export type UpdateLogChunkV1 = {
  _updateLogVersion: typeof CURRENT_UPDATE_LOG_VERSION;

  // NOTE: accountID isn't used when making transaction updates, so it's inclusion here is just for informational/debugging purposes
  accountID: string;

  budgetID: string;
  logs: UpdateLogEntryV1[];
  revertSourceInfo?: {
    timestamp: number;
    updateID: string;
  };
  /** Why the update stopped before it was complete, in words for the user */
  stoppedEarlyReason?: string;
  timestamp: number;
  type: UpdateType;
  updateID: string;
};

export type UpdateMethod = 'delete-and-recreate' | 'update';

/**
 * What the undo of a transaction left behind when it did not go through:
 *
 * - nothing-changed: the split is in YNAB as it was
 * - copy-may-exist: the split is in YNAB, and YNAB did not say whether it made the copy
 * - original-not-deleted: both the split and its copy are in YNAB
 * - original-changed: both are in YNAB, and the split was changed since the copy was made
 * - original-gone: the transaction was no longer in YNAB, so there is nothing to undo
 * - was-not-saved: the sync got no answer, and its label is not in YNAB
 * - memo-left-as-it-is: the memo was changed in YNAB, so that the label cannot be taken out (or put back)
 */
export type UndoFailure =
  | 'copy-may-exist'
  | 'memo-left-as-it-is'
  | 'nothing-changed'
  | 'original-changed'
  | 'original-gone'
  | 'original-not-deleted'
  | 'was-not-saved';

export type UpdateLogEntryV1 = {
  error?: Error;
  /** The memo was changed in YNAB, so the undo of a split kept it with what is left of the label */
  isLabelLeftInMemo?: boolean;
  /** YNAB did not confirm the change, and the transaction could not be read afterwards */
  isOutcomeUnknown?: boolean;
  label: LabelElement[] | null;
  /** With copy-may-exist: what looked like the copy before it was created, so is not it */
  lookalikeIDsBeforeCreate?: string[];
  newTransactionDetail: TransactionDetail | null;
  previousTransactionDetail: TransactionDetail;
  transactionID: string;
  transactionUpdatesApplied: SaveTransactionWithIdOrImportId | null;
  undoFailure?: UndoFailure;
  updateMethod: UpdateMethod;
  updateSucceeded: boolean;
};

// const a = {} as TransactionDetail;
// const b: NewTransaction = a;

// https://stackoverflow.com/a/54178819/18265617
type PartialBy<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

type UpdateLogEntryInProgressV1 = PartialBy<
  UpdateLogEntryV1,
  'newTransactionDetail' | 'updateSucceeded'
>;

const SAVE_TRANSACTION_FIELDS_THAT_DONT_MODIFY = ['id', 'import_id'] as const;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type SaveTransactionFieldsThatDontModify =
  (typeof SAVE_TRANSACTION_FIELDS_THAT_DONT_MODIFY)[number];

type SyncConfig = {
  accountID: string;
  budgetID: string;
  finalizedMatches: LabelTransactionMatchFinalized[];
  ynabAPI: API;
};

type UndoConfig = {
  /** Every update since the page was loaded, to know what was undone before */
  allUpdateLogChunks: UpdateLogChunkV1[];
  updateLogChunk: UpdateLogChunkV1;
  ynabAPI: API;
};

export function trimToYNABMaxMemoLength(memo: string): string {
  return memo.slice(0, YNAB_MAX_MEMO_LENGTH);
}

function getActualChangesFromSaveTransaction(
  saveTransaction: SaveTransactionWithIdOrImportId,
): {
  changes: SaveTransactionWithIdOrImportId;
  keysChanged: Array<keyof SaveTransactionWithIdOrImportId>;
} {
  const {
    id: _id,
    import_id: _import_id,
    ...saveTransactionFieldsThatWereModified
  } = saveTransaction;

  return {
    changes: saveTransactionFieldsThatWereModified,
    keysChanged: Object.getOwnPropertyNames(
      saveTransactionFieldsThatWereModified,
    ) as Array<keyof SaveTransactionWithIdOrImportId>,
  };
}

/**
 * The YNAB library turns "no value" (null) into undefined, and a key that is
 * undefined is left out of the request, so YNAB would keep the value that the
 * sync wrote. Null has to be sent to clear it.
 */
function getValueToRestore(
  log: UpdateLogEntryInProgressV1,
  key: keyof SaveTransactionWithIdOrImportId,
) {
  return log.previousTransactionDetail[key] ?? null;
}

function isFinalizedUpdateLog(
  log: UpdateLogEntryInProgressV1,
): log is UpdateLogEntryV1 {
  const {newTransactionDetail, updateSucceeded} = log;
  return newTransactionDetail != null && updateSucceeded != null;
}

type SaveTransactionWithUpdateLogInProgress = {
  saveTransaction: SaveTransactionWithIdOrImportId;
  updateLogInProgress: UpdateLogEntryInProgressV1;
};

type ExecuteTransactionUpdatesProps = {
  budgetID: string;
  saveTransactionsWithUpdateLogInProgress: Array<SaveTransactionWithUpdateLogInProgress>;
  ynabAPI: API;
};

async function executeTransactionUpdatesAndUpdateUpdateLogs({
  ynabAPI,
  budgetID,
  saveTransactionsWithUpdateLogInProgress,
}: ExecuteTransactionUpdatesProps): Promise<UpdateLogEntryV1[]> {
  const updateLogsInProgress = saveTransactionsWithUpdateLogInProgress.map(
    (s) => s.updateLogInProgress,
  );
  const saveTransactionsToExecute = saveTransactionsWithUpdateLogInProgress.map(
    (s) => s.saveTransaction,
  );

  const saveTransactionResponse = await ynabAPI.transactions.updateTransactions(
    budgetID,
    {
      transactions: saveTransactionsToExecute,
    },
  );

  console.debug('saveTransactionResponse', saveTransactionResponse);

  const newTransactionDetailLookup =
    saveTransactionResponse.data.transactions?.reduce<
      Record<string, TransactionDetail>
    >((acc, currentValue) => {
      acc[currentValue.id] = currentValue;
      return acc;
    }, {}) ?? {};

  const transactionsToExecuteSet = new Set(
    saveTransactionsToExecute.map((transaction) => transaction.id),
  );
  // Theoretically this should be the same as Object.keys(newTransactionDetailLookup) (except this is a set, not an array)
  const successfulTransactionsSet = new Set(
    saveTransactionResponse.data.transaction_ids,
  );

  const updateLogsFinalized: UpdateLogEntryV1[] = updateLogsInProgress.map(
    (log) => {
      // NOTE: This shouldn't happen anymore, but I'll keep the checks and logging here just in case
      // There can be transactions that were not in the transactionsToExecute list, so we should just return them as is
      if (isFinalizedUpdateLog(log)) {
        return log;
      }
      if (!transactionsToExecuteSet.has(log.transactionID)) {
        console.warn(
          '[executeTransactionUpdatesAndUpdateUpdateLogs] log.transactionID was not found in transactionsToExecuteSet. This should not happen.',
          log,
        );
        return log as UpdateLogEntryV1;
      }
      return {
        ...log,
        newTransactionDetail:
          newTransactionDetailLookup[log.transactionID] ?? null,
        updateSucceeded: successfulTransactionsSet.has(log.transactionID),
      };
    },
  );
  return updateLogsFinalized;
}

/** What decides whether a transaction gets a label, and which one */
const FIELDS_THAT_MATTER_FOR_A_LABEL = [
  'amount',
  'approved',
  'category_id',
  'cleared',
  'date',
  'memo',
  'payee_id',
] as const;

function hasChangedInYnab(
  seen: TransactionDetail,
  current: TransactionDetail | undefined,
): boolean {
  return (
    current == null ||
    current.subtransactions.length !== seen.subtransactions.length ||
    FIELDS_THAT_MATTER_FOR_A_LABEL.some(
      (field) => (current[field] ?? null) !== (seen[field] ?? null),
    )
  );
}

function getEarliestDate(transactions: TransactionDetail[]): string {
  return transactions
    .map((t) => t.date)
    .reduce((a, b) => (a < b ? a : b), '9999-12-31');
}

/**
 * Find out what a sync did when its answer was lost. Null when it did nothing.
 * When YNAB cannot be read either, the entries say that the outcome is unknown.
 * An undo of those writes only where it finds the label (see getReasonNotToUndo).
 */
async function settleSyncWithoutAnswer({
  accountID,
  budgetID,
  updateLogsInProgress,
  ynabAPI,
}: {
  accountID: string;
  budgetID: string;
  updateLogsInProgress: UpdateLogEntryInProgressV1[];
  ynabAPI: API;
}): Promise<UpdateLogEntryV1[] | null> {
  let currentTransactions: Map<string, TransactionDetail>;
  try {
    const response = await ynabAPI.transactions.getTransactionsByAccount(
      budgetID,
      accountID,
      getEarliestDate(
        updateLogsInProgress.map((log) => log.previousTransactionDetail),
      ),
    );
    currentTransactions = new Map(
      response.data.transactions.map((t) => [t.id, t]),
    );
  } catch (error) {
    console.error('The outcome of the sync could not be read', error);
    return updateLogsInProgress.map((log) => ({
      ...log,
      isOutcomeUnknown: true,
      // As it is if the change was saved
      newTransactionDetail: {
        ...log.previousTransactionDetail,
        memo: log.transactionUpdatesApplied?.memo,
      },
      updateSucceeded: false,
    }));
  }

  const logs = updateLogsInProgress.map((log): UpdateLogEntryV1 => {
    const current = currentTransactions.get(log.transactionID) ?? null;
    const memo = current?.memo ?? '';
    const memoSent = log.transactionUpdatesApplied?.memo ?? '';
    const isSaved = current != null && memo === memoSent;
    const isUnchanged = memo === (log.previousTransactionDetail.memo ?? '');
    return {
      ...log,
      ...(current != null && !isSaved && !isUnchanged
        ? {isOutcomeUnknown: true}
        : {}),
      newTransactionDetail:
        current == null ? null : {...current, memo: memoSent},
      updateSucceeded: isSaved,
    };
  });
  return logs.some((log) => log.updateSucceeded || log.isOutcomeUnknown)
    ? logs
    : null;
}

export type SyncResult =
  | {changedCount: number; type: 'changed-in-ynab'}
  | {type: 'synced'; updateLogs: UpdateLogChunkV1};

/**
 * Writes the labels, but only when the transactions are still as they were when
 * the labels were matched to them. Otherwise it writes nothing.
 */
export async function syncLabelsToYnab({
  accountID,
  budgetID,
  ynabAPI,
  finalizedMatches,
}: SyncConfig): Promise<SyncResult> {
  console.log('syncLabelsToYnab');

  const matchedTransactions = finalizedMatches
    .map((match) => match.transactionMatch)
    .filter(isNonNullable);
  const response = await ynabAPI.transactions.getTransactionsByAccount(
    budgetID,
    accountID,
    getEarliestDate(matchedTransactions),
  );
  const currentTransactions = new Map(
    response.data.transactions.map((t) => [t.id, t]),
  );
  const changedCount = matchedTransactions.filter((t) =>
    hasChangedInYnab(t, currentTransactions.get(t.id)),
  ).length;
  if (changedCount > 0) {
    return {changedCount, type: 'changed-in-ynab'};
  }

  const saveTransactionsWithUpdateLogInProgress: Array<SaveTransactionWithUpdateLogInProgress> =
    finalizedMatches
      .map((match) => {
        if (match.transactionMatch == null) {
          return null;
        }

        const ynabTransactionToUpdate = match.transactionMatch;

        // Let's truncate here just to be sure, even though we're already doing that elsewhere in the codebase
        const newMemo = trimToYNABMaxMemoLength(match.newMemo);

        if (newMemo !== match.newMemo) {
          console.warn(
            `[syncLabelsToYnab] match.newMemo was over YNAB's memo length limit and was truncated from ${match.newMemo.length} to ${newMemo.length}.`,
            match,
          );
        }

        // console.debug({
        //   newMemo,
        //   newMemoLength: newMemo.length,
        // });

        const newSubtransactions = match.label.subTransactions;

        const newTransactionUpdatesToApply = {
          id: ynabTransactionToUpdate.id,
          memo: newMemo,
          ...(newSubtransactions != null
            ? {subtransactions: newSubtransactions}
            : {}),
        };

        const updateLogInProgress: UpdateLogEntryInProgressV1 = {
          label: match.label.memo,
          previousTransactionDetail: ynabTransactionToUpdate,
          transactionID: ynabTransactionToUpdate.id,
          transactionUpdatesApplied: newTransactionUpdatesToApply,
          updateMethod: 'update',
        };

        return {
          saveTransaction: newTransactionUpdatesToApply,
          updateLogInProgress,
        };
      })
      .filter(isNonNullable);

  console.debug(
    'saveTransactionsWithUpdateLogInProgress',
    saveTransactionsWithUpdateLogInProgress,
  );

  let logs: UpdateLogEntryV1[];
  let stoppedEarlyReason: string | null = null;
  try {
    logs = await executeTransactionUpdatesAndUpdateUpdateLogs({
      budgetID,
      saveTransactionsWithUpdateLogInProgress,
      ynabAPI,
    });
  } catch (error) {
    if (!mayHaveBeenSaved(error)) {
      throw error;
    }
    // There was no answer, but YNAB may have saved the labels. Without a record
    // of them they could not be undone.
    const settled = await settleSyncWithoutAnswer({
      accountID,
      budgetID,
      updateLogsInProgress: saveTransactionsWithUpdateLogInProgress.map(
        (s) => s.updateLogInProgress,
      ),
      ynabAPI,
    });
    if (settled == null) {
      // Nothing was saved
      throw error;
    }
    logs = settled;
    if (logs.some((log) => log.isOutcomeUnknown)) {
      stoppedEarlyReason =
        'YNAB did not answer, so it is not known whether these labels were saved. Look in YNAB. Undo takes out the ones that were.';
    }
  }

  return {
    type: 'synced',
    updateLogs: {
      _updateLogVersion: CURRENT_UPDATE_LOG_VERSION,
      accountID,
      budgetID,
      logs,
      ...(stoppedEarlyReason != null ? {stoppedEarlyReason} : {}),
      timestamp: Date.now(),
      type: 'sync',
      updateID: uuidv4(),
    },
  };
}

function convertTransactionDetailToNewTransaction(
  transactionDetail: TransactionDetail,
): NewTransaction {
  const {import_id: _import_id, id: _id, ...newTransaction} = transactionDetail;

  return newTransaction;

  // return {
  //   account_id: transactionDetail.account_id,
  //   amount: transactionDetail.amount,
  //   approved: transactionDetail.approved,
  //   category_id: transactionDetail.category_id,
  //   cleared: transactionDetail.cleared,
  //   date: transactionDetail.date,
  //   flag_color: transactionDetail.flag_color,
  //   // import_id: transactionDetail.import_id,
  //   memo: transactionDetail.memo,
  //   payee_id: transactionDetail.payee_id,
  //   payee_name: transactionDetail.payee_name,
  //   subtransactions: transactionDetail.subtransactions,
  //   // subtransactions: transactionDetail.subtransactions?.map((sub) => ({
  //   //   amount: sub.amount,
  //   //   category_id: sub.category_id,
  //   //   memo: sub.memo,
  //   //   payee_id: sub.payee_id,
  //   //   payee_name: sub.payee_name,
  //   // })),
  // };
}

/** Read the split, create the copy, delete the split */
const REQUESTS_PER_SPLIT_UNDO = 3;

/** The copy of a split can have been moved to any day since it was made */
const SNAPSHOT_EXTRA_DAYS = 366;

const LEFT_AS_IT_IS_MESSAGE = 'At least one transaction was left as it is.';

/** Null when the transaction is not in YNAB (any more). Throws when that cannot be known. */
async function getTransactionIfPresent(
  ynabAPI: API,
  budgetID: string,
  transactionID: string,
): Promise<TransactionDetail | null> {
  try {
    const response = await ynabAPI.transactions.getTransactionById(
      budgetID,
      transactionID,
    );
    const transaction = response.data.transaction;
    return transaction.deleted ? null : transaction;
  } catch (error) {
    if (isNotFoundByYNAB(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * The ids of the transactions that can be the copy that an undo makes. Only the
 * amount counts: the copy can have been edited in YNAB since it was made.
 */
function getLookalikeIDs(
  transactions: TransactionDetail[],
  original: TransactionDetail,
): string[] {
  return transactions
    .filter(
      (t) =>
        t.id !== original.id &&
        t.amount === original.amount &&
        t.import_id == null,
    )
    .map((t) => t.id);
}

/**
 * Why the undo of a sync without an answer must not touch a transaction. Null when
 * the label of the sync is certainly in it. Everything else is the user's own.
 */
function getReasonNotToUndo(
  log: UpdateLogEntryV1,
  current: TransactionDetail,
  isLabelFound: boolean,
): 'memo-left-as-it-is' | 'was-not-saved' | null {
  const currentMemo = (current.memo ?? '').trim();
  const previousMemo = (log.previousTransactionDetail.memo ?? '').trim();
  const writtenMemo = (log.newTransactionDetail?.memo ?? '').trim();

  if (log.isOutcomeUnknown !== true || currentMemo === writtenMemo) {
    return null;
  }
  if (currentMemo === previousMemo) {
    return 'was-not-saved';
  }
  // The same words can have been in the memo before
  const label = writtenMemo.slice(previousMemo.length).trim();
  return isLabelFound && !previousMemo.includes(label)
    ? null
    : 'memo-left-as-it-is';
}

/** The transactions of the budget, read right before an undo */
type BudgetSnapshot = {
  sinceDate: string;
  transactions: TransactionDetail[];
};

/**
 * YNAB cannot change the lines of a split, so the undo replaces the transaction
 * with a copy that has its earlier lines (usually none), and deletes the split.
 *
 * The copy is created FIRST. Whatever goes wrong, the transaction is then still
 * in the budget. An earlier attempt is picked up where it stopped, so that a
 * second attempt never makes a second copy.
 */
async function undoSyncStepViaDeleteAndRecreate({
  budgetSnapshot,
  allLogs,
  budgetID,
  earlierAttempts,
  log,
  ynabAPI,
}: {
  /** Every entry until now, the oldest first, with those of this undo */
  allLogs: UpdateLogEntryV1[];
  budgetID: string;
  budgetSnapshot: BudgetSnapshot;
  /** The entries of earlier undos of this same transaction */
  earlierAttempts: UpdateLogEntryV1[];
  log: UpdateLogEntryV1;
  ynabAPI: API;
}): Promise<{
  /** False when the next transaction would most likely fail in the same way */
  shouldContinue: boolean;
  undoLog: UpdateLogEntryV1;
}> {
  const {previousTransactionDetail} = log;
  const {keysChanged} = getActualChangesFromSaveTransaction(
    nullthrows(log.transactionUpdatesApplied),
  );
  const newTransactionUpdatesToApply =
    keysChanged.reduce<SaveTransactionWithIdOrImportId>(
      (acc, currentKey) => ({
        ...acc,
        // Get the value from the previous transaction detail so we know what to change it back to
        [currentKey]: getValueToRestore(log, currentKey),
      }),
      {},
    );

  let original = nullthrows(log.newTransactionDetail);
  let copy: TransactionDetail | null = null;
  let isLabelLeftInMemo = false;

  const getResult = (
    failure: {
      error: unknown;
      lookalikeIDsBeforeCreate?: string[];
      undoFailure: UndoFailure;
    } | null,
  ) => {
    if (failure != null) {
      console.error(
        '[undoSyncStepViaDeleteAndRecreate] The undo did not go through',
        failure,
      );
    }
    return {
      shouldContinue:
        failure == null ||
        ['memo-left-as-it-is', 'original-gone', 'was-not-saved'].includes(
          failure.undoFailure,
        ) ||
        isRefusedForThisTransaction(failure.error),
      undoLog: {
        ...(failure != null ? {...failure, error: failure.error as Error} : {}),
        ...(isLabelLeftInMemo ? {isLabelLeftInMemo} : {}),
        label: log.label,
        newTransactionDetail: copy,
        previousTransactionDetail: original,
        transactionID: copy?.id ?? log.transactionID,
        transactionUpdatesApplied:
          copy != null ? newTransactionUpdatesToApply : null,
        updateMethod: 'delete-and-recreate' as const,
        updateSucceeded: failure == null,
      },
    };
  };

  // An earlier attempt made the copy, and could not delete the original
  const attemptWithCopy = earlierAttempts
    .filter(
      ({undoFailure}) =>
        undoFailure === 'original-not-deleted' ||
        undoFailure === 'original-changed',
    )
    .pop();
  if (attemptWithCopy != null) {
    const originalWhenCopied = attemptWithCopy.previousTransactionDetail;
    isLabelLeftInMemo = attemptWithCopy.isLabelLeftInMemo ?? false;
    try {
      copy = await getTransactionIfPresent(
        ynabAPI,
        budgetID,
        // Another sync and its undo can have replaced the copy since
        getCurrentTransactionID(attemptWithCopy.transactionID, allLogs),
      );
      const current =
        copy == null
          ? null
          : await getTransactionIfPresent(
              ynabAPI,
              budgetID,
              originalWhenCopied.id,
            );
      if (
        current != null &&
        JSON.stringify(current) !== JSON.stringify(originalWhenCopied)
      ) {
        original = originalWhenCopied;
        return {
          ...getResult({
            error: new Error('The split was changed since it was copied.'),
            undoFailure: 'original-changed',
          }),
          shouldContinue: true,
        };
      }
    } catch (error) {
      copy = attemptWithCopy.newTransactionDetail;
      original = originalWhenCopied;
      return getResult({error, undoFailure: 'original-not-deleted'});
    }
  }

  if (copy != null) {
    original = nullthrows(attemptWithCopy).previousTransactionDetail;
  } else {
    const attemptsWithoutAnswer = earlierAttempts.filter(
      (attempt) => attempt.undoFailure === 'copy-may-exist',
    );
    const mayCopyExist = attemptsWithoutAnswer.length > 0;

    try {
      // Read it again, so that the copy has what was changed in YNAB since the sync
      const current = await getTransactionIfPresent(
        ynabAPI,
        budgetID,
        log.transactionID,
      );
      if (current == null) {
        return getResult({
          error: new Error('The transaction is no longer in YNAB.'),
          undoFailure: 'original-gone',
        });
      }
      original = current;
    } catch (error) {
      return getResult({
        error,
        undoFailure: mayCopyExist ? 'copy-may-exist' : 'nothing-changed',
      });
    }

    // Keep what was written into the memo since the sync
    const restored = restoreMemo({
      current: original.memo,
      maxLength: YNAB_MAX_MEMO_LENGTH,
      previous: previousTransactionDetail.memo,
      written: log.newTransactionDetail?.memo,
    });
    const memo = restored != null ? restored.memo : original.memo ?? null;
    isLabelLeftInMemo = restored == null;
    Object.assign(newTransactionUpdatesToApply, {memo});

    const lookalikeIDs = getLookalikeIDs(budgetSnapshot.transactions, original);

    if (mayCopyExist) {
      const canBeTheCopy = (id: string) =>
        attemptsWithoutAnswer.some(
          (attempt) =>
            // The others stopped before they could make a copy
            attempt.lookalikeIDsBeforeCreate != null &&
            !attempt.lookalikeIDsBeforeCreate.includes(id) &&
            !getTransactionIDsKnownBefore(attempt, allLogs).has(id),
        );
      const wouldSnapshotShowTheCopy =
        original.date >= budgetSnapshot.sinceDate;

      if (!wouldSnapshotShowTheCopy || lookalikeIDs.some(canBeTheCopy)) {
        return {
          ...getResult({
            error: new Error('A copy of the transaction may be in YNAB.'),
            undoFailure: 'copy-may-exist',
          }),
          shouldContinue: true,
        };
      }
    }

    // Only now, because a copy that may exist has to be reported in any case
    const reasonNotToUndo = getReasonNotToUndo(log, original, restored != null);
    if (reasonNotToUndo != null) {
      return getResult({
        error: new Error(LEFT_AS_IT_IS_MESSAGE),
        undoFailure: reasonNotToUndo,
      });
    }

    // Somebody has joined the split by hand, so only the memo is left to restore
    if (
      original.subtransactions.length === 0 &&
      previousTransactionDetail.subtransactions.length === 0
    ) {
      try {
        const memoUpdate = {
          id: original.id,
          memo: newTransactionUpdatesToApply.memo,
        };
        const [undoLog] = await executeTransactionUpdatesAndUpdateUpdateLogs({
          budgetID,
          saveTransactionsWithUpdateLogInProgress: [
            {
              saveTransaction: memoUpdate,
              updateLogInProgress: {
                label: log.label,
                previousTransactionDetail: original,
                transactionID: original.id,
                transactionUpdatesApplied: memoUpdate,
                updateMethod: 'update',
              },
            },
          ],
          ynabAPI,
        });
        return {
          shouldContinue: true,
          undoLog: {
            ...nullthrows(undoLog),
            ...(isLabelLeftInMemo ? {isLabelLeftInMemo} : {}),
          },
        };
      } catch (error) {
        return getResult({error, undoFailure: 'nothing-changed'});
      }
    }

    try {
      const response = await ynabAPI.transactions.createTransaction(budgetID, {
        transaction: {
          ...convertTransactionDetailToNewTransaction(original),
          ...newTransactionUpdatesToApply,
          // The sync does not send a category, but a split has none of its own,
          // so the earlier one has to be put back.
          category_id:
            previousTransactionDetail.subtransactions.length > 0
              ? undefined
              : previousTransactionDetail.category_id ?? undefined,
        },
      });
      copy = nullthrows(response.data.transaction);
    } catch (error) {
      return getResult(
        isRefusedByYNAB(error)
          ? {error, undoFailure: 'nothing-changed'}
          : {
              error,
              lookalikeIDsBeforeCreate: lookalikeIDs,
              undoFailure: 'copy-may-exist',
            },
      );
    }
  }

  try {
    await ynabAPI.transactions.deleteTransaction(budgetID, original.id);
  } catch (error) {
    // It is fine when somebody else has deleted it already
    if (!isNotFoundByYNAB(error)) {
      return getResult({error, undoFailure: 'original-not-deleted'});
    }
  }

  return getResult(null);
}

export async function undoSyncLabelsToYnab({
  allUpdateLogChunks,
  ynabAPI,
  updateLogChunk,
}: UndoConfig): Promise<UpdateLogChunkV1> {
  console.log('undoSyncLabelsToYnab');

  const {accountID, budgetID} = updateLogChunk;

  // If we're just changing the memo let's queue up the actions and reuse the executeTransactionUpdates function
  const saveTransactionsWithUpdateLogInProgress: Array<SaveTransactionWithUpdateLogInProgress> =
    [];

  const earlierUndoLogs = getUndoLogsOfUpdate(
    updateLogChunk,
    allUpdateLogChunks,
  );
  const logsToUndo = getLogsLeftToUndo(updateLogChunk, allUpdateLogChunks);
  if (logsToUndo.length === 0) {
    throw new Error('There is nothing left to undo.');
  }

  // Null means that the number could not be read, not that there are none left
  const remainingServerRequestsAtStart =
    await getRemainingServerRequests(ynabAPI);

  const isSplitUndo = (log: UpdateLogEntryV1) =>
    log.transactionUpdatesApplied?.subtransactions != null;
  const splitLogsToUndo = logsToUndo.filter(isSplitUndo);
  const memoLogsToUndo = logsToUndo.filter((log) => !isSplitUndo(log));

  // One request to read the account, and one for all memos
  const requestsForMemos = memoLogsToUndo.length > 0 ? 1 : 0;
  const requestsToStart =
    1 + (requestsForMemos > 0 ? requestsForMemos : REQUESTS_PER_SPLIT_UNDO);

  if (
    remainingServerRequestsAtStart != null &&
    requestsToStart > remainingServerRequestsAtStart
  ) {
    throw new Error(
      `Nothing was undone: YNAB accepts only ${remainingServerRequestsAtStart} more requests in this hour. Try again in an hour.`,
    );
  }

  // Before anything is changed, so that a failure here leaves everything as it was
  // The whole budget and some days more, because a transaction, or the copy of one,
  // can have been moved to another account or day
  const sinceDate = getDateString(
    dayjs(
      getEarliestDate(logsToUndo.map((log) => log.previousTransactionDetail)),
    )
      .subtract(SNAPSHOT_EXTRA_DAYS, 'day')
      .toDate(),
  );
  const response = await ynabAPI.transactions.getTransactions(
    budgetID,
    sinceDate,
  );
  const budgetSnapshot: BudgetSnapshot = {
    sinceDate,
    transactions: response.data.transactions,
  };

  const allLogsBefore = allUpdateLogChunks.flatMap((c) => c.logs);
  const memoLogsThatFailed: UpdateLogEntryV1[] = [];
  let extraRequests = 0;

  for (const log of memoLogsToUndo) {
    const writtenDetail = nullthrows(log.newTransactionDetail);
    const transactionID = getCurrentTransactionID(
      log.transactionID,
      allLogsBefore,
    );
    let current: TransactionDetail | null =
      budgetSnapshot.transactions.find((t) => t.id === transactionID) ?? null;
    if (current == null) {
      // It can have another account or date by now
      current = await getTransactionIfPresent(ynabAPI, budgetID, transactionID);
      extraRequests += 1;
    }

    // Take out only the label, and keep what was written into the memo since
    const restored =
      current == null
        ? null
        : restoreMemo({
            current: current.memo,
            maxLength: YNAB_MAX_MEMO_LENGTH,
            previous: log.previousTransactionDetail.memo,
            written: writtenDetail.memo,
          });

    const undoFailure: UndoFailure | null =
      current == null
        ? 'original-gone'
        : getReasonNotToUndo(log, current, restored != null) ??
          (restored == null ? 'memo-left-as-it-is' : null);

    if (current == null || restored == null || undoFailure != null) {
      // One transaction that YNAB does not know would stop the whole request
      memoLogsThatFailed.push({
        error: new Error(LEFT_AS_IT_IS_MESSAGE),
        label: log.label,
        newTransactionDetail: null,
        previousTransactionDetail: writtenDetail,
        transactionID,
        transactionUpdatesApplied: null,
        undoFailure: undoFailure ?? 'nothing-changed',
        updateMethod: 'update',
        updateSucceeded: false,
      });
      continue;
    }

    const saveTransaction: SaveTransactionWithIdOrImportId = {
      id: transactionID,
    };
    // Null clears the memo. The type of the library does not know that
    Object.assign(saveTransaction, {memo: restored.memo});

    saveTransactionsWithUpdateLogInProgress.push({
      saveTransaction,
      updateLogInProgress: {
        label: log.label,
        previousTransactionDetail: {...writtenDetail, memo: current.memo},
        transactionID,
        transactionUpdatesApplied: saveTransaction,
        updateMethod: 'update',
      },
    });
  }

  console.debug(
    `Executing transaction updates that don't require deleting and recreating...`,
  );

  let finalizedUndoUpdateLogsFromUpdates: UpdateLogEntryV1[] = [];
  if (saveTransactionsWithUpdateLogInProgress.length > 0) {
    try {
      finalizedUndoUpdateLogsFromUpdates =
        await executeTransactionUpdatesAndUpdateUpdateLogs({
          budgetID,
          saveTransactionsWithUpdateLogInProgress,
          ynabAPI,
        });
    } catch (error) {
      if (splitLogsToUndo.length === 0 || !isRefusedForThisTransaction(error)) {
        throw error;
      }
      // YNAB refused the memos, and nothing was changed. The splits can still be undone
      memoLogsThatFailed.push(
        ...saveTransactionsWithUpdateLogInProgress.map(
          ({updateLogInProgress}) => ({
            ...updateLogInProgress,
            error: error as Error,
            newTransactionDetail: null,
            undoFailure: 'nothing-changed' as const,
            updateSucceeded: false,
          }),
        ),
      );
    }
  }

  const undoLogsFromDeleteAndRecreateActions: UpdateLogEntryV1[] = [];
  let requestsLeft =
    remainingServerRequestsAtStart == null
      ? null
      : remainingServerRequestsAtStart - requestsForMemos - 1 - extraRequests;
  let stoppedEarlyReason: string | null = null;

  const getEarlierAttempts = (log: UpdateLogEntryV1) =>
    earlierUndoLogs.filter(
      (l) => l.previousTransactionDetail.id === log.transactionID,
    );

  // What failed before goes last, so that it cannot keep the others from being undone
  const splitLogsInOrder = [
    ...splitLogsToUndo.filter((log) => getEarlierAttempts(log).length === 0),
    ...splitLogsToUndo.filter((log) => getEarlierAttempts(log).length > 0),
  ];

  // One at a time: YNAB's server has answered with errors when they were sent all at once.
  // What is not reached here can still be undone later (see getLogsLeftToUndo).
  for (const log of splitLogsInOrder) {
    if (requestsLeft != null && requestsLeft < REQUESTS_PER_SPLIT_UNDO) {
      stoppedEarlyReason =
        'The limit of requests to YNAB is used up. Press Undo again in an hour for the rest.';
      break;
    }

    const {shouldContinue, undoLog} = await undoSyncStepViaDeleteAndRecreate({
      allLogs: [...allLogsBefore, ...undoLogsFromDeleteAndRecreateActions],
      budgetID,
      budgetSnapshot,
      earlierAttempts: getEarlierAttempts(log),
      log,
      ynabAPI,
    });
    undoLogsFromDeleteAndRecreateActions.push(undoLog);
    if (requestsLeft != null) {
      requestsLeft -= REQUESTS_PER_SPLIT_UNDO;
    }

    if (!shouldContinue) {
      stoppedEarlyReason =
        'The undo stopped after an error. Press Undo again for the rest.';
      break;
    }
  }

  const undoUpdateLogsCombined = [
    ...finalizedUndoUpdateLogsFromUpdates,
    ...memoLogsThatFailed,
    ...undoLogsFromDeleteAndRecreateActions,
  ];

  console.log('undoUpdateLogsCombined', undoUpdateLogsCombined);

  return {
    _updateLogVersion: CURRENT_UPDATE_LOG_VERSION,
    accountID,
    budgetID,
    logs: undoUpdateLogsCombined,
    revertSourceInfo: {
      timestamp: updateLogChunk.timestamp,
      updateID: updateLogChunk.updateID,
    },
    ...(stoppedEarlyReason != null ? {stoppedEarlyReason} : {}),
    timestamp: Date.now(),
    type: 'undo-sync',
    updateID: uuidv4(),
  };
}
