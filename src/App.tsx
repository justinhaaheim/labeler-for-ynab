import type {ConverterOptionsConfig} from './Converters';
import type {ParsedLabelsTyped} from './LabelParser';
import type {StandardTransactionTypeWithLabelElements} from './LabelTypes';
import type {LabelTransactionMatchFinalized} from './Matching';
import type {LabelSyncFilterConfig} from './matchLabels';
import type {UpdateLogChunkV1} from './Sync';
import type {YNABErrorType} from './YnabHelpers';
import type * as ynab from 'ynab';

import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import RemoveCircleOutlineRoundedIcon from '@mui/icons-material/RemoveCircleOutlineRounded';
import Box from '@mui/joy/Box';
import Button from '@mui/joy/Button';
import Card from '@mui/joy/Card';
import CardActions from '@mui/joy/CardActions';
import CardContent from '@mui/joy/CardContent';
import CardOverflow from '@mui/joy/CardOverflow';
import Checkbox from '@mui/joy/Checkbox';
import CircularProgress from '@mui/joy/CircularProgress';
import Divider from '@mui/joy/Divider';
import FormControl from '@mui/joy/FormControl';
import FormLabel from '@mui/joy/FormLabel';
import Grid from '@mui/joy/Grid';
import List from '@mui/joy/List';
import ListItem from '@mui/joy/ListItem';
// import ListItemButton from '@mui/joy/ListItemButton';
import Option from '@mui/joy/Option';
import Radio from '@mui/joy/Radio';
import RadioGroup from '@mui/joy/RadioGroup';
import Select from '@mui/joy/Select';
// import Button from '@mui/joy/Button';
import Sheet from '@mui/joy/Sheet';
import Snackbar from '@mui/joy/Snackbar';
import Stack from '@mui/joy/Stack';
import {useColorScheme} from '@mui/joy/styles';
import Typography from '@mui/joy/Typography';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import packageJson from '../package.json';
import ColorSchemeToggle from './ColorSchemeToggle';
import config from './config.json';
import {
  convertParsedLabelsToStandardTransaction,
  convertYnabTransactionToStandardTransactionWithLabelElements,
} from './Converters';
import createExclusiveRunner from './createExclusiveRunner';
import {getDateTimeString, getTimePrettyString} from './DateUtils';
import FinalizedMatchesDataGrid from './FinalizedMatchesDataGrid';
import {getIsDevMode} from './Flags';
import {getBooleanParamFlag} from './getParamFlag';
import getSinceDate from './getSinceDate';
import initiateUserJSONDownload from './initiateUserJSONDownlaod';
import InputFileUpload from './InputFileUpload';
import {renderStandardTransactionFromLabelElements} from './LabelElements';
import {matchLabels} from './matchLabels';
import NewTransactionDataGrid from './NewTransactionDataGrid';
import {
  syncLabelsToYnab,
  undoSyncLabelsToYnab,
  YNAB_MAX_MEMO_LENGTH,
} from './Sync';
import TransactionDataGrid from './TransactionDataGrid';
import UpdateLogList from './UpdateLogList';
import {downloadAllBudgetData} from './YNABExport';
import {
  budgetCompareFunctionForSort,
  clearTokenStorage,
  getRemainingServerRequests,
  getYNABApi,
  getYNABErrorHandler,
  getYNABErrorMessage,
  isYNABAuthError,
  mayHaveBeenSaved,
} from './YnabHelpers';

const UNDERSCORE_STRING = '__';

