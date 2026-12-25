import type {UpdateLogChunkV1} from './Sync';

import Button from '@mui/joy/Button';
import List from '@mui/joy/List';
import ListDivider from '@mui/joy/ListDivider';
import ListItem from '@mui/joy/ListItem';
import ListItemContent from '@mui/joy/ListItemContent';
import ListItemDecorator from '@mui/joy/ListItemDecorator';
import Typography from '@mui/joy/Typography';
import React from 'react';

import {getPrettyDateTimeStringWithSeconds} from './DateUtils';
import isNonNullable from './isNonNullable';
import {UPDATE_TYPE_PRETTY_STRING} from './Sync';
import {
  didSplitTransactions,
  getLogsLeftToUndo,
  getUndoableUpdateIDs,
  getUndoFailureMessage,
} from './UndoState';

type Props = {
  /** False while something is being written to YNAB, and when there is no connection */
  canUndoNow: boolean;
  onUndo: (chunk: UpdateLogChunkV1) => void;
  updateChunks: UpdateLogChunkV1[];
  /** The update that is being undone right now */
  updateIDBeingUndone: string | null;
};

export default function UpdateLogList({
  canUndoNow,
  onUndo,
  updateChunks,
  updateIDBeingUndone,
}: Props) {
  const undoableUpdateIDs = getUndoableUpdateIDs(updateChunks);

  return (
    <List>
      {updateChunks.map((chunk, i) => {
        const succeededCount = chunk.logs.filter(
          (log) => log.updateSucceeded,
        ).length;

        const leftToUndoCount = getLogsLeftToUndo(chunk, updateChunks).length;
        const isPartlyUndone =
          leftToUndoCount > 0 && leftToUndoCount < succeededCount;

        const messages = [
          ...chunk.logs.map(getUndoFailureMessage),
          chunk.stoppedEarlyReason,
          didSplitTransactions(chunk)
            ? chunk.revertSourceInfo == null
              ? 'To undo a split, the transaction is replaced with a copy that has no import number from your bank.'
              : 'The new copies have no import number from your bank. If the same amount is imported within 10 days, check that YNAB did not merge the two.'
            : null,
        ].filter(isNonNullable);

        return (
          <React.Fragment key={chunk.updateID}>
            <ListItem key={chunk.updateID}>
              <ListItemContent>
                <Typography level="title-sm">{`${
                  UPDATE_TYPE_PRETTY_STRING[chunk.type]
                }${
                  chunk.revertSourceInfo != null
                    ? ` ${getPrettyDateTimeStringWithSeconds(
                        new Date(chunk.revertSourceInfo.timestamp),
                      )}`
                    : ''
                } ${chunk.logs.length} labels`}</Typography>

                <Typography level="body-sm">{`${succeededCount} of ${chunk.logs.length} updates successful`}</Typography>

                {isPartlyUndone && (
                  <Typography level="body-sm">{`${leftToUndoCount} not undone yet`}</Typography>
                )}

                {messages.map((message) => (
                  <Typography key={message} level="body-sm">
                    {message}
                  </Typography>
                ))}

                <Typography level="body-sm" noWrap>
                  {getPrettyDateTimeStringWithSeconds(
                    new Date(chunk.timestamp),
                  )}
                </Typography>
              </ListItemContent>
              <ListItemDecorator>
                <Button
                  disabled={
                    !canUndoNow || !undoableUpdateIDs.has(chunk.updateID)
                  }
                  loading={chunk.updateID === updateIDBeingUndone}
                  onClick={() => onUndo(chunk)}
                  size="sm">
                  Undo
                </Button>
              </ListItemDecorator>
            </ListItem>
            {i !== updateChunks.length - 1 && <ListDivider />}
          </React.Fragment>
        );
      })}
    </List>
  );
}
