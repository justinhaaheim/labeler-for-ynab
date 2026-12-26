import type {UpdateLogChunkV1} from './Sync';
import type {FakeRequest} from './testUtils/fakeYnab';

import {API} from 'ynab';

import {matchLabels} from './matchLabels';
import {syncLabelsToYnab, undoSyncLabelsToYnab} from './Sync';
import {installFakeYnab, makeFakeTransaction} from './testUtils/fakeYnab';
import {
  fetchMatchAndSync,
  fetchTransactions,
  FILTER_NOTHING,
  makeLabel,
  makeSplitLabel,
} from './testUtils/labelTestUtils';
import {getUndoableUpdateIDs, getUpdateMessages} from './UndoState';

const ynabAPI = new API('not-a-real-token');

/** Undo one of the updates, the way the page does. The last one by default. */
async function undo(
  updates: UpdateLogChunkV1[],
  updateLogChunk = updates[updates.length - 1],
): Promise<UpdateLogChunkV1> {
  if (updateLogChunk == null) {
    throw new Error('There is no update to undo');
  }
  return await undoSyncLabelsToYnab({
    allUpdateLogChunks: updates,
    updateLogChunk,
    ynabAPI,
  });
}

/**
 * Sync, undo, and compare with the start. This is the most important property
 * of the app: whatever a sync writes to a budget, an undo takes back.
 */
describe('sync and undo', () => {
  it('writes the label into the memo and takes it out again', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);
    const before = structuredClone(ynab.getTransactions());

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
    expect(ynab.getTransactions()[0]?.memo).toBe('my own note ✳️ Garden hose');

    await undo([syncLog]);
    expect(ynab.getTransactions()).toEqual(before);
  });

  it('restores an empty memo', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: ''})]);
    const before = structuredClone(ynab.getTransactions());

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
    await undo([syncLog]);

    expect(ynab.getTransactions()).toEqual(before);
  });

  it('takes the label out again when there was no memo at all', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: null})]);
    const before = structuredClone(ynab.getTransactions());

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
    expect(ynab.getTransactions()[0]?.memo).toBe('✳️ Garden hose');

    await undo([syncLog]);
    expect(ynab.getTransactions()).toEqual(before);
  });

  it('splits a transaction and joins it again', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    expect(
      ynab.getTransactions()[0]?.subtransactions.map((line) => line.amount),
    ).toEqual([-15000, -10000]);

    await undo([syncLog]);
    const after = ynab.getTransactions();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      amount: -25000,
      date: '2020-03-10',
      memo: 'my own note',
      payee_name: 'Amazon',
      subtransactions: [],
    });
  });
});

describe('sync and undo of a split', () => {
  const lines = [
    {amount: -15000, memo: 'Groceries'},
    {amount: -10000, memo: 'Household'},
  ];

  it('restores the category that the transaction had', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({category_id: 'category-7'}),
    ]);

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    expect(ynab.getTransactions()[0]?.category_id).not.toBe('category-7');

    await undo([syncLog]);
    expect(ynab.getTransactions()).toMatchObject([
      {category_id: 'category-7', memo: null, subtransactions: []},
    ]);
  });

  it('restores only the memo of a split that was joined by hand', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    ynab.updateTransaction('t1', {
      category_id: 'category-8',
      subtransactions: [],
    });

    const undoLog = await undo([syncLog]);
    expect(undoLog.logs[0]).toMatchObject({
      transactionID: 't1',
      updateSucceeded: true,
    });
    expect(ynab.getTransactions()).toMatchObject([
      {
        category_id: 'category-8',
        id: 't1',
        import_id: 'YNAB:-25000:2020-03-10:1',
        memo: 'my own note',
      },
    ]);
  });

  it('leaves the category out when there was none', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({category_id: null})]);
    await undo([await fetchMatchAndSync(ynabAPI, [makeSplitLabel()])]);

    const create = ynab.requests.find(({method}) => method === 'POST');
    expect(create?.body?.transaction).not.toHaveProperty('category_id');
    expect(ynab.getTransactions()[0]?.category_id).toBeNull();
  });

  it('keeps what was changed in YNAB after the sync', async () => {
    const ynab = installFakeYnab([makeFakeTransaction()]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    ynab.updateTransaction('t1', {approved: true, flag_color: 'red'});

    await undo([syncLog]);
    expect(ynab.getTransactions()).toMatchObject([
      {approved: true, flag_color: 'red', subtransactions: []},
    ]);
  });

  it('can be undone, redone and undone again', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({category_id: 'category-7', memo: 'my own note'}),
    ]);
    const updates = [await fetchMatchAndSync(ynabAPI, [makeSplitLabel()])];

    updates.push(await undo(updates));
    updates.push(await undo(updates));
    expect(ynab.getTransactions()).toMatchObject([
      {memo: 'my own note ✳️ Garden hose', subtransactions: lines},
    ]);

    updates.push(await undo(updates));
    expect(ynab.getTransactions()).toMatchObject([
      {category_id: 'category-7', memo: 'my own note', subtransactions: []},
    ]);
  });
});

