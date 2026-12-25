/**
 * Take back a change of a memo, and keep what was written into it since.
 *
 * @param current - the memo in YNAB now
 * @param written - the memo as the update wrote it
 * @param previous - the memo from before the update
 * @param maxLength - no longer than this, unless it was longer already
 * @returns the new memo, or null when the change cannot be taken back safely
 */
export default function restoreMemo({
  current,
  maxLength,
  previous,
  written,
}: {
  current: string | null | undefined;
  maxLength: number;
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
    const textAfter = currentText.slice(position + label.length);
    if (
      label.length === 0 ||
      position === -1 ||
      // The last word of the label goes on, so it is not the label any more
      /^[\p{L}\p{N}]/u.test(textAfter)
    ) {
      return null;
    }
    const memo = [currentText.slice(0, position).trim(), textAfter.trim()]
      .filter((part) => part.length > 0)
      .join(' ');
    return {memo: memo.length > 0 ? memo : null};
  }

  // The update was an undo, which took a label out: put it back at the end
  if (previousText.startsWith(writtenText)) {
    const label = previousText.slice(writtenText.length).trim();
    if (currentText.includes(label)) {
      return {memo: current ?? null};
    }
    const memo = `${currentText} ${label}`.trim();
    return memo.length > maxLength ? null : {memo};
  }

  return null;
}