function App() {
  const {mode} = useColorScheme();

  const enableBudgetExport = getBooleanParamFlag('enableExport', false);
  // Add ?oldMatching=1 to the address to go back to the old rules
  const useOldMatchingRules = getBooleanParamFlag('oldMatching', false);

  const [_ynabToken, setYnabToken] = useState<string | null>(null);
  const [ynabTokenExpirationTimestamp, setYnabTokenExpirationTimestamp] =
    useState<number | null>(null);
  const [ynabApi, setYnabApi] = useState<ynab.API | null>(null);
  const [ynabAuthError, setYnabAuthError] = useState<boolean>(false);
  const [ynabTokenUnavailable, setYNABTokenUnavailable] =
    useState<boolean>(false);
  const tokenExpirationTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);

  const onAuthError = useCallback((error?: YNABErrorType) => {
    console.warn('🚫 YNAB authentication error:', error);
    setYnabAuthError(true);
    setYnabApi(null);
    setYnabToken(null);
    setYnabTokenExpirationTimestamp(null);

    clearTokenStorage();

    if (tokenExpirationTimeoutRef.current != null) {
      clearTimeout(tokenExpirationTimeoutRef.current);
      tokenExpirationTimeoutRef.current = null;
    }
  }, []);

  const [errorToShow, setErrorToShow] = useState<{
    detail: string;
    title: string;
  } | null>(null);

  const onYNABError = useCallback(
    (title: string, error: unknown, advice: string) => {
      getYNABErrorHandler(onAuthError)(error);

      // An expired authorization has its own message
      if (!isYNABAuthError(error)) {
        setErrorToShow({
          detail: `${getYNABErrorMessage(error)} ${advice}`.trim(),
          title,
        });
      }
    },
    [onAuthError],
  );

  const onYNABWriteError = useCallback(
    (title: string, error: unknown) => {
      onYNABError(
        title,
        error,
        mayHaveBeenSaved(error)
          ? 'Look in YNAB whether anything was changed before you try again.'
          : '',
      );
    },
    [onYNABError],
  );

  // Attempt to get the YNAB token
  if (ynabApi == null && ynabTokenUnavailable === false) {
    console.debug('📡 Initializing YNAB API: Looking for token...');
    const {token, tokenExpirationTimestamp, api: newApi} = getYNABApi();
    // console.debug({newApi, token, tokenExpirationTimestamp});

    if (token != null && newApi != null) {
      setYnabToken(token);
      setYnabApi(newApi);
      setYnabTokenExpirationTimestamp(tokenExpirationTimestamp);

      if (tokenExpirationTimestamp != null) {
        const delayMS = tokenExpirationTimestamp - Date.now();
        tokenExpirationTimeoutRef.current = setTimeout(() => {
          console.log('⏰ YNAB token has expired');
          onAuthError();
        }, delayMS);
      } else {
        console.warn(
          '⏰ YNAB token has no expiration timestamp. This should not happen',
        );
      }
    } else {
      console.warn('📡🚫 Unable to connect to YNAB: No token.');
      setYNABTokenUnavailable(true);
    }
  }

  const [isBudgetExportInProgress, setIsBudgetExportInProgress] =
    useState<boolean>(false);
  const [isYNABSyncInProgress, setIsYNABSyncInProgress] =
    useState<boolean>(false);
  const [updateIDBeingUndone, setUpdateIDBeingUndone] = useState<string | null>(
    null,
  );
  // A sync and an undo must never run at the same time, and neither may run twice
  const [runWriteExclusively] = useState(createExclusiveRunner);
  const isWriteInProgress = isYNABSyncInProgress || updateIDBeingUndone != null;

  const [budgets, setBudgets] = useState<ynab.BudgetSummary[] | null>(null);
  const [selectedBudgetID, setSelectedBudgetID] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<ynab.Account[] | null>(null);
  const [selectedAccountID, setSelectedAccountID] = useState<string | null>(
    null,
  );

  const [transactions, setTransactions] = useState<
    ynab.TransactionDetail[] | null
  >(null);

  const [amazonConfig, setAmazonConfig] = useState<ConverterOptionsConfig>({
    includeLinks: true,
    linkType: 'plain',
    shortenLinks: true,
  });

  const [labelData, setLabelData] = useState<ParsedLabelsTyped | null>(null);
  const labelsWithLabelElements = useMemo<
    StandardTransactionTypeWithLabelElements[] | null
  >(() => {
    if (labelData != null) {
      // Take the raw data that was parsed and determine the best label from it
      return convertParsedLabelsToStandardTransaction(labelData, {
        amazonConfig: amazonConfig,
      });
    }
    return null;
  }, [amazonConfig, labelData]);

  // Show what is in YNAB now. The count also replaces a request that is still
  // running, because it may have been answered before the last change.
  const [transactionsReadCount, setTransactionsReadCount] = useState(0);
  const readTransactionsAgain = () => {
    setTransactions(null);
    setTransactionsReadCount((prev) => prev + 1);
  };

  const sinceDate = useMemo(
    () => getSinceDate(labelsWithLabelElements ?? []),
    [labelsWithLabelElements],
  );

  const [labelSyncFilterConfig, setLabelSyncFilterConfig] =
    useState<LabelSyncFilterConfig>({
      omitAlreadyApproved: true,
      omitAlreadyCategorized: false,
      omitNonemptyMemo: false,
      omitReconciled: true,
      // The old rules would give the label to another transaction
      omitSuspectedAlreadyLabeled: !useOldMatchingRules,
    });

  const [labelPrefixNotDeferred, setLabelPrefixNotDeferred] =
    useState<string>('');
  const labelPrefix = useDeferredValue(labelPrefixNotDeferred);

  const [updateLogsList, setUpdateLogsList] = useState<UpdateLogChunkV1[]>([]);

  const [showAllLabelsAndTransactions, setShowAllLabelsAndTransactions] =
    useState<boolean>(true);

  const finalizedMatches = useMemo<LabelTransactionMatchFinalized[]>(
    () =>
      labelsWithLabelElements == null || transactions == null
        ? []
        : matchLabels({
            filterConfig: labelSyncFilterConfig,
            labels: labelsWithLabelElements,
            prefix: labelPrefix,
            transactions,
            useOldRules: useOldMatchingRules,
          }),
    [
      labelPrefix,
      labelSyncFilterConfig,
      labelsWithLabelElements,
      transactions,
      useOldMatchingRules,
    ],
  );

  const successfulMatchesCount = finalizedMatches.filter(
    (match) => match.transactionMatch != null,
  ).length;
  const skippedMatchesCount = finalizedMatches.filter(
    (match) => match.skippedTransaction != null,
  ).length;
  const warningsCount = finalizedMatches.filter(
    (match) => match.warnings.length > 0,
  ).length;
  const isMatchingDone =
    labelsWithLabelElements != null && transactions != null;

  /////////////////////////////////////////////////
  // Effects
  /////////////////////////////////////////////////

  useEffect(() => {
    if (ynabApi != null && budgets == null) {
      (async function () {
        console.debug('📡 Fetching budgets data...');
        try {
          const budgetsResponse = await ynabApi.budgets.getBudgets();
          console.debug('📡 Budget data received', budgetsResponse);
          setBudgets(
            budgetsResponse.data.budgets.sort(budgetCompareFunctionForSort),
          );
        } catch (error: unknown) {
          onYNABError(
            'Your budgets could not be loaded',
            error,
            'Reload the page to try again.',
          );
        }
      })();
    }
  }, [budgets, onYNABError, ynabApi]);

  useEffect(() => {
    // An answer that arrives after another choice was made must be ignored
    let isCurrent = true;
    if (ynabApi != null && selectedBudgetID != null && accounts == null) {
      (async function () {
        console.debug('📡 Fetching accounts data...');
        try {
          const accountsResponse =
            await ynabApi.accounts.getAccounts(selectedBudgetID);
          console.debug('📡 Accounts data received', accountsResponse);
          if (isCurrent) {
            setAccounts(accountsResponse.data.accounts);
          }
        } catch (error: unknown) {
          if (!isCurrent) {
            return;
          }
          // Clear the choice, so that it can be made again
          setSelectedBudgetID(null);
          onYNABError(
            'The accounts could not be loaded',
            error,
            'Choose the budget again to try again.',
          );
        }
      })();
    }
    return () => {
      isCurrent = false;
    };
  }, [accounts, onYNABError, selectedBudgetID, ynabApi]);

  useEffect(() => {
    // An answer that arrives after another choice was made must be ignored
    let isCurrent = true;
    if (
      ynabApi != null &&
      selectedBudgetID != null &&
      selectedAccountID != null &&
      transactions == null
    ) {
      (async function () {
        try {
          console.debug('📡 Fetching transactions data...');
          const transactionsResponse =
            await ynabApi.transactions.getTransactionsByAccount(
              selectedBudgetID,
              selectedAccountID,
              sinceDate ?? undefined,
            );
          const transactions = transactionsResponse.data.transactions;
          console.debug(`${transactions.length} transactions fetched`);
          console.debug('transactions:', transactions);
          if (isCurrent) {
            setTransactions(transactions);
          }
        } catch (error: unknown) {
          if (!isCurrent) {
            return;
          }
          // Clear the choice, so that it can be made again
          setSelectedAccountID(null);
          onYNABError(
            'The transactions could not be loaded',
            error,
            'Choose the account again to try again.',
          );
        }
      })();
    }
    return () => {
      isCurrent = false;
    };
  }, [
    onYNABError,
    selectedAccountID,
    selectedBudgetID,
    sinceDate,
    transactions,
    transactionsReadCount,
    ynabApi,
  ]);

  // Other labels can need older transactions
  useEffect(() => {
    if (sinceDate != null) {
      setTransactions(null);
    }
  }, [sinceDate]);

  /////////////////////////////////////////////////
  // Functions
  /////////////////////////////////////////////////

  // This builds a URI to get an access token from YNAB
  // https://api.ynab.com/#outh-applications
  const authorizeWithYNAB = useCallback<
    React.MouseEventHandler<HTMLAnchorElement>
  >((e) => {
    e.preventDefault();

    const redirectUri = new URL(window.location.href);
    // Remove the token from the url
    redirectUri.hash = '';

    const uri = `https://app.ynab.com/oauth/authorize?client_id=${
      config.clientId
    }&redirect_uri=${redirectUri.toString()}&response_type=token`;
    // TODO: Use history api
    window.location.replace(uri);
  }, []);

  const onSync = () =>
    runWriteExclusively(async () => {
      if (
        ynabApi == null ||
        selectedBudgetID == null ||
        selectedAccountID == null
      ) {
        console.error('[Sync labels] No connection, budget or account');
        return;
      }
      setIsYNABSyncInProgress(true);
      setErrorToShow(null);
      try {
        const result = await syncLabelsToYnab({
          accountID: selectedAccountID,
          budgetID: selectedBudgetID,
          finalizedMatches: finalizedMatches,
          ynabAPI: ynabApi,
        });
        if (result.type === 'synced') {
          const {stoppedEarlyReason} = result.updateLogs;
          setUpdateLogsList((prev) => [...prev, result.updateLogs]);
          if (stoppedEarlyReason != null) {
            setErrorToShow({
              detail: stoppedEarlyReason,
              title: 'YNAB did not confirm the sync',
            });
            // Reading the transactions has just failed as well
            return;
          }
        } else {
          setErrorToShow({
            detail: `Changed in YNAB since this page read them: ${result.changedCount} of the matched transactions. The page now reads them again. Check the table, then press Sync again.`,
            title: 'Nothing was written',
          });
        }
        readTransactionsAgain();
      } catch (error: unknown) {
        console.error('📡❌ Error syncing labels to YNAB.', error);
        onYNABWriteError('The sync failed', error);
      } finally {
        setIsYNABSyncInProgress(false);
      }
    });

  const onUndo = (updateLogChunk: UpdateLogChunkV1) =>
    runWriteExclusively(async () => {
      if (ynabApi == null) {
        console.error('📡❌ ynabApi is nullish. Unable to undo.');
        return;
      }
      setUpdateIDBeingUndone(updateLogChunk.updateID);
      setErrorToShow(null);
      try {
        const undoLogs = await undoSyncLabelsToYnab({
          allUpdateLogChunks: updateLogsList,
          updateLogChunk,
          ynabAPI: ynabApi,
        });
        setUpdateLogsList((prev) => [...prev, undoLogs]);

        const failedLog = undoLogs.logs.find((log) => log.error != null);
        if (failedLog != null) {
          onYNABError(
            'The undo is not complete',
            failedLog.error,
            'The list of updates says what to do.',
          );
        }
        if (
          undoLogs.logs.some(
            (log) =>
              log.updateSucceeded || log.undoFailure === 'original-not-deleted',
          )
        ) {
          readTransactionsAgain();
        }
      } catch (error: unknown) {
        console.error('📡❌ Error undoing the YNAB label sync.', error);
        onYNABWriteError('The undo failed', error);
      } finally {
        setUpdateIDBeingUndone(null);
      }
    });

  const cardStyle = useMemo(() => ({width: '100%'}), []);

  return (
    <>
      <Box
        component="main"
        role="main"
        sx={{
          alignItems: 'center',
          display: 'flex',
          flexDirection: 'column',
          // Needed?
          // justifyContent: 'center',
          minHeight: '100dvh',
          position: 'relative',
        }}>
        <Sheet
          sx={{
            margin: {sm: 3, xs: 2},
            paddingX: {sm: 5, xs: 2},
            paddingY: {sm: 8, xs: 6},
          }}
          variant="plain">
          <Stack alignItems="center" spacing={{sm: 3, xs: 7}}>
            <Box
            // sx={{alignItems: 'flex-end', display: 'flex', width: '100%'}}
            >
              <ColorSchemeToggle />
            </Box>

            <Box>
              <Typography level="h1" sx={{marginBottom: 2}}>
                Transaction Labeler for YNAB
              </Typography>
            </Box>

            <Grid
              container
              spacing={4}
              sx={{
                /**
                 * This means that the grid item below this will actually render on top of this,
                 * which is what we want. Status should be on the right side on wide screens, and at the
                 * top on small screens
                 */
                flexWrap: 'wrap-reverse',
              }}>
              <Grid sm={6} xs={12}>
                <Stack alignItems="start" spacing={{sm: 3, xs: 7}}>
                  <Card sx={cardStyle}>
                    <Box sx={{mb: 1}}>
                      <Typography level="title-md">
                        Step 1: Connect to YNAB
                      </Typography>
                      <Typography level="body-sm">
                        Authorize access to your YNAB account, or reconnect if
                        you've already provided the initial authorization.
                      </Typography>
                    </Box>
                    <Divider />
                    <Stack alignItems="start" spacing={2} sx={{my: 1}}>
                      <Box>
                        <Button
                          disabled={ynabApi != null}
                          onClick={authorizeWithYNAB}
                          variant="solid">
                          Authorize with YNAB
                        </Button>
                      </Box>

                      {getIsDevMode() && (
                        <Box>
                          <Button
                            onClick={() => {
                              if (ynabApi == null) {
                                console.warn('ynabApi is null.');
                                return;
                              }
                              console.debug(
                                'Checking for remaining requests from API',
                              );
                              getRemainingServerRequests(ynabApi);
                            }}
                            variant="solid">
                            Test Connection
                          </Button>
                        </Box>
                      )}
                    </Stack>
                  </Card>

                  <Card sx={cardStyle}>
                    <Box sx={{mb: 1}}>
                      <Typography level="title-md">
                        Step 2: Select Budget & Account
                      </Typography>
                      <Typography level="body-sm">
                        Choose the budget and account to which you want to apply
                        the labels.
                      </Typography>
                    </Box>
                    <Divider />
                    <Stack alignItems="start" spacing={2} sx={{my: 1}}>
                      <Box sx={{minWidth: 240}}>
                        <FormControl
                          disabled={ynabApi == null || budgets == null}>
                          <FormLabel id="budget-selector-label-id">
                            Select your budget
                          </FormLabel>
                          <Select
                            id="budget-selector"
                            onChange={(
                              _event: React.SyntheticEvent | null,
                              newValue: string | null,
                            ) => {
                              const newBudgetID = newValue;
                              if (selectedBudgetID !== newBudgetID) {
                                console.debug(
                                  'New budgetID selected. Clearing accounts and transactions',
                                );
                                setSelectedAccountID(null);
                                setAccounts(null);
                                setTransactions(null);
                                setSelectedBudgetID(newBudgetID);
                              }
                            }}
                            placeholder="Select budget..."
                            value={selectedBudgetID}>
                            {budgets?.map((budget) => (
                              <Option key={budget.id} value={budget.id}>
                                {budget.name}
                              </Option>
                            ))}
                          </Select>
                        </FormControl>
                      </Box>

                      {enableBudgetExport &&
                        ynabApi != null &&
                        selectedBudgetID != null && (
                          <Box>
                            <Button
                              disabled={
                                ynabApi == null || selectedBudgetID == null
                              }
                              onClick={async () => {
                                setIsBudgetExportInProgress(true);
                                try {
                                  await downloadAllBudgetData({
                                    budgetID: selectedBudgetID,
                                    ynabApi,
                                  });
                                } catch (error: unknown) {
                                  console.error(
                                    'Error downloading budget data',
                                    error,
                                  );
                                }
                                setIsBudgetExportInProgress(false);
                              }}
                              startDecorator={
                                isBudgetExportInProgress ? (
                                  <CircularProgress variant="solid" />
                                ) : null
                              }
                              variant="solid">
                              Download Full Budget Backup (json)
                            </Button>
                          </Box>
                        )}

                      <Box sx={{minWidth: 240}}>
                        <FormControl
                          disabled={
                            ynabApi == null ||
                            selectedBudgetID == null ||
                            accounts == null
                          }>
                          <FormLabel id="account-selector-label-id">
                            Select your account
                          </FormLabel>
                          <Select
                            onChange={(
                              _event: React.SyntheticEvent | null,
                              newValue: string | null,
                            ) => {
                              const newAccountID = newValue;
                              if (selectedAccountID !== newAccountID) {
                                console.debug(
                                  'New accountID selected. Clearing transactions',
                                );
                                setTransactions(null);
                                setSelectedAccountID(newAccountID);
                              }
                            }}
                            placeholder="Select account..."
                            value={selectedAccountID}>
                            {accounts?.map((account) => (
                              <Option key={account.id} value={account.id}>
                                {account.name}
                              </Option>
                            ))}
                          </Select>
                        </FormControl>
                      </Box>
                    </Stack>
                  </Card>

                  <InputFileUpload
                    cardStyle={cardStyle}
                    labelCount={labelsWithLabelElements?.length ?? null}
                    onLabelPrefixChange={setLabelPrefixNotDeferred}
                    onNewLabelData={setLabelData}>
                    {labelData?._type === 'amazon' && (
                      <Stack alignItems="start" spacing={2} sx={{my: 1}}>
                        <Box role="group">
                          <Typography component="legend">
                            Amazon Options
                          </Typography>
                          <List size="sm">
                            <ListItem>
                              <Checkbox
                                checked={amazonConfig.includeLinks}
                                label="Include Amazon order links"
                                onChange={(
                                  e: React.ChangeEvent<HTMLInputElement>,
                                ) =>
                                  setAmazonConfig((prev) => ({
                                    ...prev,
                                    includeLinks: e.target.checked,
                                  }))
                                }
                              />
                            </ListItem>

                            {amazonConfig.includeLinks && (
                              <>
                                <ListItem sx={{ml: 4}}>
                                  <FormControl>
                                    <RadioGroup
                                      onChange={(
                                        event: React.ChangeEvent<HTMLInputElement>,
                                      ) => {
                                        setAmazonConfig((prev) => ({
                                          ...prev,
                                          linkType: event.target
                                            .value as ConverterOptionsConfig['linkType'],
                                        }));
                                      }}
                                      value={amazonConfig.linkType}>
                                      <Stack
                                        direction="row"
                                        flexWrap="wrap"
                                        spacing={2}
                                        useFlexGap>
                                        <Radio
                                          label="Plain Links"
                                          value="plain"
                                        />
                                        <Radio
                                          label="Markdown Links"
                                          value="markdown"
                                        />
                                      </Stack>
                                    </RadioGroup>
                                  </FormControl>
                                </ListItem>

                                <ListItem sx={{ml: 4, pb: 2}}>
                                  <Checkbox
                                    checked={amazonConfig.shortenLinks}
                                    label="Shorten links (experimental)"
                                    onChange={(
                                      e: React.ChangeEvent<HTMLInputElement>,
                                    ) =>
                                      setAmazonConfig((prev) => ({
                                        ...prev,
                                        shortenLinks: e.target.checked,
                                      }))
                                    }
                                  />
                                </ListItem>
                              </>
                            )}
                          </List>
                        </Box>
                      </Stack>
                    )}
                  </InputFileUpload>

                  <Card sx={cardStyle}>
                    <Box sx={{mb: 1}}>
                      <Typography level="title-md">
                        Step 4: Sync Labels to YNAB
                      </Typography>
                      <Typography level="body-sm">
                        This will update the relevant YNAB transactions with the
                        labels you provided. You can undo it until you reload or
                        leave this page. Download your update logs after syncing
                        to keep a record of what was there before.
                      </Typography>
                    </Box>
                    <Divider />
                    <Stack alignItems="start" spacing={2} sx={{my: 1}}>
                      <Box role="group">
                        <Typography component="legend">
                          Do not apply labels to...
                        </Typography>
                        <List size="sm">
                          <ListItem>
                            <Checkbox
                              checked={labelSyncFilterConfig.omitNonemptyMemo}
                              label="Transactions With Non-empty Memo Fields"
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                setLabelSyncFilterConfig((prev) => ({
                                  ...prev,
                                  omitNonemptyMemo: e.target.checked,
                                }))
                              }
                            />
                          </ListItem>
                          <ListItem>
                            <Checkbox
                              checked={
                                labelSyncFilterConfig.omitSuspectedAlreadyLabeled
                              }
                              label="Transactions That Already Appear To Have A Label"
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                setLabelSyncFilterConfig((prev) => ({
                                  ...prev,
                                  omitSuspectedAlreadyLabeled: e.target.checked,
                                }))
                              }
                            />
                          </ListItem>
                          <ListItem>
                            <Checkbox
                              checked={
                                labelSyncFilterConfig.omitAlreadyCategorized
                              }
                              label="Transactions That Are Already Categorized"
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                setLabelSyncFilterConfig((prev) => ({
                                  ...prev,
                                  omitAlreadyCategorized: e.target.checked,
                                }))
                              }
                            />
                          </ListItem>
                          <ListItem>
                            <Checkbox
                              checked={
                                labelSyncFilterConfig.omitAlreadyApproved
                              }
                              label="Transactions That Are Already Approved"
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                setLabelSyncFilterConfig((prev) => ({
                                  ...prev,
                                  omitAlreadyApproved: e.target.checked,
                                }))
                              }
                            />
                          </ListItem>
                          <ListItem>
                            <Checkbox
                              checked={labelSyncFilterConfig.omitReconciled}
                              label="Reconciled Transactions"
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                setLabelSyncFilterConfig((prev) => ({
                                  ...prev,
                                  omitReconciled: e.target.checked,
                                }))
                              }
                            />
                          </ListItem>
                        </List>
                      </Box>
                    </Stack>

                    <Divider />

                    <CardOverflow sx={{mt: '-12px'}}>
                      <CardActions sx={{alignSelf: 'flex-end', pt: 2}}>
                        <Stack spacing={2}>
                          {warningsCount > 0 && (
                            <Typography color="warning" level="body-sm">
                              {`${warningsCount} of ${finalizedMatches.length} labels have a warning. See the table below.`}
                            </Typography>
                          )}
                          <Stack direction="row" spacing={2}>
                            <Button
                              disabled={
                                ynabApi == null ||
                                transactions == null ||
                                transactions.length === 0 ||
                                labelsWithLabelElements == null ||
                                labelsWithLabelElements.length === 0 ||
                                successfulMatchesCount === 0 ||
                                selectedAccountID == null ||
                                selectedBudgetID == null ||
                                isWriteInProgress
                              }
                              onClick={onSync}
                              startDecorator={
                                isYNABSyncInProgress ? (
                                  <CircularProgress variant="solid" />
                                ) : null
                              }
                              variant="solid">
                              Sync labels to YNAB
                            </Button>
                          </Stack>

                          <Button
                            disabled={updateLogsList.length === 0}
                            onClick={() =>
                              initiateUserJSONDownload(
                                getDateTimeString() +
                                  '__YNAB-Labeler-update-logs.json',
                                updateLogsList,
                                {prettyFormat: true},
                              )
                            }>
                            Download update logs
                          </Button>
                        </Stack>
                      </CardActions>
                    </CardOverflow>
                  </Card>

                  <Box>
                    <Checkbox
                      checked={showAllLabelsAndTransactions}
                      label="Show label and transaction match details"
                      onChange={({
                        target: {checked},
                      }: React.ChangeEvent<HTMLInputElement>) =>
                        setShowAllLabelsAndTransactions(checked)
                      }
                    />
                  </Box>
                </Stack>
              </Grid>

              <Grid sm={6} xs={12}>
                <Card
                  color="primary"
                  invertedColors={mode === 'dark'}
                  size="lg"
                  sx={{
                    left: '1rem',
                    position: 'sticky',
                    top: '1rem',
                    width: 'fit-content',
                  }}
                  variant={mode === 'light' ? 'soft' : 'solid'}>
                  <CardContent>
                    <Typography level="title-lg" sx={{marginBottom: 2}}>
                      Status
                    </Typography>

                    <Box sx={{mb: 2, textAlign: 'start'}}>
                      {ynabApi != null ? (
                        <Typography
                          startDecorator={
                            <CheckCircleRoundedIcon
                              color="success"
                              fontSize="large"
                            />
                          }>
                          Connected to YNAB
                        </Typography>
                      ) : (
                        <Typography
                          startDecorator={
                            <RemoveCircleOutlineRoundedIcon
                              // @ts-ignore no overload matches this call. Don't know why it's complaining about this one
                              color="danger"
                              fontSize="large"
                            />
                          }>
                          Not Connected to YNAB
                        </Typography>
                      )}
                      {ynabTokenExpirationTimestamp != null && (
                        <Typography level="body-sm">{`Authorization expires at ${getTimePrettyString(
                          new Date(ynabTokenExpirationTimestamp),
                        )}`}</Typography>
                      )}
                    </Box>

                    <Box sx={{mb: 2, textAlign: 'start'}}>
                      <Typography>{`${
                        labelsWithLabelElements?.length ?? UNDERSCORE_STRING
                      } labels loaded`}</Typography>

                      <Typography>{`${
                        transactions?.length ?? UNDERSCORE_STRING
                      } YNAB transactions fetched`}</Typography>

                      <Typography>{`${
                        isMatchingDone
                          ? successfulMatchesCount
                          : UNDERSCORE_STRING
                      }/${
                        labelsWithLabelElements?.length ?? UNDERSCORE_STRING
                      } labels matched to a YNAB transaction`}</Typography>

                      {skippedMatchesCount > 0 && (
                        <Typography>{`${skippedMatchesCount} labels left out (the table says why)`}</Typography>
                      )}

                      <Typography>{`${
                        isMatchingDone
                          ? finalizedMatches.length -
                            successfulMatchesCount -
                            skippedMatchesCount
                          : UNDERSCORE_STRING
                      } labels had no match`}</Typography>

                      {useOldMatchingRules && (
                        <Typography color="warning">
                          The old matching rules are on (?oldMatching)
                        </Typography>
                      )}
                    </Box>

                    {updateLogsList.length > 0 && (
                      <Box mt={2}>
                        <Typography level="title-md" sx={{mb: 1}}>
                          Updates
                        </Typography>
                        <UpdateLogList
                          canUndoNow={ynabApi != null && !isWriteInProgress}
                          onUndo={onUndo}
                          updateChunks={updateLogsList}
                          updateIDBeingUndone={updateIDBeingUndone}
                        />
                      </Box>
                    )}
                  </CardContent>
                </Card>
              </Grid>
            </Grid>

            {
              // TODO: paginate and/or virtualize these lists to limit the cost of rerendering
              showAllLabelsAndTransactions && (
                <>
                  <Grid container spacing={2}>
                    <Grid xs={12}>
                      <Box sx={{padding: 1}}>
                        <Typography level="h3" sx={{mb: 1}}>
                          Finalized Matches
                        </Typography>

                        <Typography level="body-sm" sx={{mb: 3}}>
                          {
                            'This table shows the labels you provided, the matching YNAB transaction, and the combined YNAB memo + label.'
                          }
                        </Typography>

                        <Typography level="body-sm">{`${
                          finalizedMatches.length
                        } labels | ${
                          finalizedMatches.filter(
                            (m) => m.transactionMatch != null,
                          ).length
                        } labels matched to a YNAB transaction | ${
                          finalizedMatches.filter((m) => m.warnings.length > 0)
                            .length
                        } items with warnings`}</Typography>
                      </Box>

                      <Sheet>
                        <FinalizedMatchesDataGrid
                          finalizedMatches={finalizedMatches}
                          size="sm"
                        />
                      </Sheet>
                    </Grid>
                  </Grid>

                  {getIsDevMode() && (
                    <Grid container spacing={2}>
                      <Grid xs={6}>
                        <Typography level="h3" sx={{mb: 2}}>
                          Labels
                        </Typography>

                        <Typography>{`${
                          labelsWithLabelElements?.length ?? 0
                        } labels loaded`}</Typography>

                        {labelsWithLabelElements != null && (
                          <NewTransactionDataGrid
                            size="sm"
                            transactions={labelsWithLabelElements.map((l) =>
                              renderStandardTransactionFromLabelElements(
                                l,
                                YNAB_MAX_MEMO_LENGTH,
                              ),
                            )}
                          />
                        )}
                      </Grid>

                      <Grid xs={6}>
                        <Typography level="h3" sx={{mb: 2}}>
                          Transactions
                        </Typography>

                        <Typography>{`${
                          transactions?.length ?? 0
                        } transactions fetched`}</Typography>

                        {transactions != null && (
                          <TransactionDataGrid
                            size="sm"
                            transactions={transactions.map((t) =>
                              renderStandardTransactionFromLabelElements(
                                convertYnabTransactionToStandardTransactionWithLabelElements(
                                  t,
                                ),
                              ),
                            )}
                          />
                        )}
                      </Grid>
                    </Grid>
                  )}
                </>
              )
            }
          </Stack>
        </Sheet>

        <Typography
          component="div"
          level="body-xs"
          sx={{
            marginY: 1,
            opacity: 0.5,
          }}>
          {`v${packageJson.version}`}
        </Typography>
      </Box>

      <Snackbar
        anchorOrigin={{horizontal: 'right', vertical: 'bottom'}}
        color="danger"
        endDecorator={
          <Button
            color="danger"
            onClick={(e) => {
              setYnabAuthError(false);
              authorizeWithYNAB(e);
            }}
            size="sm"
            variant="soft">
            Reauthorize
          </Button>
        }
        invertedColors
        onClose={(_event, reason) => {
          if (reason === 'clickaway') {
            // Ignore clickaway
            return;
          }
          setYnabAuthError(false);
        }}
        open={ynabAuthError}
        sx={{maxWidth: '50%'}}
        variant="solid">
        <Box textAlign="start">
          <Typography level="title-md">
            YNAB authorization has expired. Please reauthorize.
          </Typography>
          <Typography level="body-sm">
            Note: you will lose any work on this page when you reauthorize.
            Please download update logs before leaving the page.
          </Typography>
        </Box>
      </Snackbar>

      <Snackbar
        anchorOrigin={{horizontal: 'right', vertical: 'bottom'}}
        color="danger"
        endDecorator={
          <Button
            color="danger"
            onClick={() => setErrorToShow(null)}
            size="sm"
            variant="soft">
            Close
          </Button>
        }
        invertedColors
        open={errorToShow != null && !ynabAuthError}
        sx={{maxWidth: '50%'}}
        variant="solid">
        <Box role="alert" textAlign="start">
          <Typography level="title-md">{errorToShow?.title}</Typography>
          <Typography level="body-sm">{errorToShow?.detail}</Typography>
        </Box>
      </Snackbar>
    </>
  );
}

export default App;