describe('two syncs that changed the same transaction', () => {
  it('can both be undone, the newest one first', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);
    const first = await fetchMatchAndSync(ynabAPI, [
      makeLabel({
        memo: [{flexShrink: 1, onOverflow: 'truncate', value: 'Lamp'}],
      }),
    ]);
    const second = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);

    // This replaces the transaction with a copy, which has another id
    const undoOfSecond = await undo([first, second]);
    expect(ynab.getTransactions()).toMatchObject([
      {
        id: 'created-1',
        memo: 'my own note ✳️ Lamp',
        subtransactions: [],
      },
    ]);

    await undo([first, second, undoOfSecond], first);
    expect(ynab.getTransactions()).toMatchObject([
      {id: 'created-1', memo: 'my own note', subtransactions: []},
    ]);
  });
});

/**
 * YNAB cannot join a split again, so the undo makes a copy and deletes the
 * original. Whatever fails, no transaction may get lost, and a second attempt
 * may not make a second copy.
 */
describe('undo of splits when something goes wrong', () => {
  const amounts = [-25000, -30000, -35000];
  const isCreate = ({method}: FakeRequest) => method === 'POST';
  const isDelete = ({method}: FakeRequest) => method === 'DELETE';
  const isReadOfOne = ({method, path}: FakeRequest) =>
    method === 'GET' && /\/transactions\/[^/]+$/.test(path);

  /** Three transactions, all split by one sync */
  async function setUpThreeSplits() {
    const ynab = installFakeYnab(
      amounts.map((amount, i) =>
        makeFakeTransaction({amount, id: `t${i + 1}`}),
      ),
    );
    const syncLog = await fetchMatchAndSync(
      ynabAPI,
      amounts.map((amount) =>
        makeSplitLabel({
          amount: amount / 1000,
          id: `order${amount}`,
          subTransactions: [
            {amount: amount + 5000, memo: 'Groceries'},
            {amount: -5000, memo: 'Household'},
          ],
        }),
      ),
    );
    const getAmounts = () =>
      ynab
        .getTransactions()
        .map((t) => t.amount)
        .sort((a, b) => b - a);
    const getSplitCount = () =>
      ynab.getTransactions().filter((t) => t.subtransactions.length > 0).length;

    expect(getSplitCount()).toBe(3);
    return {getAmounts, getSplitCount, syncLog, ynab};
  }

  const failures = [
    ['refused', 400],
    ['refused, limit used up', 429],
    ['error in the server', 500],
    ['no connection', 'network-error'],
  ] as const;

  describe.each([
    ['read', isReadOfOne],
    ['create', isCreate],
  ] as const)('the %s fails', (_step, isStep) => {
    it.each(failures)(
      'keeps every transaction, and a second try completes the undo: %s',
      async (_name, failure) => {
        const {getAmounts, getSplitCount, syncLog, ynab} =
          await setUpThreeSplits();

        ynab.config.failWith = (request) => (isStep(request) ? failure : null);
        const firstTry = await undo([syncLog]);
        expect(getAmounts()).toEqual(amounts);
        expect(getSplitCount()).toBe(3);
        expect(firstTry.logs.some((log) => log.updateSucceeded)).toBe(false);

        ynab.config.failWith = undefined;
        await undo([syncLog, firstTry], syncLog);
        expect(getAmounts()).toEqual(amounts);
        expect(getSplitCount()).toBe(0);
      },
    );
  });

  it.each([429, 500, 'network-error'] as const)(
    'stops after an error in the middle, and a second try does only the rest: %s',
    async (failure) => {
      const {getAmounts, getSplitCount, syncLog, ynab} =
        await setUpThreeSplits();

      // The number of requests left is not known, so the undo cannot plan for it
      ynab.config.rateLimitHeader = null;
      let createCount = 0;
      ynab.config.failWith = (request) =>
        isCreate(request) && ++createCount >= 2 ? failure : null;
      const firstTry = await undo([syncLog]);
      expect(firstTry.logs.map((log) => log.updateSucceeded)).toEqual([
        true,
        false,
      ]);
      expect(firstTry.stoppedEarlyReason).toContain('Press Undo again');
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(2);

      ynab.config.failWith = undefined;
      const secondTry = await undo([syncLog, firstTry], syncLog);
      expect(secondTry.logs.map((log) => log.updateSucceeded)).toEqual([
        true,
        true,
      ]);
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(0);
    },
  );

  it('goes on with the others when YNAB refuses one of them', async () => {
    const {getAmounts, getSplitCount, syncLog, ynab} = await setUpThreeSplits();
    ynab.config.failWith = ({body, method}) =>
      method === 'POST' && body?.transaction?.amount === -25000 ? 400 : null;

    const undoLog = await undo([syncLog]);
    expect(undoLog.logs.map((log) => log.updateSucceeded)).toEqual([
      false,
      true,
      true,
    ]);
    expect(undoLog.logs[0]?.undoFailure).toBe('nothing-changed');
    expect(getAmounts()).toEqual(amounts);
    expect(getSplitCount()).toBe(1);
  });

  it('does as many as the request limit allows, and the rest later', async () => {
    const {getAmounts, getSplitCount, syncLog, ynab} = await setUpThreeSplits();

    // 5 left: enough to read the account and undo one split (1 + 3), not two
    ynab.config.rateLimitHeader = '195/200';
    const firstTry = await undo([syncLog]);
    expect(firstTry.stoppedEarlyReason).toContain('in an hour');
    expect(getSplitCount()).toBe(2);

    ynab.config.rateLimitHeader = '1/200';
    await undo([syncLog, firstTry], syncLog);
    expect(getAmounts()).toEqual(amounts);
    expect(getSplitCount()).toBe(0);
  });

  it('gets to the others when one of them always fails', async () => {
    const {getAmounts, getSplitCount, syncLog, ynab} = await setUpThreeSplits();
    ynab.config.failWith = ({body, method}) =>
      method === 'POST' && body?.transaction?.amount === -25000 ? 500 : null;

    const firstTry = await undo([syncLog]);
    expect(getSplitCount()).toBe(3);

    await undo([syncLog, firstTry], syncLog);
    expect(getAmounts()).toEqual(amounts);
    expect(getSplitCount()).toBe(1);
  });

  it('can complete the undo of an undo as well', async () => {
    const {getAmounts, getSplitCount, syncLog, ynab} = await setUpThreeSplits();
    const undoLog = await undo([syncLog]);
    expect(getSplitCount()).toBe(0);

    let deleteCount = 0;
    ynab.config.failWith = (request) =>
      isDelete(request) && ++deleteCount === 2 ? 500 : null;
    const redoLog = await undo([syncLog, undoLog]);
    expect(getAmounts()).toHaveLength(4);

    ynab.config.failWith = undefined;
    const updates = [syncLog, undoLog, redoLog];
    expect(Array.from(getUndoableUpdateIDs(updates))).toEqual([
      undoLog.updateID,
    ]);
    await undo(updates, undoLog);
    expect(getAmounts()).toEqual(amounts);
    expect(getSplitCount()).toBe(3);
  });

  it('does not take another purchase for the copy', async () => {
    const {getSplitCount, syncLog, ynab} = await setUpThreeSplits();
    // The same amount at the same shop on the same day, entered by hand
    const {data} = await ynabAPI.transactions.createTransaction('budget-1', {
      transaction: {
        account_id: 'account-1',
        amount: -25000,
        date: '2020-03-10',
        payee_id: 'payee-1',
      },
    });

    // This create gets an error and makes no copy
    ynab.config.failWith = (request) => (isCreate(request) ? 500 : null);
    const firstTry = await undo([syncLog]);
    ynab.config.failWith = undefined;

    const secondTry = await undo([syncLog, firstTry], syncLog);
    expect(secondTry.logs.every((log) => log.updateSucceeded)).toBe(true);
    expect(getSplitCount()).toBe(0);
    expect(ynab.getTransactions().map((t) => t.id)).toContain(
      data.transaction?.id,
    );
    expect(ynab.getTransactions()).toHaveLength(4);
  });

  describe('the answer to the create is lost', () => {
    async function setUpLostAnswer() {
      const setup = await setUpThreeSplits();
      setup.ynab.config.failWith = (request) =>
        isCreate(request) ? 'answer-lost' : null;
      const firstTry = await undo([setup.syncLog]);
      setup.ynab.config.failWith = undefined;

      // The copy of the first one was made, and nothing was deleted
      expect(firstTry.logs).toHaveLength(1);
      expect(firstTry.logs[0]?.undoFailure).toBe('copy-may-exist');
      expect(setup.getAmounts()).toEqual([-25000, ...amounts]);
      return {...setup, firstTry};
    }

    it('makes no second copy while the first one is there', async () => {
      const {firstTry, getAmounts, getSplitCount, syncLog} =
        await setUpLostAnswer();

      const secondTry = await undo([syncLog, firstTry], syncLog);
      // The one that failed before comes last
      expect(secondTry.logs.map((log) => log.undoFailure)).toEqual([
        undefined,
        undefined,
        'copy-may-exist',
      ]);
      expect(getAmounts()).toEqual([-25000, ...amounts]);
      expect(getSplitCount()).toBe(1);
    });

    it('remembers it when the second try cannot even read', async () => {
      const {firstTry, getAmounts, syncLog, ynab} = await setUpLostAnswer();
      ynab.config.failWith = ({method, path}) =>
        method === 'GET' && path.endsWith('/t1') ? 400 : null;
      const secondTry = await undo([syncLog, firstTry], syncLog);
      ynab.config.failWith = undefined;
      expect(secondTry.logs[2]?.undoFailure).toBe('copy-may-exist');

      await undo([syncLog, firstTry, secondTry], syncLog);
      expect(getAmounts()).toEqual([-25000, ...amounts]);
    });

    it('completes the undo when the copy was deleted by hand', async () => {
      const {firstTry, getAmounts, getSplitCount, syncLog, ynab} =
        await setUpLostAnswer();
      ynab.updateTransaction('created-1', {deleted: true});

      await undo([syncLog, firstTry], syncLog);
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(0);
    });

    it('finds the first copy also after the memo of the split was changed', async () => {
      const {firstTry, getAmounts, syncLog, ynab} = await setUpLostAnswer();
      ynab.updateTransaction('t1', {memo: 'a gift ✳️ Garden hose'});

      const secondTry = await undo([syncLog, firstTry], syncLog);
      expect(secondTry.logs[2]?.undoFailure).toBe('copy-may-exist');
      expect(getAmounts()).toEqual([-25000, ...amounts]);
    });

    it('is done when the split was deleted by hand', async () => {
      const {firstTry, getAmounts, getSplitCount, syncLog, ynab} =
        await setUpLostAnswer();
      ynab.updateTransaction('t1', {deleted: true});

      const secondTry = await undo([syncLog, firstTry], syncLog);
      expect(secondTry.logs[2]?.undoFailure).toBe('original-gone');
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(0);
      await expect(
        undo([syncLog, firstTry, secondTry], syncLog),
      ).rejects.toThrow('nothing left to undo');
    });
  });

  describe('the delete fails', () => {
    async function setUpFailedDelete() {
      const setup = await setUpThreeSplits();
      setup.ynab.config.failWith = (request) =>
        isDelete(request) ? 500 : null;
      const firstTry = await undo([setup.syncLog]);
      setup.ynab.config.failWith = undefined;

      expect(firstTry.logs).toHaveLength(1);
      expect(firstTry.logs[0]).toMatchObject({
        previousTransactionDetail: {id: 't1'},
        transactionID: 'created-1',
        undoFailure: 'original-not-deleted',
        updateSucceeded: false,
      });
      expect(setup.getAmounts()).toEqual([-25000, ...amounts]);
      return {...setup, firstTry};
    }

    it('deletes only the split on a second try', async () => {
      const {firstTry, getAmounts, getSplitCount, syncLog} =
        await setUpFailedDelete();
      await undo([syncLog, firstTry], syncLog);
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(0);
    });

    it('makes a new copy when the first one was deleted by hand', async () => {
      const {firstTry, getAmounts, getSplitCount, syncLog, ynab} =
        await setUpFailedDelete();
      ynab.updateTransaction('created-1', {deleted: true});

      await undo([syncLog, firstTry], syncLog);
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(0);
    });

    it('is fine with a split that somebody else deleted meanwhile', async () => {
      const {firstTry, getAmounts, getSplitCount, syncLog, ynab} =
        await setUpFailedDelete();
      ynab.updateTransaction('t1', {deleted: true});

      const secondTry = await undo([syncLog, firstTry], syncLog);
      expect(secondTry.logs.every((log) => log.updateSucceeded)).toBe(true);
      expect(getAmounts()).toEqual(amounts);
      expect(getSplitCount()).toBe(0);
    });
  });
});

