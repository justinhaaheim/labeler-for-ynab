import type {StandardTransactionTypeWithLabelElements} from './LabelTypes';
import type {LabelSyncFilterConfig} from './matchLabels';
import type {TransactionDetail} from 'ynab';

import {matchLabels} from './matchLabels';
import {FILTER_NOTHING, makeLabel} from './testUtils/labelTestUtils';

function makeTransaction(
  id: string,
  date: string,
  overrides: Partial<TransactionDetail> = {},
): TransactionDetail {
  return {
    account_id: 'account-1',
    account_name: 'Test Card',
    amount: -25000,
    approved: false,
    cleared: 'cleared',
    date,
    deleted: false,
    id,
    payee_name: 'Amazon',
    subtransactions: [],
    ...overrides,
  };
}

const makeLabelOf = (id: string, date: string, payee = 'Amazon') =>
  makeLabel({date, id, payee});

/** Which label goes to which transaction, as {labelID: transactionID} */
function match(
  labels: StandardTransactionTypeWithLabelElements[],
  transactions: TransactionDetail[],
  {
    useOldRules = false,
    ...filterConfig
  }: Partial<LabelSyncFilterConfig & {useOldRules: boolean}> = {},
) {
  const matches = matchLabels({
    filterConfig: {...FILTER_NOTHING, ...filterConfig},
    labels,
    prefix: '',
    transactions,
    useOldRules,
  });
  return {
    pairs: Object.fromEntries(
      matches.map((m) => [m.label.id, m.transactionMatch?.id ?? null]),
    ),
    skipped: matches.flatMap((m) => m.skippedTransaction?.id ?? []),
    warnings: matches.flatMap((m) => m.warnings.map((w) => w.message)),
  };
}

const old = {useOldRules: true};

describe('the shop of a label', () => {
  const label = [makeLabelOf('A', '2020-03-10')];
  const otherShop = makeTransaction('other', '2020-03-10', {
    payee_name: 'Corner Cafe',
  });

  it('keeps a label away from the transaction of another shop', () => {
    expect(match(label, [otherShop]).pairs).toEqual({A: null});
    expect(
      match(label, [otherShop, makeTransaction('t1', '2020-03-12')]).pairs,
    ).toEqual({A: 't1'});
    expect(match(label, [otherShop], old).pairs).toEqual({A: 'other'});
    expect(match(label, [otherShop]).warnings).toEqual([
      'No matching transaction found. There is one with this amount, but it is not from Amazon: Corner Cafe, 2020-03-10.',
    ]);
  });

  it.each([
    ['Amazon', {payee_name: 'AMAZON.COM*1A2B3'}],
    ['Amazon', {payee_name: 'Kindle Svcs'}],
    ['Amazon', {payee_name: 'Whole Foods'}],
    ['Amazon', {import_payee_name: 'Amazon', payee_name: 'Gifts'}],
    [
      'Amazon',
      {import_payee_name_original: 'AMZN Mktp US*1A2B3', payee_name: 'Gifts'},
    ],
    ['Target', {payee_name: 'TARGET 00012345'}],
    // A label from another file can belong to any shop
    ['Corner Cafe', {payee_name: 'Lunch'}],
  ])('recognises the shop: %s, %j', (payee, names) => {
    expect(
      match(
        [makeLabelOf('A', '2020-03-10', payee)],
        [makeTransaction('t1', '2020-03-11', names)],
      ).pairs,
    ).toEqual({A: 't1'});
  });
});

describe('a label that has no fixed shop', () => {
  const label = [makeLabelOf('A', '2020-03-10', 'Corner Cafe')];
  const parking = makeTransaction('parking', '2020-03-10', {
    approved: true,
    payee_name: 'Parking',
  });

  it('prefers a transaction with its own payee', () => {
    const cafe = makeTransaction('cafe', '2020-03-11', {
      payee_name: 'Corner Cafe',
    });
    expect(
      match(label, [parking, cafe], {omitAlreadyApproved: true}).pairs,
    ).toEqual({A: 'cafe'});
  });

  it('takes another payee when there is none', () => {
    expect(match(label, [parking]).pairs).toEqual({A: 'parking'});
  });
});

