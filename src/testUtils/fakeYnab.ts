/**
 * An in-memory stand-in for the YNAB API, for tests only.
 *
 * It replaces the global `fetch`, so that the app's own code and the real YNAB
 * library run against it and nothing can reach the network. It throws on a
 * request that it does not know.
 *
 * It follows YNAB's public API description. It proves what the app SENDS, not
 * how YNAB behaves.
 */

export type FakeSubtransaction = {
  amount: number;
  category_id: string | null;
  deleted: boolean;
  id: string;
  memo: string | null;
  payee_id: string | null;
  transaction_id: string;
};

export type FakeTransaction = {
  account_id: string;
  account_name: string;
  amount: number;
  approved: boolean;
  category_id: string | null;
  category_name: string | null;
  cleared: 'cleared' | 'reconciled' | 'uncleared';
  date: string;
  deleted: boolean;
  flag_color: string | null;
  id: string;
  import_id: string | null;
  import_payee_name: string | null;
  import_payee_name_original: string | null;
  memo: string | null;
  payee_id: string | null;
  payee_name: string | null;
  subtransactions: FakeSubtransaction[];
};

export type FakeRequest = {
  body: FakeRequestBody | null;
  method: string;
  path: string;
};

type FakeSaveSubtransaction = Partial<FakeSubtransaction> & {amount: number};

type FakeSaveTransaction = Partial<Omit<FakeTransaction, 'subtransactions'>> & {
  subtransactions?: FakeSaveSubtransaction[];
};

type FakeRequestBody = {
  transaction?: FakeSaveTransaction;
  transactions?: FakeSaveTransaction[];
};

/**
 * What goes wrong with a request:
 * - a number: the server refuses it with this HTTP status, and changes nothing
 * - 'network-error': the request never arrives
 * - 'answer-lost': the server does what was asked, but the answer never arrives
 */
type Failure = number | 'answer-lost' | 'network-error';

type FakeYnabConfig = {
  /** Called for every request, before it is handled. Return null to let it pass. */
  failWith?: (request: FakeRequest) => Failure | null;
  /** The X-Rate-Limit header of GET /user. Null leaves the header out. */
  rateLimitHeader?: string | null;
};

export type FakeYnab = {
  config: FakeYnabConfig;
  /** All transactions that are not deleted */
  getTransactions: () => FakeTransaction[];
  requests: FakeRequest[];
  /** Change a transaction the way a person would in YNAB */
  updateTransaction: (id: string, changes: Partial<FakeTransaction>) => void;
};

export const FAKE_BUDGET_ID = 'budget-1';
export const FAKE_ACCOUNT_ID = 'account-1';

const SPLIT_CATEGORY_ID = 'category-split';

export function makeFakeTransaction(
  overrides: Partial<FakeTransaction> = {},
): FakeTransaction {
  return {
    account_id: FAKE_ACCOUNT_ID,
    account_name: 'Test Card',
    amount: -25000,
    approved: false,
    category_id: null,
    category_name: 'Uncategorized',
    cleared: 'cleared',
    date: '2020-03-10',
    deleted: false,
    flag_color: null,
    id: 't1',
    import_id: 'YNAB:-25000:2020-03-10:1',
    import_payee_name: null,
    import_payee_name_original: null,
    memo: null,
    payee_id: 'payee-1',
    payee_name: 'Amazon',
    subtransactions: [],
    ...overrides,
  };
}

function jsonResponse(
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    headers: {'content-type': 'application/json', ...headers},
    status,
  });
}

function errorResponse(status: number, detail: string): Response {
  return jsonResponse(status, {
    error: {detail, id: String(status), name: `error_${status}`},
  });
}

function makeSubtransactions(
  transactionID: string,
  lines: FakeSaveSubtransaction[],
): FakeSubtransaction[] {
  return lines.map((line, i) => ({
    amount: line.amount,
    category_id: line.category_id ?? null,
    deleted: false,
    id: `${transactionID}-line-${i + 1}`,
    memo: line.memo ?? null,
    payee_id: line.payee_id ?? null,
    transaction_id: transactionID,
  }));
}