describe('undo when the number of requests left at YNAB is not known', () => {
  const failures = {
    'YNAB does not send the number': {rateLimitHeader: null},
    'YNAB sends something else': {rateLimitHeader: 'unlimited'},
    'the request for it fails': {
      failWith: ({path}: {path: string}) => (path === '/user' ? 500 : null),
    },
  };

  it.each(Object.entries(failures))(
    'takes the labels out all the same: %s',
    async (_name, config) => {
      const ynab = installFakeYnab([makeFakeTransaction()], config);
      const before = structuredClone(ynab.getTransactions());

      const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
      const undoLog = await undo([syncLog]);

      expect(undoLog.logs.map((log) => log.updateSucceeded)).toEqual([true]);
      expect(ynab.getTransactions()).toEqual(before);
    },
  );
});

describe('undo when too few requests are left at YNAB', () => {
  it('says so and changes nothing', async () => {
    const ynab = installFakeYnab([makeFakeTransaction()]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
    const afterSync = structuredClone(ynab.getTransactions());

    ynab.config.rateLimitHeader = '200/200';
    await expect(undo([syncLog])).rejects.toThrow('Try again in an hour');
    expect(ynab.getTransactions()).toEqual(afterSync);
  });
});

describe('a file with an order whose transaction is already split', () => {
  it('leaves that transaction alone and labels the others', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({id: 't1'}),
      makeFakeTransaction({amount: -30000, id: 't2'}),
    ]);
    await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    const splitBefore = structuredClone(ynab.getTransactions()[0]);

    const syncLog = await fetchMatchAndSync(ynabAPI, [
      makeSplitLabel(),
      makeLabel({amount: -30, id: 'order-2'}),
    ]);

    expect(syncLog.logs.map((log) => log.transactionID)).toEqual(['t2']);
    expect(ynab.getTransactions()[0]).toEqual(splitBefore);
    expect(ynab.getTransactions()[1]?.memo).toBe('✳️ Garden hose');
  });
});

