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
