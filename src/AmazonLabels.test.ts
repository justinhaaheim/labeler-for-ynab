import {getLabelsFromAmazonOrders} from './Converters';
import {renderStandardTransactionFromLabelElements} from './LabelElements';
import {getParsedLabelsFromFile} from './LabelParser';

const HEADER =
  'order id,order url,items,to,date,total,shipping,shipping refund,gift,tax,refund,payments';
const URL_LONG =
  'https://www.amazon.com/gp/your-account/order-details/ref=x?ie=UTF8&orderID=000-0000000-0000001';
const URL_SHORT =
  'https://amzn.com/gp/your-account/order-details/?orderID=000-0000000-0000001';

const makeRow = ({url = URL_LONG, refund = ''} = {}) =>
  `000-0000000-0000001,${url},Garden hose; ,A B,2020-03-10,25.00,0,0,0,0,${refund},`;

function getMemos(
  csv: string,
  options: Partial<Parameters<typeof getLabelsFromAmazonOrders>[1]> = {},
): string[] {
  const parsed = getParsedLabelsFromFile(csv);
  if (parsed._type !== 'amazon') {
    throw new Error('The file was not read as an Amazon file');
  }
  return getLabelsFromAmazonOrders(parsed.labels, {
    includeLinks: true,
    linkType: 'plain',
    shortenLinks: true,
    ...options,
  }).map((label) => renderStandardTransactionFromLabelElements(label).memo);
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
});