describe('the request limit during an undo', () => {
  it('counts the transactions that have to be looked up one by one', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({amount: -30000, id: 'gone-1'}),
      makeFakeTransaction({amount: -35000, id: 'gone-2'}),
      makeFakeTransaction({id: 'split'}),
    ]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [
      makeLabel({amount: -30, id: 'order-1'}),
      makeLabel({amount: -35, id: 'order-2'}),
      makeSplitLabel(),
    ]);
    ynab.updateTransaction('gone-1', {deleted: true});
    ynab.updateTransaction('gone-2', {deleted: true});

    // 1 to read the account, 2 to look for the others, 1 for memos: 2 are left,
    // and a split needs 3
    ynab.config.rateLimitHeader = '194/200';
    const undoLog = await undo([syncLog]);
    expect(undoLog.stoppedEarlyReason).toContain('in an hour');
    expect(ynab.requests.some(({method}) => method === 'POST')).toBe(false);
  });
});

describe('changes in YNAB after the page read the transactions', () => {
  it.each([
    ['the memo', {memo: 'written on the phone'}],
    ['approved', {approved: true}],
    ['the category', {category_id: 'category-8'}],
    ['the amount', {amount: -26000}],
    ['deleted', {deleted: true}],
  ])('stop a sync before it writes anything: %s', async (_name, changes) => {
    const ynab = installFakeYnab([
      makeFakeTransaction(),
      makeFakeTransaction({amount: -30000, id: 't2'}),
    ]);
    const finalizedMatches = matchLabels({
      filterConfig: FILTER_NOTHING,
      labels: [makeLabel(), makeLabel({amount: -30, id: 'order-2'})],
      prefix: '',
      transactions: await fetchTransactions(ynabAPI),
      useOldRules: false,
    });
    ynab.updateTransaction('t1', changes);
    const before = structuredClone(ynab.getTransactions());

    const config = {
      accountID: 'account-1',
      budgetID: 'budget-1',
      finalizedMatches,
      ynabAPI,
    };
    expect(await syncLabelsToYnab(config)).toEqual({
      changedCount: 1,
      type: 'changed-in-ynab',
    });
    expect(ynab.getTransactions()).toEqual(before);
    expect(ynab.requests.some(({method}) => method === 'PATCH')).toBe(false);
  });

  it.each([
    ['a memo', makeLabel()],
    ['a split', makeSplitLabel()],
  ])('are kept by an undo: words added to %s', async (_name, label) => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [label]);
    ynab.updateTransaction('t1', {
      memo: 'my own note ✳️ Garden hose, for the back yard',
    });

    const undoLog = await undo([syncLog]);
    expect(ynab.getTransactions()).toMatchObject([
      {memo: 'my own note , for the back yard', subtransactions: []},
    ]);

    // The undo of the undo puts back what was there
    await undo([syncLog, undoLog]);
    expect(ynab.getTransactions()[0]?.memo).toBe(
      'my own note ✳️ Garden hose, for the back yard',
    );
  });

  it('do not stop the undo of the other transactions', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({id: 't1'}),
      makeFakeTransaction({amount: -30000, id: 't2'}),
      makeFakeTransaction({amount: -35000, id: 't3'}),
    ]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [
      makeLabel({id: 'order-1'}),
      makeLabel({amount: -30, id: 'order-2'}),
      makeLabel({amount: -35, id: 'order-3'}),
    ]);
    ynab.updateTransaction('t1', {deleted: true});
    ynab.updateTransaction('t2', {memo: 'all new'});

    const undoLog = await undo([syncLog]);
    expect(
      undoLog.logs.map((log) => [log.transactionID, log.undoFailure]),
    ).toEqual([
      ['t3', undefined],
      ['t1', 'original-gone'],
      ['t2', 'memo-left-as-it-is'],
    ]);
    expect(ynab.getTransactions().map((t) => t.memo)).toEqual([
      'all new',
      null,
    ]);
    // Nothing is left to do for this sync
    expect(getUndoableUpdateIDs([syncLog, undoLog])).toEqual(
      new Set([undoLog.updateID]),
    );
  });
});

