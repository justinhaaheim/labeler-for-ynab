import {API} from 'ynab';

import {FAKE_BUDGET_ID, installFakeYnab} from './testUtils/fakeYnab';
import {
  getYNABApi,
  getYNABErrorHandler,
  getYNABErrorMessage,
  isRefusedByYNAB,
  isYNABAuthError,
  YNAB_TOKEN_EXPIRATION_TIMESTAMP_LOCAL_STORAGE_KEY,
  YNAB_TOKEN_LOCAL_STORAGE_KEY,
} from './YnabHelpers';

async function getErrorFromYNAB(
  failure: number | 'network-error',
): Promise<unknown> {
  installFakeYnab([], {failWith: () => failure});
  try {
    await new API('not-a-real-token').transactions.updateTransactions(
      FAKE_BUDGET_ID,
      {transactions: []},
    );
  } catch (error) {
    return error;
  }
  throw new Error('The request was expected to fail');
}

describe('errors from YNAB', () => {
  it('explains a request that YNAB refused', async () => {
    const error = await getErrorFromYNAB(400);
    expect(getYNABErrorMessage(error)).toBe(
      'YNAB answered with an error: refused by the test (400)',
    );
    expect(isRefusedByYNAB(error)).toBe(true);
    expect(isYNABAuthError(error)).toBe(false);
  });

  it('explains a used-up request limit', async () => {
    const error = await getErrorFromYNAB(429);
    expect(getYNABErrorMessage(error)).toContain('Try again in an hour');
    expect(isRefusedByYNAB(error)).toBe(true);
  });

  it('recognises an expired authorization', async () => {
    expect(isYNABAuthError(await getErrorFromYNAB(401))).toBe(true);
  });

  it('does not say that nothing was saved when YNAB had an error or did not answer', async () => {
    expect(isRefusedByYNAB(await getErrorFromYNAB(500))).toBe(false);

    const networkError = await getErrorFromYNAB('network-error');
    expect(isRefusedByYNAB(networkError)).toBe(false);
    expect(getYNABErrorMessage(networkError)).toContain('no usable answer');
  });

  it('handles a network error without throwing', async () => {
    const networkError = await getErrorFromYNAB('network-error');
    const onAuthError = jest.fn();
    expect(() => getYNABErrorHandler(onAuthError)(networkError)).not.toThrow();
    expect(onAuthError).not.toHaveBeenCalled();
  });

  it('passes on the message of an error from the app itself', () => {
    expect(getYNABErrorMessage(new Error('Nothing to undo.'))).toBe(
      'Nothing to undo.',
    );
  });
});

describe('getYNABApi', () => {
  it.each(['the address', 'the session storage'])(
    'does not write the access token to the console: %s',
    (source) => {
      const token = 'secret-made-up-token';
      const isFromAddress = source === 'the address';
      const stored: Record<string, string> = isFromAddress
        ? {}
        : {
            [YNAB_TOKEN_EXPIRATION_TIMESTAMP_LOCAL_STORAGE_KEY]: String(
              Date.now() + 1000 * 60,
            ),
            [YNAB_TOKEN_LOCAL_STORAGE_KEY]: token,
          };
      const hash = isFromAddress
        ? `#access_token=${token}&expires_in=7200`
        : '';
      Object.assign(globalThis, {
        sessionStorage: {
          getItem: (key: string) => stored[key] ?? null,
          setItem: jest.fn(),
        },
        window: {
          history: {replaceState: jest.fn()},
          location: {hash, href: `https://example.com/${hash}`},
        },
      });
      const debug = jest.spyOn(console, 'debug');

      expect(getYNABApi().token).toBe(token);
      expect(debug).toHaveBeenCalled();
      expect(JSON.stringify(debug.mock.calls)).not.toContain(token);
    },
  );
});
