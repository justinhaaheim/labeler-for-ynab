import {API} from 'ynab';

import {undoSyncLabelsToYnab} from './Sync';
import {installFakeYnab, makeFakeTransaction} from './testUtils/fakeYnab';
import {
  fetchMatchAndSync,
  makeLabel,
  makeSplitLabel,
} from './testUtils/labelTestUtils';

const ynabAPI = new API('not-a-real-token');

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

    await undoSyncLabelsToYnab({updateLogChunk: syncLog, ynabAPI});
    expect(ynab.getTransactions()).toEqual(before);
  });

  it('restores an empty memo', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: ''})]);
    const before = structuredClone(ynab.getTransactions());

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
    await undoSyncLabelsToYnab({updateLogChunk: syncLog, ynabAPI});

    expect(ynab.getTransactions()).toEqual(before);
  });

  it('takes the label out again when there was no memo at all', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: null})]);
    const before = structuredClone(ynab.getTransactions());

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeLabel()]);
    expect(ynab.getTransactions()[0]?.memo).toBe('✳️ Garden hose');

    await undoSyncLabelsToYnab({updateLogChunk: syncLog, ynabAPI});
    expect(ynab.getTransactions()).toEqual(before);
  });

  it('splits a transaction and joins it again', async () => {
    const ynab = installFakeYnab([makeFakeTransaction({memo: 'my own note'})]);

    const syncLog = await fetchMatchAndSync(ynabAPI, [makeSplitLabel()]);
    expect(
      ynab.getTransactions()[0]?.subtransactions.map((line) => line.amount),
    ).toEqual([-15000, -10000]);

    await undoSyncLabelsToYnab({updateLogChunk: syncLog, ynabAPI});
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
      const undoLog = await undoSyncLabelsToYnab({
        updateLogChunk: syncLog,
        ynabAPI,
      });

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
    await expect(
      undoSyncLabelsToYnab({updateLogChunk: syncLog, ynabAPI}),
    ).rejects.toThrow('Try again in an hour');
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