describe('a sync whose answer is lost', () => {
  const labels = [makeLabel(), makeSplitLabel({amount: -30, id: 'order-2'})];
  const isUpdate = ({method}: FakeRequest) => method === 'PATCH';
  const isListAfter = (ynab: {requests: FakeRequest[]}, request: FakeRequest) =>
    request.path.endsWith('/transactions') &&
    request.method === 'GET' &&
    ynab.requests.some(isUpdate);

  const setUp = () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({memo: 'my own note'}),
      makeFakeTransaction({amount: -30000, id: 't2'}),
    ]);
    return {before: structuredClone(ynab.getTransactions()), ynab};
  };

  it('is recorded by what is in YNAB, and can be undone', async () => {
    const {ynab} = setUp();
    ynab.config.failWith = (request) =>
      isUpdate(request) ? 'answer-lost' : null;
    const syncLog = await fetchMatchAndSync(ynabAPI, labels);
    ynab.config.failWith = undefined;

    expect(syncLog.logs.map((log) => log.updateSucceeded)).toEqual([
      true,
      true,
    ]);
    expect(syncLog.stoppedEarlyReason).toBeUndefined();

    await undo([syncLog]);
    expect(ynab.getTransactions().map((t) => t.memo)).toEqual([
      'my own note',
      null,
    ]);
    expect(
      ynab.getTransactions().every((t) => t.subtransactions.length === 0),
    ).toBe(true);
  });

  it('is an error when YNAB saved nothing', async () => {
    const {before, ynab} = setUp();
    ynab.config.failWith = (request) =>
      isUpdate(request) ? 'network-error' : null;
    await expect(fetchMatchAndSync(ynabAPI, labels)).rejects.toThrow();
    expect(ynab.getTransactions()).toEqual(before);
  });

  it.each(['answer-lost', 'network-error'] as const)(
    'can be undone when it is not known what was saved: %s',
    async (failure) => {
      const {ynab} = setUp();
      ynab.config.failWith = (request) =>
        isUpdate(request)
          ? failure
          : isListAfter(ynab, request)
          ? 'network-error'
          : null;
      const syncLog = await fetchMatchAndSync(ynabAPI, labels);
      ynab.config.failWith = undefined;

      expect(syncLog.logs.map((log) => log.updateSucceeded)).toEqual([
        false,
        false,
      ]);
      expect(syncLog.stoppedEarlyReason).toContain('not known');
      expect(getUndoableUpdateIDs([syncLog])).toEqual(
        new Set([syncLog.updateID]),
      );

      // Whether the labels were saved or not, the undo ends at the start
      await undo([syncLog]);
      const after = ynab.getTransactions();
      expect(after.map((t) => t.amount).sort()).toEqual([-25000, -30000]);
      expect(after.map((t) => t.memo)).toEqual(['my own note', null]);
      expect(after.every((t) => t.subtransactions.length === 0)).toBe(true);
    },
  );
});

