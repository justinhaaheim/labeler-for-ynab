import type {CombinedOutputData} from './TargetAPITypes';

import {convertParsedLabelsToStandardTransaction} from './Converters';
import {getParsedLabelsFromFile} from './LabelParser';
import {getLabelsFromTargetOrderData} from './TargetConverters';

function makeOrder(
  orderNumber: string,
  invoiceIDs: string[],
  lineCount = 1,
): CombinedOutputData['invoiceAndOrderData'][number] {
  const line = {
    item: {description: 'Desk lamp', tcin: '1'},
    order_line_id: 'line-1',
    order_line_key: 'key-1',
    original_quantity: 1,
  };
  return {
    __orderIndex: 0,
    _orderDate: null,
    _orderNumber: orderNumber,
    invoicesData: invoiceIDs.map((id) => ({
      date: new Date('2020-03-10T18:00:00Z'),
      id,
      lines: Array.from({length: lineCount}, (_, i) => ({
        amount: 25,
        discount: 0,
        effective_amount: 25 / lineCount,
        id: String(i + 1),
        invoice_key: 'key',
        item: line.item,
        order_line_key: 'key-1',
        quantity: 1,
        shipped_quantity: 1,
        sub_total: 25,
        total_tax: 0,
        unit_price: 25,
      })),
      payments: [
        {
          sub_type_value: 'Target Circle Credit Card',
          total_charged: 25,
          type: 'TARGETCREDIT',
        },
      ],
      total_amount: 25,
      type: 'SHIPMENT',
    })),
    orderAggregationsData: {
      external_order_number: orderNumber,
      order_lines: [line],
      placed_date: '2020-03-10',
    },
    orderHistoryData: {
      order_lines: [line],
      order_number: orderNumber,
      order_purchase_type: 'ONLINE',
      placed_date: '2020-03-10',
      summary: {grand_total: '$25.00'},
      tenant_key: 'Target.com',
    },
  };
}

// The names of the items are decoded by the browser's DOMParser, which Node does not have
beforeAll(() => {
  Object.assign(globalThis, {
    DOMParser: function DOMParserForPlainText() {
      return {
        parseFromString: (input: string) => ({body: {textContent: input}}),
      };
    },
  });
});

describe('labels from a Target file', () => {
  it('makes one label for an invoice that is in the file twice', () => {
    const file: CombinedOutputData = {
      _createdTimestamp: 0,
      _params: {orderCount: null, startDate: null},
      invoiceAndOrderData: [
        makeOrder('order-1', ['invoice-1', 'invoice-2']),
        makeOrder('order-1', ['invoice-1']),
      ],
    };
    const labels = convertParsedLabelsToStandardTransaction(
      getParsedLabelsFromFile(JSON.stringify(file)),
      {
        amazonConfig: {
          includeLinks: true,
          linkType: 'plain',
          shortenLinks: true,
        },
      },
    );
    expect(labels.map((label) => [label.id, label.amount])).toEqual([
      ['invoice-1', -25],
      ['invoice-2', -25],
    ]);
  });

  const amazonConfig = {
    includeLinks: true,
    linkType: 'plain',
    shortenLinks: true,
  } as const;
  const makeFile = (orders: unknown[]) =>
    JSON.stringify({
      _createdTimestamp: 0,
      _params: {orderCount: null, startDate: null},
      invoiceAndOrderData: orders,
    });

  it('reads the other orders when one cannot be read', () => {
    const {_orderNumber: _removed, ...incomplete} = makeOrder('order-2', [
      'invoice-2',
    ]);
    const parsed = getParsedLabelsFromFile(
      makeFile([
        makeOrder('order-1', ['invoice-1']),
        incomplete,
        makeOrder('order-3', ['invoice-3']),
      ]),
    );
    expect(parsed.stats).toMatchObject({
      refusedOrders: ['Order 2: _orderNumber: Required'],
      rowsParsed: 3,
    });
    expect(
      convertParsedLabelsToStandardTransaction(parsed, {amazonConfig}).map(
        (label) => label.id,
      ),
    ).toEqual(['invoice-1', 'invoice-3']);
  });

  it('reads a file whose parameters are not complete', () => {
    const file = JSON.stringify({
      _createdTimestamp: 0,
      _params: {orderCount: 1},
      invoiceAndOrderData: [makeOrder('order-1', ['invoice-1'])],
    });
    expect(getParsedLabelsFromFile(file).stats.refusedOrders).toEqual([]);
  });

  it('writes no leftovers of the code when items are not grouped', () => {
    const parsed = getParsedLabelsFromFile(
      makeFile([makeOrder('order-1', ['invoice-1'], 2)]),
    );
    if (parsed._type !== 'target') {
      throw new Error('The file was not read as a Target file');
    }
    const [label] = getLabelsFromTargetOrderData(parsed.labels, {
      cardType: 'TARGETCREDIT',
      groupByProductCategory: false,
      includeLinks: true,
      includePricesForGroupedItemsInMemo: true,
      linkType: 'plain',
      shortenLinks: false,
    });
    expect(label?.subTransactions?.map((line) => line.memo)).toEqual([
      expect.stringMatching(/^[^?]+: Desk lamp$/),
      expect.stringMatching(/^[^?]+: Desk lamp$/),
    ]);
  });

  it.each([
    [
      'the orders are missing',
      '{"_createdTimestamp": 0}',
      'invoiceAndOrderData: Required',
    ],
    ['no order can be read', makeFile([{}, {}]), 'None of its orders'],
    ['it was cut off', '{"_createdTimestamp": 0,', 'not complete'],
  ])('says why a file is refused: %s', (_name, text, reason) => {
    expect(() => getParsedLabelsFromFile(text)).toThrow(reason);
  });
});
