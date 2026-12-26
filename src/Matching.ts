import type {StandardTransactionTypeWithLabelElements} from './LabelTypes';
import type {TransactionDetail} from 'ynab';

import * as ynab from 'ynab';

import isNonNullable from './isNonNullable';
import {AMAZON_PAYEE_NAME, TARGET_PAYEE_NAME} from './LabelTypes';

export type MatchCandidate = {
  // MatchCandidates should not have dateDiff in their type as it's only needed internally for the initial matching
  candidates: TransactionDetail[];
  label: StandardTransactionTypeWithLabelElements;
};

export type LabelTransactionMatch = {
  label: StandardTransactionTypeWithLabelElements;
  transactionMatch: TransactionDetail | null;
};

export interface LabelWarning {
  // _type: string;
  message: string;
}

export type LabelTransactionMatchWithWarnings = LabelTransactionMatch & {
  skippedTransaction?: TransactionDetail | null;
  warnings: LabelWarning[];
};

export type LabelTransactionMatchFinalized = {
  label: StandardTransactionTypeWithLabelElements;
  newMemo: string;
  /** The transaction that the label belongs to, when nothing is written to it. The warnings say why. */
  skippedTransaction: TransactionDetail | null;
  transactionMatch: TransactionDetail | null;
  warnings: LabelWarning[];
};

type TransactionDetailWithDateDiff = TransactionDetail & {
  dateDiff: number;
};

const DAY_IN_MS = 24 * 60 * 60 * 1000;
export const MAXIMUM_MATCH_DISTANCE_MS = 10 * DAY_IN_MS;

/**
 * How a shop shows up in YNAB: as the payee, or in the text from the bank.
 * Labels from other files have no fixed shop, so they are not in here.
 */
const SHOP_NAME_PATTERNS: Partial<Record<string, RegExp>> = {
  [AMAZON_PAYEE_NAME]:
    /amazon|amzn|audible|kindle|prime video|whole ?f(oo)?ds/i,
  [TARGET_PAYEE_NAME]: /target/i,
};

export function isFromShopOfLabel(
  label: StandardTransactionTypeWithLabelElements,
  transaction: TransactionDetail,
): boolean {
  const pattern = SHOP_NAME_PATTERNS[label.payee];
  const payee = label.payee.trim().toLowerCase();
  return [
    transaction.payee_name,
    transaction.import_payee_name,
    transaction.import_payee_name_original,
  ].some(
    (name) =>
      name != null &&
      (pattern != null
        ? pattern.test(name)
        : payee.length > 0 && name.toLowerCase().includes(payee)),
  );
}

/** Labels from files of a shop have to stay with that shop. Others only prefer their payee. */
export function hasFixedShop(
  label: StandardTransactionTypeWithLabelElements,
): boolean {
  return SHOP_NAME_PATTERNS[label.payee] != null;
}

function getDaysAfter(date: string, earlierDate: string): number {
  return (
    (new Date(date).getTime() - new Date(earlierDate).getTime()) / DAY_IN_MS
  );
}

export function getMatchCandidatesForLabel(
  label: StandardTransactionTypeWithLabelElements,
  ynabTransactions: TransactionDetail[],
  shouldLog?: boolean,
): TransactionDetailWithDateDiff[] {
  shouldLog &&
    console.debug('[getMatchCandidatesForLabel]', {
      label,
      ynabTransactionsLength: ynabTransactions.length,
    });

  const candidates: TransactionDetailWithDateDiff[] = ynabTransactions
    .map((ynabTransaction) => {
      shouldLog &&
        console.debug(
          '[getMatchCandidatesForLabel] candidate:',
          ynabTransaction,
        );
      if (
        label.amount !==
        ynab.utils.convertMilliUnitsToCurrencyAmount(ynabTransaction.amount)
      ) {
        shouldLog &&
          console.debug('[getMatchCandidatesForLabel] amount mismatch');
        return null;
      }

      const labelDate = new Date(label.date);
      const candidateDate = new Date(ynabTransaction.date);

      const dateDiff = Math.abs(labelDate.getTime() - candidateDate.getTime());
      shouldLog &&
        console.debug('[getMatchCandidatesForLabel] dateDiff:', {
          dateDiff,
          dateDiffInDays: dateDiff / DAY_IN_MS,
        });

      if (label.metaData?.dateRangeEnd != null) {
        // Only exclude this candidate if it's outside the date range
        if (
          candidateDate > new Date(label.metaData.dateRangeEnd) ||
          candidateDate < labelDate
        ) {
          shouldLog &&
            console.debug(
              '[getMatchCandidatesForLabel] candidate is out of date range',
            );
          return null;
        }
      } else {
        // Exclude the candidate if it's beyond the standard matching max distance
        if (dateDiff > MAXIMUM_MATCH_DISTANCE_MS) {
          shouldLog &&
            console.debug(
              '[getMatchCandidatesForLabel] candidate is out of date range',
            );
          return null;
        }
      }

      shouldLog &&
        console.debug(
          '[getMatchCandidatesForLabel] MATCH! candidate is WITHIN date range!',
        );
      return {...ynabTransaction, dateDiff};
    })
    .filter(isNonNullable);

  shouldLog &&
    console.debug('[getMatchCandidatesForLabel] candidates:', candidates);

  const candidatesSortedByDateDiff = candidates
    .slice()
    .sort((a, b) => a.dateDiff - b.dateDiff);

  shouldLog &&
    console.debug(
      '[getMatchCandidatesForLabel] candidatesSortedByDateDiff:',
      candidatesSortedByDateDiff,
    );

  return candidatesSortedByDateDiff;
}