describe('several labels with the same amount', () => {
  const first = makeLabelOf('first', '2020-03-08');
  const second = makeLabelOf('second', '2020-03-15');

  it('does not depend on the order of the file', () => {
    // Only the charge of the second one is in the account
    const charge = [makeTransaction('t2', '2020-03-15')];
    const expected = {first: null, second: 't2'};
    expect(match([first, second], charge).pairs).toEqual(expected);
    expect(match([second, first], charge).pairs).toEqual(expected);

    // The two labels are too far apart to compete for it with the usual delay,
    // but the first one could have had it, and has none
    expect(match([first, second], charge).warnings).toContain(
      'Another label with this amount has no transaction. Check that this is the right one of the two.',
    );

    expect(match([first, second], charge, old).pairs).toEqual({
      first: 't2',
      second: null,
    });
  });

  it('expects a charge some days after its label', () => {
    // The charge of the first label comes on the day of the second one
    const labels = [
      makeLabelOf('first', '2020-03-10'),
      makeLabelOf('second', '2020-03-11'),
    ];
    const charges = [
      makeTransaction('t1', '2020-03-11'),
      makeTransaction('t2', '2020-03-12'),
    ];
    const expected = {first: 't1', second: 't2'};
    expect(match(labels, charges).pairs).toEqual(expected);
    expect(match(labels.slice().reverse(), charges).pairs).toEqual(expected);
  });

  it('still finds a charge with an unusual delay, or before the label', () => {
    const label = [makeLabelOf('A', '2020-03-10')];
    const at = (date: string) => match(label, [makeTransaction('t1', date)]);
    expect(at('2020-03-20').pairs).toEqual({A: 't1'});
    expect(at('2020-03-01').pairs).toEqual({A: 't1'});
    expect(at('2020-03-21').pairs).toEqual({A: null});
  });

  it('warns when two charges fit equally well', () => {
    const labels = [
      makeLabelOf('A', '2020-03-10'),
      makeLabelOf('B', '2020-03-10'),
    ];
    const sameDay = [
      makeTransaction('t1', '2020-03-11'),
      makeTransaction('t2', '2020-03-11'),
    ];
    const {pairs, warnings} = match(labels, sameDay);
    expect(pairs).toEqual({A: 't1', B: 't2'});
    expect(warnings).toEqual([
      expect.stringContaining('on the same day'),
      expect.stringContaining('on the same day'),
    ]);

    // Two labels of one day, and charges on two days: nothing says which is which
    const twoDays = [sameDay[0]!, makeTransaction('t2', '2020-03-12')];
    expect(match(labels, twoDays).warnings).toEqual([
      expect.stringContaining('another label with this date'),
      expect.stringContaining('another label with this date'),
    ]);

    // Two days and two charges: the age decides, without a warning
    expect(
      match([labels[0]!, makeLabelOf('B', '2020-03-11')], twoDays).warnings,
    ).toEqual([]);
  });

  it('warns when another charge has the usual delay too, and no label', () => {
    const label = [makeLabelOf('A', '2020-03-10')];
    const near = makeTransaction('t1', '2020-03-10');
    const {pairs, warnings} = match(label, [
      near,
      makeTransaction('t2', '2020-03-12'),
    ]);
    expect(pairs).toEqual({A: 't1'});
    expect(warnings).toEqual([expect.stringContaining('has no label')]);
    expect(
      match(label, [near, makeTransaction('t2', '2020-03-18')]).warnings,
    ).toEqual([]);
  });
});

describe('a transaction that should not get a label', () => {
  const label = [makeLabelOf('A', '2020-03-10')];
  const another = makeTransaction('another', '2020-03-16');

  it.each([
    ['omitReconciled', {cleared: 'reconciled'}, 'is reconciled'],
    ['omitAlreadyApproved', {approved: true}, 'is already approved'],
    ['omitAlreadyCategorized', {category_id: 'c1'}, 'is already categorized'],
    ['omitNonemptyMemo', {memo: 'my own note'}, 'already has a memo'],
    [
      'omitSuspectedAlreadyLabeled',
      {memo: '✳️ Something else'},
      'is already labeled',
    ],
  ] as const)(
    'is left out, and its label does not go to another one: %s',
    (filter, overrides, reason) => {
      const own = makeTransaction('own', '2020-03-11', overrides);

      expect(match(label, [own, another], {[filter]: true})).toEqual({
        pairs: {A: null},
        skipped: ['own'],
        warnings: [`The matching transaction ${reason}. Left out.`],
      });

      // Without the filter it gets the label
      expect(match(label, [own, another]).pairs).toEqual({A: 'own'});
      // The old rules give the label to another one
      expect(
        match(label, [own, another], {...old, [filter]: true}).pairs,
      ).toEqual({A: 'another'});
    },
  );
});

describe('a second run with the same file', () => {
  it.each([false, true])(
    'never writes the same label twice (old rules: %s)',
    (useOldRules) => {
      const longLabel = makeLabel({
        memo: [
          {
            flexShrink: 1,
            onOverflow: 'truncate',
            value: 'Garden hose '.repeat(30),
          },
        ],
      });
      for (const label of [makeLabel(), longLabel]) {
        const run = (memo: string) =>
          matchLabels({
            filterConfig: FILTER_NOTHING,
            labels: [label],
            prefix: 'M',
            transactions: [makeTransaction('t1', '2020-03-11', {memo})],
            useOldRules,
          })[0];

        const first = run('my own note');
        expect(first?.transactionMatch?.id).toBe('t1');
        const second = run(first?.newMemo ?? '');
        expect(second?.transactionMatch).toBeNull();
        expect(second?.skippedTransaction?.id).toBe('t1');
      }
    },
  );
});
