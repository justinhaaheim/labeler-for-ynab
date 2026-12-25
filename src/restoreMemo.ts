/**
 * Take back a change of a memo, and keep what was written into it since.
 *
 * @param current - the memo in YNAB now
 * @param written - the memo as the update wrote it
 * @param previous - the memo from before the update
 * @returns the new memo, or null when the change cannot be found in the current one
 */
export default function restoreMemo({
  current,
  previous,
  written,
}: {
  current: string | null | undefined;
  previous: string | null | undefined;
  written: string | null | undefined;
}): {memo: string | null} | null {
  const currentText = (current ?? '').trim();
  const previousText = (previous ?? '').trim();
  const writtenText = (written ?? '').trim();

  if (currentText === writtenText) {
    return {memo: previous ?? null};
  }

  // The update added a label: take out exactly that text
  if (writtenText.startsWith(previousText)) {
    const label = writtenText.slice(previousText.length).trim();
    const position = currentText.lastIndexOf(label);
    if (label.length === 0 || position === -1) {
      return null;
    }
    const memo = [
      currentText.slice(0, position).trim(),
      currentText.slice(position + label.length).trim(),
    ]
      .filter((part) => part.length > 0)
      .join(' ');
    return {memo: memo.length > 0 ? memo : null};
  }

  // The update was an undo, which took a label out: put it back at the end
  if (previousText.startsWith(writtenText)) {
    const label = previousText.slice(writtenText.length).trim();
    return {memo: `${currentText} ${label}`.trim()};
  }

  return null;
}