describe('the undo of a sync that was not saved', () => {
  /** YNAB can neither be written to nor be read */
  async function setUpUnknownSync(memo: string | null, label = makeLabel()) {
    const ynab = installFakeYnab([makeFakeTransaction({memo})]);
    ynab.config.failWith = (request) =>
      request.method === 'PATCH' ||
      ynab.requests.some(({method}) => method === 'PATCH')
        ? 'network-error'
        : null;
    const syncLog = await fetchMatchAndSync(ynabAPI, [label]);
    ynab.config.failWith = undefined;
    expect(syncLog.logs[0]?.isOutcomeUnknown).toBe(true);
    return {syncLog, ynab};
  }

  it('leaves a split alone that the user has made since', async () => {
    const {syncLog, ynab} = await setUpUnknownSync(null, makeSplitLabel());
    ynab.updateTransaction('t1', {
      subtransactions: [-20000, -5000].map((amount, i) => ({
        amount,
        category_id: 'category-7',
        deleted: false,
        id: `line-${i}`,
        memo: null,
        payee_id: null,
        transaction_id: 't1',
      })),
    });
    const before = structuredClone(ynab.getTransactions());

    const undoLog = await undo([syncLog]);
    expect(ynab.getTransactions()).toEqual(before);
    expect(undoLog.logs[0]?.undoFailure).toBe('was-not-saved');
    expect(getUpdateMessages(undoLog, [syncLog, undoLog])[0]).toContain(
      'look in YNAB whether they are from the sync',
    );
  });

  it('leaves a memo alone that had the same words before', async () => {
    const memo = '✳️ Garden hose for the yard';
    const {syncLog, ynab} = await setUpUnknownSync(memo);
    await undo([syncLog]);
    expect(ynab.getTransactions()[0]?.memo).toBe(memo);
  });

  it('leaves the same words alone also when more were added', async () => {
    const {syncLog, ynab} = await setUpUnknownSync('✳️ Garden hose for Bo');
    const memo = '✳️ Garden hose for Bo and Al';
    ynab.updateTransaction('t1', {memo});
    await undo([syncLog]);
    expect(ynab.getTransactions()[0]?.memo).toBe(memo);
  });

  it('keeps warning about a copy that may exist', async () => {
    // The labels are saved, but neither that answer nor the read after it arrives
    const ynab = installFakeYnab([makeFakeTransaction()]);
    ynab.config.failWith = (request) =>
      request.method === 'PATCH'
        ? 'answer-lost'
        : ynab.requests.some(({method}) => method === 'PATCH')
        ? 'network-error'
        : null;
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    ynab.config.failWith = ({method}) =>
      method === 'POST' ? 'answer-lost' : null;
    const firstTry = await undo([syncLog]);
    ynab.config.failWith = undefined;
    ynab.updateTransaction('t1', {memo: null});

    const secondTry = await undo([syncLog, firstTry], syncLog);
    expect(ynab.getTransactions()).toHaveLength(2);
    expect(secondTry.logs[0]?.undoFailure).toBe('copy-may-exist');
    expect(getUndoableUpdateIDs([syncLog, firstTry, secondTry])).toEqual(
      new Set([syncLog.updateID]),
    );
  });

  it('leaves a split alone when the memo was changed since', async () => {
    const {syncLog, ynab} = await setUpUnknownSync(null, makeSplitLabel());
    ynab.updateTransaction('t1', {memo: 'written on the phone'});
    const undoLog = await undo([syncLog]);
    expect(undoLog.logs[0]?.undoFailure).toBe('memo-left-as-it-is');
    expect(ynab.requests.some(({method}) => method === 'POST')).toBe(false);
  });
});

