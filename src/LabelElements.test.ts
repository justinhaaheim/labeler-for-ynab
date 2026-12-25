import type {TransactionDetail} from 'ynab';

import {
  isSuspectedAlreadyLabeled,
  type LabelElement,
  renderFinalizedMatches,
  renderLabel,
} from './LabelElements';
import {makeLabel} from './testUtils/labelTestUtils';

describe('renders a basic label predictably', () => {
  const baseElements: LabelElement[] = [
    {flexShrink: 0, onOverflow: 'truncate', value: 'what is this?'}, // original memo
    {flexShrink: 0, onOverflow: 'omit', value: '@@'}, // divider
    {flexShrink: 0, onOverflow: 'omit', value: 'M'}, // prefix
    {flexShrink: 0, onOverflow: 'omit', value: '(charge 1 of 3)'}, // transaction info
    {
      flexShrink: 1,
      onOverflow: 'truncate',
      value: 'Anker 4-port charger',
    }, // Item name
    {
      flexShrink: 0,
      onOverflow: 'omit',
      value: 'https://www.example.com/',
    }, // Order URL
  ];

  it('renders a label with no limit', () => {
    // length: 80
    const expectedOutput =
      'what is this? @@ M (charge 1 of 3) Anker 4-port charger https://www.example.com/';
    expect(renderLabel(baseElements, Infinity)).toBe(expectedOutput);
  });

  it('truncates shrinkable elements first', () => {
    const expectedOutput =
      'what is this? @@ M (charge 1 of 3) Anker 4-port cha… https://www.example.com/';
    // length 77 should remove 3 characters from "Anker 4-port charger"
    expect(renderLabel(baseElements, 77)).toBe(expectedOutput);
  });

  it('omits elements when they cannot be included in their entirety', () => {
    // The item name is sacrificed first because it's shrinkable
    expect(renderLabel(baseElements, 62)).toBe(
      'what is this? @@ M (charge 1 of 3) A… https://www.example.com/',
    );
    expect(renderLabel(baseElements, 61)).toBe(
      'what is this? @@ M (charge 1 of 3) … https://www.example.com/',
    );
    // When the item name is '' there should be no additional gap added for that element
    expect(renderLabel(baseElements, 60)).toBe(
      'what is this? @@ M (charge 1 of 3) https://www.example.com/',
    );
    expect(renderLabel(baseElements, 59)).toBe(
      'what is this? @@ M (charge 1 of 3) https://www.example.com/',
    );
    // When the limit cannot be satisifed by shrinking alone, start force-truncating
    expect(renderLabel(baseElements, 58)).toBe(
      'what is this? @@ M (charge 1 of 3) Anker 4-port charger',
    );

    // Once we've taken out an element marked with onOverflow: 'omit', try and meet the rest
    // of the limit with shrinking
    expect(renderLabel(baseElements, 45)).toBe(
      'what is this? @@ M (charge 1 of 3) Anker 4-p…',
    );

    // When we reach the (charge 1 of 3) element and have to omit it, we should
    // fill in the remaining space with shrinkable elements
    expect(renderLabel(baseElements, 33)).toBe(
      'what is this? @@ M Anker 4-port…',
    );
    expect(renderLabel(baseElements, 32)).toBe(
      'what is this? @@ M Anker 4-port…',
    );
  });
});

describe('renders a markdown label predictably', () => {
  const baseElements: LabelElement[] = [
    {
      flexShrink: 0,
      onOverflow: 'omit',
      value: '@@',
    },
    {
      flexShrink: 0,
      marginEnd: 0,
      onOverflow: 'omit',
      value: '[',
    },
    {
      flexShrink: 1,
      marginEnd: 0,
      onOverflow: 'truncate',
      value: 'Sony MDR7506 Professional Large Diaphragm Headphone; ',
    },
    {
      flexShrink: 0,
      marginEnd: 0,
      onOverflow: 'omit',
      value: '](',
    },
    {
      flexShrink: 0,
      marginEnd: 0,
      onOverflow: 'omit',
      value:
        'https://amzn.com/gp/your-account/order-details/?orderID=114-8644243-5542622',
    },
    {
      flexShrink: 0,
      onOverflow: 'omit',
      value: ')',
    },
  ];

  it('renders a label with no limit', () => {
    // length: 134
    const expectedOutput =
      '@@ [Sony MDR7506 Professional Large Diaphragm Headphone;](https://amzn.com/gp/your-account/order-details/?orderID=114-8644243-5542622)';
    expect(renderLabel(baseElements, Infinity)).toBe(expectedOutput);
  });

  it('truncates shrinkable elements first', () => {
    const length133Output =
      '@@ [Sony MDR7506 Professional Large Diaphragm Headphon…](https://amzn.com/gp/your-account/order-details/?orderID=114-8644243-5542622)';
    // length 133 should remove the semicolon from the product name
    expect(renderLabel(baseElements, 133)).toBe(length133Output);
  });

  it('handles trailing whitespace predictably', () => {
    const length124Output =
      '@@ [Sony MDR7506 Professional Large Diaphragm…](https://amzn.com/gp/your-account/order-details/?orderID=114-8644243-5542622)';
    // length 125 should shrink it to "...Large Diaphragm H", but then the final character will be converted to an ellipsis and the whitespace will be trimmed between Diaphragm and the ellipsis, so it's the same as trimming to 124 chars
    expect(renderLabel(baseElements, 125)).toBe(length124Output);

    // length 124 should shrink it to "...Large Diaphragm ", but then the final space will be trimmed.
    expect(renderLabel(baseElements, 124)).toBe(length124Output);
  });

  it('shrinks the item names entirely before omitting items with flexShrink = 0', () => {
    // TODO: This isn't ideal, as the markdown likely won't show the link at all
    const length82Output =
      '@@ [](https://amzn.com/gp/your-account/order-details/?orderID=114-8644243-5542622)';
    expect(renderLabel(baseElements, 82)).toBe(length82Output);
  });

  it('renders a broken markdown link (TODO: FIND A STRATEGY TO AVOID THIS)', () => {
    // TODO: This isn't ideal, as the markdown likely won't show the link at all
    const length81Output =
      '@@ [](https://amzn.com/gp/your-account/order-details/?orderID=114-8644243-5542622';
    expect(renderLabel(baseElements, 81)).toBe(length81Output);
  });

  it('renders a broken markdown link, removes the whole URL and compensates by adding back in the item name', () => {
    // TODO: This isn't ideal, as the markdown likely won't show the link at all
    // String is only 58 characters long
    const length80Output =
      '@@ [Sony MDR7506 Professional Large Diaphragm Headphone;](';
    expect(renderLabel(baseElements, 80)).toBe(length80Output);
  });
});

