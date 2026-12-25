import type {StandardTransactionTypeWithLabelElements} from './LabelTypes';

import {MAXIMUM_MATCH_DISTANCE_MS} from './Matching';

/**
 * How far back transactions are needed to match these labels. YNAB returns only
 * the last year when it is not asked for more. Null when no date is known.
 */
export default function getSinceDate(
  labels: StandardTransactionTypeWithLabelElements[],
): string | null {
  const times = labels
    .map((label) => new Date(label.date).getTime())
    .filter((time) => !isNaN(time));
  if (times.length === 0) {
    return null;
  }
  const oldest = times.reduce((a, b) => Math.min(a, b));
  return new Date(oldest - MAXIMUM_MATCH_DISTANCE_MS)
    .toISOString()
    .slice(0, 10);
}