it('records a label that YNAB has saved with a small difference', async () => {
  const ynab = installFakeYnab([
    makeFakeTransaction(),
    makeFakeTransaction({amount: -30000, id: 't2'}),
  ]);
  ynab.config.failWith = (request) => {
    if (request.method === 'PATCH') {
      return 'answer-lost';
    }
    if (ynab.requests.some(({method}) => method === 'PATCH')) {
      ynab.updateTransaction('t1', {memo: '✳️ Garden  hose'});
    }
    return null;
  };
  const syncLog = await fetchMatchAndSync(ynabAPI, [
    makeLabel(),
    makeLabel({amount: -30, id: 'order-2'}),
  ]);
  ynab.config.failWith = undefined;
  expect(
    syncLog.logs.map((log) => [log.updateSucceeded, log.isOutcomeUnknown]),
  ).toEqual([
    [false, true],
    [true, undefined],
  ]);
  expect(syncLog.stoppedEarlyReason).toContain('not known');
});

/** What happens in YNAB or on the page between a failed undo and the next try */
describe('something else happens before an undo is tried again', () => {
  const lamp = makeSplitLabel({
    id: 'order-2',
    memo: [{flexShrink: 1, onOverflow: 'truncate', value: 'Lamp'}],
  });

  async function setUpFailedUndo(
    method: 'DELETE' | 'POST',
    failure: number | 'answer-lost',
  ) {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    ynab.config.failWith = (request) =>
      request.method === method ? failure : null;
    const firstTry = await undo([syncLog]);
    ynab.config.failWith = undefined;
    expect(ynab.getTransactions().map((t) => t.id)).toEqual([
      't1',
      'created-1',
    ]);
    return {firstTry, syncLog, ynab};
  }

  it.each([
    ['DELETE', 500, 1],
    // Whether the copy is the copy is not certain, so nothing is deleted
    ['POST', 'answer-lost', 2],
  ] as const)(
    'another sync takes the copy, and is undone: %s %s',
    async (method, failure, expectedCount) => {
      const {firstTry, syncLog, ynab} = await setUpFailedUndo(method, failure);
      const otherSync = await fetchMatchAndSync(ynabAPI, [lamp, lamp]);
      expect(otherSync.logs.map((log) => log.transactionID)).toEqual([
        'created-1',
      ]);
      const otherUndo = await undo([syncLog, firstTry, otherSync]);

      const updates = [syncLog, firstTry, otherSync, otherUndo];
      const secondTry = await undo(updates, syncLog);
      expect(ynab.getTransactions()).toHaveLength(expectedCount);
      expect(secondTry.logs.every((log) => log.updateSucceeded)).toBe(
        expectedCount === 1,
      );
    },
  );

  it.each([
    ['the memo', {memo: 'a gift'}],
    ['a later day', {date: '2020-03-12'}],
    ['an earlier day', {date: '2020-03-02'}],
    ['a much earlier day', {date: '2019-12-20'}],
    ['the account', {account_id: 'account-2'}],
    ['the payee', {payee_id: 'payee-2', payee_name: 'Gifts'}],
  ])(
    'the copy that nobody confirmed is changed: %s',
    async (_name, changes) => {
      const {firstTry, syncLog, ynab} = await setUpFailedUndo(
        'POST',
        'answer-lost',
      );
      ynab.updateTransaction('created-1', changes);

      const secondTry = await undo([syncLog, firstTry], syncLog);
      expect(secondTry.logs[0]?.undoFailure).toBe('copy-may-exist');
      expect(ynab.getTransactions()).toHaveLength(2);
    },
  );

  it('a try that made no copy does not stop the later ones', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction(),
      // Another purchase of the same amount, entered by hand
      makeFakeTransaction({
        date: '2020-03-20',
        id: 'other',
        import_id: null,
        payee_id: 'payee-2',
      }),
    ]);
    const updates = [await fetchMatchAndSync(ynabAPI, [makeSplitLabel()])];
    const [syncLog] = updates;
    // The create gets an error, and then the split cannot be read
    ynab.config.failWith = ({method}) => (method === 'POST' ? 500 : null);
    updates.push(await undo(updates, syncLog));
    ynab.config.failWith = ({method, path}) =>
      method === 'GET' && path.endsWith('/t1') ? 500 : null;
    updates.push(await undo(updates, syncLog));
    ynab.config.failWith = undefined;

    const lastTry = await undo(updates, syncLog);
    expect(lastTry.logs[0]?.updateSucceeded).toBe(true);
    expect(ynab.getTransactions().map((t) => t.id)).toEqual([
      'other',
      'created-1',
    ]);
  });

  it('a part of the label was left in the memo: every try says so', async () => {
    const ynab = installFakeYnab([makeFakeTransaction()]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    ynab.updateTransaction('t1', {memo: '✳️ Garden ho'});
    ynab.config.failWith = ({method}) => (method === 'DELETE' ? 500 : null);
    const firstTry = await undo([syncLog]);
    // The copy cannot even be read
    ynab.config.failWith = ({path}) =>
      path.endsWith('/created-1') ? 500 : null;
    const failedTry = await undo([syncLog, firstTry], syncLog);
    ynab.config.failWith = undefined;
    const secondTry = await undo([syncLog, firstTry, failedTry], syncLog);
    expect(secondTry.logs[0]).toMatchObject({
      isLabelLeftInMemo: true,
      updateSucceeded: true,
    });
  });

  it('the split is changed: it is not deleted', async () => {
    const {firstTry, syncLog, ynab} = await setUpFailedUndo('DELETE', 500);
    const memo = 'my own note ✳️ Garden hose, with a warranty';
    ynab.updateTransaction('t1', {memo});

    const secondTry = await undo([syncLog, firstTry], syncLog);
    expect(secondTry.logs[0]?.undoFailure).toBe('original-changed');
    expect(ynab.getTransactions()[0]).toMatchObject({id: 't1', memo});

    // The page says to delete it by hand. Then the undo is complete
    ynab.updateTransaction('t1', {deleted: true});
    const thirdTry = await undo([syncLog, firstTry, secondTry], syncLog);
    expect(thirdTry.logs[0]?.updateSucceeded).toBe(true);
    expect(ynab.getTransactions().map((t) => t.id)).toEqual(['created-1']);
  });
});