describe('writing a label into a memo', () => {
  function render(memo: string | undefined, label = makeLabel(), prefix = '') {
    const transaction: TransactionDetail = {
      account_id: 'account-1',
      account_name: 'Test Card',
      amount: -25000,
      approved: false,
      cleared: 'cleared',
      date: '2020-03-10',
      deleted: false,
      id: 't1',
      memo,
      subtransactions: [],
    };
    const [match] = renderFinalizedMatches({
      finalizedMatches: [{label, transactionMatch: transaction, warnings: []}],
      prefix,
    });
    return {
      isWritten: match?.transactionMatch != null,
      memo: match?.newMemo,
      warnings: match?.warnings.map((w) => w.message),
    };
  }
  const linkOnly = makeLabel({
    memo: [
      {
        flexShrink: 0,
        onOverflow: 'omit',
        value: `https://example.com/${'x'.repeat(60)}`,
      },
    ],
  });

  it('puts the label after the memo', () => {
    expect(render('my own note')).toEqual({
      isWritten: true,
      memo: 'my own note ✳️ Garden hose',
      warnings: [],
    });
  });

  it('treats a memo of only spaces as empty', () => {
    expect(render(' ')).toMatchObject({
      isWritten: true,
      memo: '✳️ Garden hose',
    });
  });

  it('shortens a long label', () => {
    const {isWritten, memo} = render(
      'n'.repeat(170),
      makeLabel({
        memo: [
          {
            flexShrink: 1,
            onOverflow: 'truncate',
            value: 'Garden hose '.repeat(9),
          },
        ],
      }),
    );
    expect(isWritten).toBe(true);
    expect(memo).toMatch(/^n{170} ✳️ Garden hose.*…$/);
    expect(memo?.length).toBeLessThanOrEqual(200);
  });

  it.each([196, 200, 300, 495])(
    'leaves a transaction with a memo of %d characters alone',
    (length) => {
      const result = render('n'.repeat(length));
      expect(result.isWritten).toBe(false);
      expect(result.warnings).toEqual([
        expect.stringContaining('Not enough room'),
      ]);
    },
  );

  it('leaves a transaction alone when nothing of the label would fit', () => {
    // There is room for some text, but a link is written whole or not at all
    expect(render('n'.repeat(150), linkOnly)).toMatchObject({
      isWritten: false,
      warnings: [expect.stringContaining('Not enough room')],
    });
    expect(render('n'.repeat(150), linkOnly, 'M').isWritten).toBe(false);
    expect(render('n'.repeat(100), linkOnly, 'M').isWritten).toBe(true);
  });

  it('does not write a label without text', () => {
    expect(render('my own note', makeLabel({memo: []})).isWritten).toBe(false);
  });
});

describe('isSuspectedAlreadyLabeled', () => {
  it.each([
    'my own note ✳️ Garden hose',
    '✳️ Garden hose',
    'an older label @@ Garden hose',
    'an older label ## Garden hose',
    'nothing after the separator ✳️',
    '✳️',
  ])('recognises %j', (memo) => {
    expect(isSuspectedAlreadyLabeled(memo)).toBe(true);
  });

  it.each(['', 'my own note', 'mail@@example', 'ticket ##12', '5✳️'])(
    'does not take %j for a label',
    (memo) => {
      expect(isSuspectedAlreadyLabeled(memo)).toBe(false);
    },
  );
});
