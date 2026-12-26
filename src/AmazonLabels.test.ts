import {getLabelsFromAmazonOrders} from './Converters';
import {renderStandardTransactionFromLabelElements} from './LabelElements';
import {getParsedLabelsFromFile} from './LabelParser';
import {getMatchCandidatesForAllLabels} from './Matching';

const HEADER =
  'order id,order url,items,to,date,total,shipping,shipping refund,gift,tax,refund,payments';
const URL_LONG =
  'https://www.amazon.com/gp/your-account/order-details/ref=x?ie=UTF8&orderID=000-0000000-0000007';
const URL_SHORT =
  'https://amzn.com/gp/your-account/order-details/?orderID=000-0000000-0000007';

const makeRow = ({url = URL_LONG, refund = '', payments = ''} = {}) =>
  `000-0000000-0000007,${url},Garden hose; ,A B,2020-03-10,25.00,0,0,0,0,${refund},${payments}`;

function getLabels(
  csv: string,
  options: Partial<Parameters<typeof getLabelsFromAmazonOrders>[1]> = {},
) {
  const parsed = getParsedLabelsFromFile(csv);
  if (parsed._type !== 'amazon') {
    throw new Error('The file was not read as an Amazon file');
  }
  return getLabelsFromAmazonOrders(parsed.labels, {
    includeLinks: true,
    linkType: 'plain',
    shortenLinks: true,
    ...options,
  });
}

function getMemos(...args: Parameters<typeof getLabels>): string[] {
  return getLabels(...args).map(
    (label) => renderStandardTransactionFromLabelElements(label).memo,
  );
}

describe('labels from an Amazon file', () => {
  it('holds the items and the link', () => {
    expect(getMemos(`${HEADER}\n${makeRow()}`)).toEqual([
      `Garden hose ${URL_SHORT}`,
    ]);
  });

  it('keeps the items when the links are switched off', () => {
    const csv = `${HEADER}\n${makeRow({refund: '5.00'})}`;
    expect(getMemos(csv, {includeLinks: false})).toEqual([
      'Garden hose',
      '(Return) Garden hose',
    ]);
  });

  it.each(['plain', 'markdown'] as const)(
    'keeps the items of a row without a link: %s',
    (linkType) => {
      const csv = `${HEADER}\n${makeRow({url: ''})}`;
      expect(getMemos(csv, {linkType})).toEqual(['Garden hose']);
    },
  );

  it.each(['\n', '\r\n', '\n\n'])(
    'reads a file that ends with a newline: %j',
    (ending) => {
      expect(getMemos(`${HEADER}\n${makeRow()}${ending}`)).toHaveLength(1);
    },
  );

  it('keeps the day of a charge, however it is written', () => {
    const getDate = (date: string) =>
      getLabels(
        `${HEADER}\n${makeRow({
          payments: `"Visa ending in 0000: ${date}: $25.00; "`,
        })}`,
      )[0]?.date;
    expect(getDate('2020-03-11')).toBe('2020-03-11');
    expect(getDate('March 11, 2020')).toBe('2020-03-11');
  });

  it.each([
    ['the order', '', '2020-06-20', '2020-08-20'],
    [
      'a later charge',
      '"Visa ending in 0000: May 10, 2020: $25.00; "',
      '2020-08-20',
      '2020-10-20',
    ],
  ])(
    'expects a refund within 120 days of %s',
    (_name, payments, inside, outside) => {
      const labels = getLabels(
        `${HEADER}\n${makeRow({payments, refund: '5.00'})}`,
      );
      const refund = labels.filter((label) => label.id.endsWith('__return'));
      const findRefund = (date: string) =>
        getMatchCandidatesForAllLabels(refund, [
          {
            account_id: 'account-1',
            account_name: 'Test Card',
            amount: 5000,
            approved: false,
            cleared: 'cleared',
            date,
            deleted: false,
            id: 't1',
            subtransactions: [],
          },
        ])[0]?.candidates.length;
      expect(findRefund(inside)).toBe(1);
      expect(findRefund(outside)).toBe(0);
    },
  );

  describe('charges that do not add up to the total of the order', () => {
    const getAmountsAndDates = (payments: string, total = '25.00') =>
      getLabels(
        `${HEADER}\n${makeRow({payments: `"${payments}"`}).replace(
          ',25.00,',
          `,"${total}",`,
        )}`,
      ).map((label) => [label.amount, label.date]);
    const card = 'Visa ending in 0000';

    it('makes a label for each charge, and none for the whole amount', () => {
      // Both charges
      expect(
        getAmountsAndDates(
          `${card}: March 11, 2020: $10.00; ${card}: March 12, 2020: $15.00; `,
        ),
      ).toEqual([
        [-10, '2020-03-11'],
        [-15, '2020-03-12'],
      ]);
      // The second one has not happened yet
      expect(getAmountsAndDates(`${card}: March 11, 2020: $10.00; `)).toEqual([
        [-10, '2020-03-11'],
      ]);
      // A part was paid with a gift card
      expect(getAmountsAndDates(`${card}: March 11, 2020: $23.00; `)).toEqual([
        [-23, '2020-03-11'],
      ]);
    });

    it('makes no label for the part that a gift card paid', () => {
      for (const giftCard of [
        'Amazon gift card: $2.00',
        'Amazon gift card: March 11, 2020: $2.00',
        '$2.00',
      ]) {
        expect(
          getAmountsAndDates(`${giftCard}; ${card}: March 11, 2020: $23.00; `),
        ).toEqual([[-23, '2020-03-11']]);
      }
    });

    it('recognises a card also with other kinds of spaces', () => {
      expect(
        getAmountsAndDates('Visa\u00a0ending\u00a0in\u00a00000: $10.00; '),
      ).toEqual([[-10, '2020-03-10']]);
    });

    it('uses the date of the order for a charge without a date', () => {
      expect(
        getAmountsAndDates(
          `${card}: March 11, 2020: $10.00; ${card}: $15.00; `,
        ),
      ).toEqual([
        [-10, '2020-03-11'],
        [-15, '2020-03-10'],
      ]);
    });

    it('does not take the number of a card for an amount', () => {
      const otherCard = 'Visa ending in 1234';
      // The total is higher than the number of the card
      expect(
        getAmountsAndDates(
          `${otherCard}: March 11, 2020: $1,500.00; `,
          '1,500.00',
        ),
      ).toEqual([[-1500, '2020-03-11']]);
      expect(
        getAmountsAndDates(
          `${otherCard}: March 11, 2020: $900.00; `,
          '1,500.00',
        ),
      ).toEqual([[-900, '2020-03-11']]);
      // Without an amount it is a label for the order, not for 1234
      expect(
        getAmountsAndDates(`${otherCard}: March 11, 2020; `, '1,500.00'),
      ).toEqual([[-1500, '2020-03-10']]);
    });

    it('makes a label for the order when the charges are more than the total', () => {
      expect(
        getAmountsAndDates(
          `${card}: March 11, 2020: $20.00; ${card}: March 12, 2020: $15.00; `,
        ),
      ).toEqual([[-25, '2020-03-10']]);
    });
  });
});