describe('an undo that cannot do everything', () => {
  it('says when a part of the label stays in the memo of a split', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    ynab.updateTransaction('t1', {memo: 'my own note ✳️ Garden ho'});

    const undoLog = await undo([syncLog]);
    expect(ynab.getTransactions()).toMatchObject([
      {memo: 'my own note ✳️ Garden ho', subtransactions: []},
    ]);
    expect(getUpdateMessages(undoLog, [syncLog, undoLog])[0]).toContain(
      'the label in it',
    );
  });

  it('undoes the splits when YNAB refuses the memos', async () => {
    const ynab = installFakeYnab([
      makeFakeTransaction({amount: -30000, id: 'memo'}),
      makeFakeTransaction({id: 'split'}),
    ]);
    const syncLog = await fetchMatchAndSync(ynabAPI, [
      makeLabel({amount: -30, id: 'order-2'}),
      makeSplitLabel(),
    ]);
    ynab.config.failWith = ({method}) => (method === 'PATCH' ? 400 : null);
    const firstTry = await undo([syncLog]);
    expect(
      firstTry.logs.map((log) => [log.updateSucceeded, log.undoFailure]),
    ).toEqual([
      [false, 'nothing-changed'],
      [true, undefined],
    ]);

    // The memo is still there to be undone
    ynab.config.failWith = undefined;
    await undo([syncLog, firstTry], syncLog);
    expect(
      ynab.getTransactions().map((t) => [t.memo, t.subtransactions.length]),
    ).toEqual([
      [null, 0],
      [null, 0],
    ]);
  });
});
