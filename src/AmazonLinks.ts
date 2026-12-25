import type {ConverterOptionsConfig} from './Converters';

import exhaustivenessCheck from './exhaustivenessCheck';
import {type LabelElement, ON_TRUNCATE_TYPES} from './LabelElements';

/**
 * NOTE: there are almost certainly assumptions we're making here that will
 * break for other countries' amazon links.
 *
 * As of 2024-07-20 this can save 47 characters from an Amazon US url
 *
 * @param url
 *
 * Example long link: https://www.amazon.com/gp/your-account/order-details/ref=ppx_yo_dt_b_order_details_o02?ie=UTF8&orderID=000-0000000-0000001
 * Can be shortened to: https://amzn.com/gp/your-account/order-details/?orderID=000-0000000-0000001
 */
export function shortenAmazonOrderURL(urlString: string): string {
  const url = new URL(urlString);

  const newUrl = new URL(urlString);

  if (url.hostname !== 'www.amazon.com') {
    return urlString;
  }

  newUrl.hostname = 'amzn.com';

  const pathParts = url.pathname.split('/');

  if (
    pathParts.length > 0 &&
    pathParts[pathParts.length - 1]?.startsWith('ref=')
  ) {
    newUrl.pathname = pathParts.slice(0, -1).join('/') + '/';
  }

  const searchParams = new URLSearchParams(url.searchParams);

  const orderID = searchParams.get('orderID');
  const newSearchParams = new URLSearchParams();

  if (orderID != null) {
    newSearchParams.set('orderID', orderID);
  }

  newUrl.search = newSearchParams.toString();

  return newUrl.toString();
}

function isValidURL(urlString: string): boolean {
  try {
    return Boolean(new URL(urlString));
  } catch {
    return false;
  }
}

type GetAmazonURLElementsProps = {
  config: ConverterOptionsConfig;
  items: string;
  url: string;
};

export function getAmazonOrderLabelElements({
  url,
  items: itemsRaw,
  config,
}: GetAmazonURLElementsProps): LabelElement[] {
  // The items list often/always contains a trailing semicolon. Let's remove that.
  // We also need to trim the string as there is sometimes whitespace at the end
  const items = itemsRaw.trim().replace(/;$/, '');

  // A row without a usable link still has items to show
  if (!config.includeLinks || !isValidURL(url)) {
    return [
      {
        flexShrink: 1,
        onOverflow: ON_TRUNCATE_TYPES.truncate,
        value: items,
      },
    ];
  }

  const orderURLMaybeShortened = config.shortenLinks
    ? shortenAmazonOrderURL(url)
    : url;

  // const charactersSaved = url.length - orderURLMaybeShortened.length;
  // if (charactersSaved > 0) {
  //   console.debug(
  //     `[getLabelsFromAmazonOrders] shortened URL saved ${charactersSaved} characters.`,
  //   );
  // }

  switch (config.linkType) {
    case 'plain': {
      return [
        {
          flexShrink: 1,
          onOverflow: ON_TRUNCATE_TYPES.truncate,
          value: items,
        },
        {
          flexShrink: 0,
          onOverflow: ON_TRUNCATE_TYPES.omit,
          value: orderURLMaybeShortened,
        },
      ];
    }

    case 'markdown': {
      return [
        {
          flexShrink: 0,
          marginEnd: 0,
          onOverflow: ON_TRUNCATE_TYPES.omit,
          value: '[',
        },
        {
          flexShrink: 1,
          marginEnd: 0,
          onOverflow: ON_TRUNCATE_TYPES.truncate,
          value: items,
        },
        {
          flexShrink: 0,
          marginEnd: 0,
          onOverflow: ON_TRUNCATE_TYPES.omit,
          value: '](',
        },
        {
          flexShrink: 0,
          marginEnd: 0,
          onOverflow: ON_TRUNCATE_TYPES.omit,
          value: orderURLMaybeShortened,
        },
        {
          flexShrink: 0,
          onOverflow: ON_TRUNCATE_TYPES.omit,
          value: ')',
        },
      ];
    }

    default: {
      return exhaustivenessCheck(config.linkType);
    }
  }
}
