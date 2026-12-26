import type {StandardTransactionTypeWithLabelElements} from './LabelTypes';
import type {
  LabelTransactionMatchFinalized,
  LabelTransactionMatchWithWarnings,
  LabelWarning,
} from './Matching';
import type {TransactionDetail} from 'ynab';

import {
  isSuspectedAlreadyLabeled,
  renderFinalizedMatches,
} from './LabelElements';
import {
  getMatchCandidatesForLabel,
  hasFixedShop,
  isFromShopOfLabel,
  isUsualDelay,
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

  const matchCandidates = labels.map((label) => {
    const allCandidates = getMatchCandidatesForLabel(
      label,
      transactionsToMatch,
    );
    const candidatesOfShop = allCandidates.filter((t) =>
      isFromShopOfLabel(label, t),
    );
    const isAnyShopAllowed =
      useOldRules || (!hasFixedShop(label) && candidatesOfShop.length === 0);
    return {
      candidates: isAnyShopAllowed ? allCandidates : candidatesOfShop,
      label,
      otherShopCandidate: isAnyShopAllowed ? null : allCandidates[0] ?? null,
    };
  });

  const matches = useOldRules
    ? resolveBestMatchForLabels(matchCandidates)
    : resolveMatchesOldestLabelFirst(matchCandidates);

  const matchedTransactionIDs = new Set(
    matches.flatMap((m) => m.transactionMatch?.id ?? []),
  );

  const matchesWithWarnings = matches.map(
    (match, i): LabelTransactionMatchWithWarnings => {
      const {transactionMatch} = match;
      const candidates = matchCandidates[i]?.candidates ?? [];
      if (transactionMatch == null) {
        const other =
          candidates.length === 0
            ? matchCandidates[i]?.otherShopCandidate
            : null;
        return {
          ...match,
          warnings: [
            {
              message:
                other == null
                  ? 'No matching transaction found.'
                  : `No matching transaction found. There is one with this amount, but it is not from ${
                      match.label.payee
                    }: ${other.payee_name ?? 'no payee'}, ${other.date}.`,
            },
          ],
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

      const warnings: LabelWarning[] = [];
      const others = candidates.filter((t) => t.id !== transactionMatch.id);
      if (others.some((t) => t.date === transactionMatch.date)) {
        warnings.push({
          message:
            'There is another transaction with this amount on the same day. Check that they are not swapped.',
        });
      } else if (
        others.some(
          (t) =>
            isUsualDelay(match.label.date, t.date) &&
            !matchedTransactionIDs.has(t.id),
        )
      ) {
        warnings.push({
          message:
            'There is another transaction with this amount a few days apart, and it has no label. Check that this is the right one of the two.',
        });
      } else if (
        matches.some(
          (m) =>
            m !== match &&
            m.transactionMatch != null &&
            m.label.payee === match.label.payee &&
            m.label.amount === match.label.amount &&
            m.label.date === match.label.date,
        )
      ) {
        warnings.push({
          message:
            'There is another label with this date and amount. Check that they are not swapped.',
        });
      }
      if (
        matches.some(
          (m, k) =>
            m.transactionMatch == null &&
            matchCandidates[k]?.candidates.some(
              (t) => t.id === transactionMatch.id,
            ),
        )
      ) {
        warnings.push({
          message:
            'Another label with this amount has no transaction. Check that this is the right one of the two.',
        });
      }
      return {...match, warnings};
    },
  );

  return renderFinalizedMatches({
    finalizedMatches: matchesWithWarnings,
    prefix,
  });
}