export function installFakeYnab(
  initialTransactions: FakeTransaction[],
  config: FakeYnabConfig = {},
): FakeYnab {
  const store = new Map<string, FakeTransaction>(
    initialTransactions.map((t) => [t.id, {...t}]),
  );
  const requests: FakeRequest[] = [];
  let createdCount = 0;

  const getExisting = (id: string | undefined): FakeTransaction | null => {
    const transaction = id == null ? undefined : store.get(id);
    return transaction == null || transaction.deleted ? null : transaction;
  };

  const getTransactions = () =>
    Array.from(store.values()).filter((t) => !t.deleted);

  const handleRequest = (
    {body, method, path}: FakeRequest,
    searchParams: URLSearchParams,
  ): Response => {
    if (method === 'GET' && path === '/user') {
      const header =
        config.rateLimitHeader === undefined ? '1/200' : config.rateLimitHeader;
      return jsonResponse(
        200,
        {data: {user: {id: 'user-1'}}},
        header == null ? {} : {'X-Rate-Limit': header},
      );
    }

    const accountPath = path.match(
      /^\/budgets\/[^/]+\/accounts\/([^/]+)\/transactions$/,
    );
    if (method === 'GET' && accountPath != null) {
      const sinceDate = searchParams.get('since_date');
      return jsonResponse(200, {
        data: {
          server_knowledge: 1,
          transactions: getTransactions().filter(
            (t) =>
              t.account_id === accountPath[1] &&
              (sinceDate == null || t.date >= sinceDate),
          ),
        },
      });
    }

    const singlePath = path.match(/^\/budgets\/[^/]+\/transactions\/([^/]+)$/);
    if (singlePath != null && (method === 'GET' || method === 'DELETE')) {
      const transaction = getExisting(singlePath[1]);
      if (transaction == null) {
        return errorResponse(404, 'The transaction was not found');
      }
      if (method === 'DELETE') {
        transaction.deleted = true;
      }
      return jsonResponse(200, {data: {server_knowledge: 1, transaction}});
    }

    const isTransactionsPath = /^\/budgets\/[^/]+\/transactions$/.test(path);

    if (method === 'GET' && isTransactionsPath) {
      const sinceDate = searchParams.get('since_date');
      return jsonResponse(200, {
        data: {
          server_knowledge: 1,
          transactions: getTransactions().filter(
            (t) => sinceDate == null || t.date >= sinceDate,
          ),
        },
      });
    }

    if (method === 'PATCH' && isTransactionsPath) {
      const updates = body?.transactions ?? [];

      // One update that is not allowed refuses the whole request
      for (const update of updates) {
        const transaction = getExisting(update.id);
        if (transaction == null) {
          return errorResponse(400, 'transaction does not exist');
        }
        if (
          update.subtransactions != null &&
          transaction.subtransactions.length > 0
        ) {
          return errorResponse(
            400,
            'the lines of an existing split cannot be changed',
          );
        }
      }

      const updated = updates.flatMap((update) => {
        const transaction = getExisting(update.id);
        if (transaction == null) {
          return [];
        }
        // Only what is present in the request changes anything
        const {subtransactions: lines, ...fields} = update;
        Object.assign(transaction, fields);
        if (lines != null && lines.length > 0) {
          transaction.subtransactions = makeSubtransactions(
            transaction.id,
            lines,
          );
          transaction.category_id = SPLIT_CATEGORY_ID;
          transaction.category_name = 'Split';
        }
        return [transaction];
      });

      return jsonResponse(200, {
        data: {
          server_knowledge: 1,
          transaction_ids: updated.map((t) => t.id),
          transactions: updated,
        },
      });
    }

    if (method === 'POST' && isTransactionsPath && body?.transaction != null) {
      createdCount += 1;
      const id = `created-${createdCount}`;
      const {subtransactions: lines, ...fields} = body.transaction;
      const transaction: FakeTransaction = {
        ...makeFakeTransaction({
          import_id: null,
          payee_id: null,
          payee_name: null,
        }),
        ...fields,
        id,
        subtransactions: makeSubtransactions(id, lines ?? []),
      };
      store.set(id, transaction);
      return jsonResponse(201, {
        data: {server_knowledge: 1, transaction, transaction_ids: [id]},
      });
    }

    throw new Error(`[fakeYnab] unexpected request: ${method} ${path}`);
  };

  const fakeFetch = async (
    input: Request | URL | string,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const request: FakeRequest = {
      body:
        typeof init.body === 'string'
          ? (JSON.parse(init.body) as FakeRequestBody)
          : null,
      method: (init.method ?? 'GET').toUpperCase(),
      path: url.pathname.replace(/^\/v1/, ''),
    };
    requests.push(request);

    const failure = config.failWith?.(request) ?? null;
    if (typeof failure === 'number') {
      return errorResponse(failure, 'refused by the test');
    }
    if (failure === 'network-error') {
      throw new TypeError('Failed to fetch');
    }

    const response = handleRequest(request, url.searchParams);
    if (failure === 'answer-lost') {
      throw new TypeError('Failed to fetch');
    }
    return response;
  };

  globalThis.fetch = fakeFetch;

  return {
    config,
    getTransactions,
    requests,
    updateTransaction: (id, changes) => {
      const transaction = getExisting(id);
      if (transaction == null) {
        throw new Error(`[fakeYnab] there is no transaction ${id}`);
      }
      Object.assign(transaction, changes);
    },
  };
}
