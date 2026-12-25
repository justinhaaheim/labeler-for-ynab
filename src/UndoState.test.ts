import type {UpdateLogChunkV1, UpdateLogEntryV1} from './Sync';
import type {TransactionDetail} from 'ynab';

import {getUndoableUpdateIDs, getUpdateMessages} from './UndoState';

const transaction: TransactionDetail = {
  account_id: 'account-1',
  account_name: 'Test Card',
  amount: -25000,
  approved: false,
  cleared: 'cleared',
  date: '2020-03-10',
  deleted: false,
  id: 't1',
  payee_name: 'Target',
  subtransactions: [],
};

function makeEntry(
  id: string,
  overrides: Partial<UpdateLogEntryV1> = {},
): UpdateLogEntryV1 {
  return {
    label: null,
    newTransactionDetail: {...transaction, id},
    previousTransactionDetail: {...transaction, id},
    transactionID: id,
    transactionUpdatesApplied: {id, memo: 'x'},
    updateMethod: 'update',
    updateSucceeded: true,
    ...overrides,
  };
}

function makeUpdate(
  updateID: string,
  logs: UpdateLogEntryV1[],
  undoOf?: string,
): UpdateLogChunkV1 {
  return {
    _updateLogVersion: 2,
    accountID: 'account-1',
    budgetID: 'budget-1',
    logs,
    ...(undoOf != null
      ? {revertSourceInfo: {timestamp: 0, updateID: undoOf}}
      : {}),
    timestamp: 0,
    type: undoOf != null ? 'undo-sync' : 'sync',
    updateID,
  };
}

const getUndoable = (updates: UpdateLogChunkV1[]) =>
  Array.from(getUndoableUpdateIDs(updates)).sort();

describe('which updates offer Undo', () => {
  const syncA = makeUpdate('A', [makeEntry('t1'), makeEntry('t2')]);
  const syncB = makeUpdate('B', [makeEntry('t3')]);
  const undoB = makeUpdate('undo-B', [makeEntry('t3')], 'B');
  const undoA = makeUpdate('undo-A', [makeEntry('t1'), makeEntry('t2')], 'A');

  it('offers it on the newest sync only', () => {
    expect(getUndoable([])).toEqual([]);
    expect(getUndoable([syncA])).toEqual(['A']);
    expect(getUndoable([syncA, syncB])).toEqual(['B']);
  });

  it('offers it on the first sync once the second one is undone', () => {
    // The undo itself can be undone too, which writes the labels again
    expect(getUndoable([syncA, syncB, undoB])).toEqual(['A', 'undo-B']);
    expect(getUndoable([syncA, syncB, undoB, undoA])).toEqual(['undo-A']);
  });

  it('treats the undo of an undo like a sync', () => {
    const redoB = makeUpdate('redo-B', [makeEntry('t3')], 'undo-B');
    expect(getUndoable([syncA, syncB, undoB, redoB])).toEqual(['redo-B']);
  });

  it('offers only the button that completes an undo that stopped halfway', () => {
    const partly = makeUpdate(
      'undo-A',
      [makeEntry('t1'), makeEntry('t2', {updateSucceeded: false})],
      'A',
    );
    expect(getUndoable([syncA, partly])).toEqual(['A']);

    const redoOfHalf = makeUpdate('redo-A', [makeEntry('t1')], 'undo-A');
    expect(getUndoable([syncA, undoA, redoOfHalf])).toEqual(['undo-A']);

    // Something newer goes first again
    expect(getUndoable([syncA, partly, syncB])).toEqual(['B']);
  });

  it('offers a failed undo of an undo again', () => {
    const failedRedo = makeUpdate(
      'redo-A',
      [makeEntry('t1', {updateSucceeded: false})],
      'undo-A',
    );
    expect(getUndoable([syncA, undoA, failedRedo])).toEqual(['undo-A']);
  });

  it('does not offer it for an update in which nothing succeeded', () => {
    const failed = makeUpdate(
      'undo-A',
      [makeEntry('t1', {updateSucceeded: false})],
      'A',
    );
    expect(getUndoable([syncA, failed])).toEqual(['A']);
  });

  it('counts a transaction that is no longer in YNAB as settled', () => {
    const gone = makeUpdate(
      'undo-B',
      [
        makeEntry('t3', {
          undoFailure: 'original-gone',
          updateSucceeded: false,
        }),
      ],
      'B',
    );
    expect(getUndoable([syncA, syncB, gone])).toEqual(['A']);
  });
});

describe('what the list of updates says', () => {
  const sync = makeUpdate('A', [makeEntry('t1')]);
  const failedUndo: UpdateLogChunkV1 = {
    ...makeUpdate(
      'undo-1',
      [
        makeEntry('t1', {
          undoFailure: 'original-not-deleted',
          updateSucceeded: false,
        }),
      ],
      'A',
    ),
    stoppedEarlyReason: 'The undo stopped.',
  };

  it('names the transaction and says what to do', () => {
    expect(getUpdateMessages(sync, [sync, failedUndo])).toEqual([]);
    expect(getUpdateMessages(failedUndo, [sync, failedUndo])).toEqual([
      expect.stringMatching(/^2020-03-10, Target, -\$25\.00: .* twice now/),
      'The undo stopped.',
    ]);
  });

  it('stops asking for a new try once there was one', () => {
    const secondTry = makeUpdate('undo-2', [makeEntry('t1')], 'A');
    expect(
      getUpdateMessages(failedUndo, [sync, failedUndo, secondTry]),
    ).toEqual([]);
  });

  it('keeps the message while a later try did not get to that transaction', () => {
    const tryOfAnother = makeUpdate(
      'undo-2',
      [makeEntry('t2', {updateSucceeded: false})],
      'A',
    );
    expect(
      getUpdateMessages(failedUndo, [sync, failedUndo, tryOfAnother]),
    ).toEqual([expect.stringContaining('twice now')]);
  });
});
