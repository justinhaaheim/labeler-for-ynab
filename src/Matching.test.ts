import {
  type MatchCandidate,
  resolveBestMatchForLabels,
  resolveMatchesOldestLabelFirst,
} from './Matching';

describe('resolveBestMatchForLabels', () => {
  // This is a regression test to cover a bug where only one transaction would get a match, the other would have none.
  it('should choose the correct match candidates for two transactions of the same amount', () => {
    const matchCandidates: MatchCandidate[] = [
      {
        candidates: [
          {
            account_id: 'a1',
            account_name: 'Test Card',
            amount: -25000,
            approved: false,
            category_name: 'Uncategorized',
            cleared: 'cleared',
            date: '2020-03-08',
            // dateDiff: 0,
            deleted: false,
            id: 'c1',
            import_id: 'YNAB:-25000:2020-03-08:1',
            import_payee_name: 'Amazon',
            import_payee_name_original: 'AMZN Mktp US*1A2B3C4D1',
            payee_id: 'payee-1',
            payee_name: 'Amazon',
            subtransactions: [],
          },
          {
            account_id: 'a1',
            account_name: 'Test Card',
            amount: -25000,
            approved: false,
            category_name: 'Uncategorized',
            cleared: 'cleared',
            date: '2020-03-09',
            // dateDiff: 86400000,
            deleted: false,
            id: 'c2',
            import_id: 'YNAB:-25000:2020-03-09:1',
            import_payee_name: 'Amazon',
            import_payee_name_original: 'AMZN Mktp US*1A2B3C4D2',
            payee_id: 'payee-1',
            payee_name: 'Amazon',
            subtransactions: [],
          },
        ],
        label: {
          amount: -25,
          date: '2020-03-08',
          id: '000-0000000-0000006__1_of_2',
          memo: [
            {flexShrink: 0, onOverflow: 'omit', value: '(charge 1/2)'},
            {
              flexShrink: 1,
              onOverflow: 'truncate',
              value: 'Garden hose',
            },
          ],
          payee: 'Amazon',
        },
      },
      {
        candidates: [
          {
            account_id: 'a1',
            account_name: 'Test Card',
            amount: -25000,
            approved: false,
            category_name: 'Uncategorized',
            cleared: 'cleared',
            date: '2020-03-08',
            // dateDiff: 0,
            deleted: false,
            id: 'c1',
            import_id: 'YNAB:-25000:2020-03-08:1',
            import_payee_name: 'Amazon',
            import_payee_name_original: 'AMZN Mktp US*1A2B3C4D1',
            payee_id: 'payee-1',
            payee_name: 'Amazon',
            subtransactions: [],
          },
          {
            account_id: 'a1',
            account_name: 'Test Card',
            amount: -25000,
            approved: false,
            category_name: 'Uncategorized',
            cleared: 'cleared',
            date: '2020-03-09',
            // dateDiff: 86400000,
            deleted: false,
            id: 'c2',
            import_id: 'YNAB:-25000:2020-03-09:1',
            import_payee_name: 'Amazon',
            import_payee_name_original: 'AMZN Mktp US*1A2B3C4D2',
            payee_id: 'payee-1',
            payee_name: 'Amazon',
            subtransactions: [],
          },
        ],
        label: {
          amount: -25,
          date: '2020-03-07',
          id: '000-0000000-0000006__2_of_2',
          memo: [
            {flexShrink: 0, onOverflow: 'omit', value: '(charge 2/2)'},
            {
              flexShrink: 1,
              onOverflow: 'truncate',
              value: 'Garden hose',
            },
          ],
          payee: 'Amazon',
        },
      },
    ];

    const result = resolveBestMatchForLabels(matchCandidates);

    // console.log('result:', result);
    expect(result[0]?.label.id).toContain('1_of_2');
    expect(result[0]?.transactionMatch?.date).toMatch('2020-03-08');

    expect(result[1]?.label.id).toContain('2_of_2');
    expect(result[1]?.transactionMatch?.date).toMatch('2020-03-09');

    // With the current rules the older label chooses first, so that each charge
    // comes one day after its label. The result keeps the order of the file.
    const newResult = resolveMatchesOldestLabelFirst(matchCandidates);
    expect(
      newResult.map((m) => [m.label.date, m.transactionMatch?.date]),
    ).toEqual([
      ['2020-03-08', '2020-03-09'],
      ['2020-03-07', '2020-03-08'],
    ]);
  });
});
