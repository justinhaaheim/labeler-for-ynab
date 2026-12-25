import type {StandardTransactionTypeWithLabelElements} from './LabelTypes';
import type {
  LabelTransactionMatchFinalized,
  LabelTransactionMatchWithWarnings,
} from './Matching';
import type {TransactionDetail} from 'ynab';

import {
  isSuspectedAlreadyLabeled,
  renderFinalizedMatches,
} from './LabelElements';
import {
  getMatchCandidatesForLabel,
  isFromShopOfLabel,
  resolveBestMatchForLabels,
  resolveMatchesOldestLabelFirst,
} from './Matching';

export type LabelSyncFilterConfig = {
  omitAlreadyApproved: boolean;
  omitAlreadyCategorized: boolean;
  omitNonemptyMemo: boolean;
  omitReconciled: boolean;
  omitSuspectedAlreadyLabeled: boolean;
};

type MatchLabelsConfig = {
  filterConfig: LabelSyncFilterConfig;
  labels: StandardTransactionTypeWithLabelElements[];
  prefix: string;
  transactions: TransactionDetail[];
  /**
   * The rules from before December 2026: no check of the shop, the labels choose
   * in the order of the file, and transactions that are not eligible are left
   * out before the matching. To be removed once the new rules have proved
   * themselves.
   */
  useOldRules: boolean;
};

/** Why the user does not want a label on this transaction. Null when it can have one. */
function getReasonToSkip(
  t: TransactionDetail,
  filterConfig: LabelSyncFilterConfig,
): string | null {
  if (filterConfig.omitReconciled && t.cleared === 'reconciled') {
    return 'is reconciled';
  }
  if (filterConfig.omitAlreadyApproved && t.approved) {
    return 'is already approved';
  }
  if (
    filterConfig.omitSuspectedAlreadyLabeled &&
    isSuspectedAlreadyLabeled(t.memo ?? '')
  ) {
    return 'is already labeled';
  }
  if (filterConfig.omitAlreadyCategorized && t.category_id != null) {
    return 'is already categorized';
  }
  if (filterConfig.omitNonemptyMemo && (t.memo ?? '').trim().length > 0) {
    return 'already has a memo';
  }
  return null;
}

/** From labels and transactions to what a sync will write, with the reasons for what it leaves out */
export function matchLabels({
  filterConfig,
  labels,
  prefix,
  transactions,
  useOldRules,
}: MatchLabelsConfig): LabelTransactionMatchFinalized[] {
  // The new rules match against ALL transactions. Otherwise, the label of a
  // transaction that is not eligible goes to another one with the same amount.
  const transactionsToMatch = useOldRules
    ? transactions.filter((t) => getReasonToSkip(t, filterConfig) == null)
    : transactions;

  const matchCandidates = labels.map((label) => ({
    candidates: getMatchCandidatesForLabel(label, transactionsToMatch).filter(
      (t) => useOldRules || isFromShopOfLabel(label, t),
    ),
    label,
  }));

  const matches = useOldRules
    ? resolveBestMatchForLabels(matchCandidates)
    : resolveMatchesOldestLabelFirst(matchCandidates);

  const matchesWithWarnings = matches.map(
    (match, i): LabelTransactionMatchWithWarnings => {
      const {transactionMatch} = match;
      if (transactionMatch == null) {
        return {
          ...match,
          warnings: [{message: 'No matching transaction found.'}],
        };
      }

      const reasonToSkip = getReasonToSkip(transactionMatch, filterConfig);
      if (reasonToSkip != null) {
        return {
          ...match,
          skippedTransaction: transactionMatch,
          transactionMatch: null,
          warnings: [
            {message: `The matching transaction ${reasonToSkip}. Left out.`},
          ],
        };
      }

      const isAnotherOneAsGood = matchCandidates[i]?.candidates.some(
        (t) => t.id !== transactionMatch.id && t.date === transactionMatch.date,
      );
      return {
        ...match,
        warnings: isAnotherOneAsGood
          ? [
              {
                message:
                  'There is another transaction with this amount on the same day. Check that they are not swapped.',
              },
            ]
          : [],
      };
    },
  );

  return renderFinalizedMatches({
    finalizedMatches: matchesWithWarnings,
    prefix,
  });
}
