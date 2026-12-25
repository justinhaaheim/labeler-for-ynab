import type {StandardTransactionTypeWithLabelElements} from '../LabelTypes';
import type {LabelSyncFilterConfig} from '../matchLabels';
import type {UpdateLogChunkV1} from '../Sync';
import type {API, TransactionDetail} from 'ynab';

import {matchLabels} from '../matchLabels';
import {syncLabelsToYnab} from '../Sync';
import {FAKE_ACCOUNT_ID, FAKE_BUDGET_ID} from './fakeYnab';

export const FILTER_NOTHING: LabelSyncFilterConfig = {
  omitAlreadyApproved: false,
  omitAlreadyCategorized: false,
  omitNonemptyMemo: false,
  omitReconciled: false,
  omitSuspectedAlreadyLabeled: false,
};

export function makeLabel(
  overrides: Partial<StandardTransactionTypeWithLabelElements> = {},
): StandardTransactionTypeWithLabelElements {
  return {
    amount: -25,
    date: '2020-03-10',
    id: 'order-1',
    memo: [{flexShrink: 1, onOverflow: 'truncate', value: 'Garden hose'}],
    payee: 'Amazon',
    ...overrides,
  };
}

/** A label that also splits its transaction */
export function makeSplitLabel(
  overrides: Partial<StandardTransactionTypeWithLabelElements> = {},
): StandardTransactionTypeWithLabelElements {
  return makeLabel({
    subTransactions: [
      {amount: -15000, memo: 'Groceries'},
      {amount: -10000, memo: 'Household'},
    ],
    ...overrides,
  });
}

/** Read the transactions through the real YNAB library, as the page does */
export async function fetchTransactions(
  ynabAPI: API,
): Promise<TransactionDetail[]> {
  const response = await ynabAPI.transactions.getTransactionsByAccount(
    FAKE_BUDGET_ID,
    FAKE_ACCOUNT_ID,
  );
  return response.data.transactions;
}

/** Read the transactions, match the labels, and write them: what the page does */
export async function fetchMatchAndSync(
  ynabAPI: API,
  labels: StandardTransactionTypeWithLabelElements[],
): Promise<UpdateLogChunkV1> {
  const result = await syncLabelsToYnab({
    accountID: FAKE_ACCOUNT_ID,
    budgetID: FAKE_BUDGET_ID,
    finalizedMatches: matchLabels({
      filterConfig: FILTER_NOTHING,
      labels,
      prefix: '',
      transactions: await fetchTransactions(ynabAPI),
      useOldRules: false,
    }),
    ynabAPI,
  });
  if (result.type !== 'synced') {
    throw new Error('The sync wrote nothing');
  }
  return result.updateLogs;
}