export function getMatchCandidatesForAllLabels(
  labels: StandardTransactionTypeWithLabelElements[],
  ynabTransactions: TransactionDetail[],
): MatchCandidate[] {
  console.debug('⭐ [getMatchCandidatesForAllLabels]');
  const matchCandidates: MatchCandidate[] = [];

  for (const label of labels) {
    matchCandidates.push({
      candidates: getMatchCandidatesForLabel(label, ynabTransactions, false),
      label: label,
    });
  }

  return matchCandidates;
}

export function resolveBestMatchForLabels(
  matchCandidates: MatchCandidate[],
): LabelTransactionMatch[] {
  console.debug('⭐ [resolveBestMatchForLabels]');
  const alreadyMatchedTransactionIDs = new Set<string>();

  const finalizedMatchPairings: LabelTransactionMatch[] = [];

  for (const {candidates, label} of matchCandidates) {
    let bestTransactionMatch: TransactionDetail | null = null;

    for (const candidate of candidates) {
      if (bestTransactionMatch != null) {
        // We already found a good match. Prolly makes sense to break out of this, but I'm not going to do that right now.
        break;
      }

      if (alreadyMatchedTransactionIDs.has(candidate.id)) {
        // The transaction has already been matched with another label
        continue;
      }

      bestTransactionMatch = candidate;
    }

    finalizedMatchPairings.push({
      label,
      transactionMatch: bestTransactionMatch,
    });

    if (bestTransactionMatch != null) {
      alreadyMatchedTransactionIDs.add(bestTransactionMatch.id);
    }
  }

  return finalizedMatchPairings;
}

/**
 * A charge usually reaches the bank on the day of the label or up to this many
 * days after it. This rests on a small number of Amazon charges (1 or 2 days).
 */
const USUAL_DELAY_IN_DAYS = 3;

export function isUsualDelay(
  labelDate: string,
  transactionDate: string,
): boolean {
  // Rounded, because a date without a time can be read as local time or as UTC
  const days = Math.round(getDaysAfter(transactionDate, labelDate));
  return days >= 0 && days <= USUAL_DELAY_IN_DAYS;
}

/**
 * Give each label its transaction, when several of them have the same amount:
 *
 * 1. The oldest label chooses first, and only among the transactions with the
 *    usual delay. The nearest one wins.
 * 2. The labels that are left choose among whatever is left, the nearest first.
 *
 * Do not change this to "the closest pair first". Charges come later than their
 * labels, so the closest pair is often a label and the charge of the one before.
 */
export function resolveMatchesOldestLabelFirst(
  matchCandidates: MatchCandidate[],
): LabelTransactionMatch[] {
  const labelsOldestFirst = matchCandidates
    .slice()
    .sort((a, b) => getDaysAfter(a.label.date, b.label.date) || 0);
  const matches = new Map<MatchCandidate, TransactionDetail>();
  const matchedTransactionIDs = new Set<string>();

  for (const isOnlyUsualDelay of [true, false]) {
    for (const matchCandidate of labelsOldestFirst) {
      if (matches.has(matchCandidate)) {
        continue;
      }
      // The candidates are sorted, the nearest one first
      const match = matchCandidate.candidates.find(
        (t) =>
          !matchedTransactionIDs.has(t.id) &&
          (!isOnlyUsualDelay ||
            isUsualDelay(matchCandidate.label.date, t.date)),
      );
      if (match != null) {
        matches.set(matchCandidate, match);
        matchedTransactionIDs.add(match.id);
      }
    }
  }

  return matchCandidates.map((matchCandidate) => ({
    label: matchCandidate.label,
    transactionMatch: matches.get(matchCandidate) ?? null,
  }));
}

export function getTransactionByID(
  transactions:
    | StandardTransactionTypeWithLabelElements[]
    | TransactionDetail[],
  id: string,
): StandardTransactionTypeWithLabelElements | TransactionDetail | null {
  return transactions.find((t) => t.id === id) ?? null;
}
