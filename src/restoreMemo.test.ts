import restoreMemo from './restoreMemo';

describe('restoreMemo', () => {
  it.each([
    // [previous, written, current, expected]
    [
      'the memo is as the sync left it',
      'note',
      'note ✳️ Hose',
      'note ✳️ Hose',
      'note',
    ],
    ['there was no memo', null, '✳️ Hose', '✳️ Hose', null],
    ['there was an empty memo', '', '✳️ Hose', '✳️ Hose', ''],
    [
      'words after the label',
      'note',
      'note ✳️ Hose',
      'note ✳️ Hose for Bo',
      'note for Bo',
    ],
    ['words before the label', 'note', 'note ✳️ Hose', 'new ✳️ Hose', 'new'],
    ['the own words were removed', 'note', 'note ✳️ Hose', '✳️ Hose', null],
    [
      'an undo is undone after a change',
      'note ✳️ Hose',
      'note',
      'note 2',
      'note 2 ✳️ Hose',
    ],
  ])('%s', (_name, previous, written, current, expected) => {
    expect(restoreMemo({current, previous, written})).toEqual({memo: expected});
  });

  it('says so when the label is not there any more', () => {
    expect(
      restoreMemo({
        current: 'note ✳️ Ho',
        previous: 'note',
        written: 'note ✳️ Hose',
      }),
    ).toBeNull();
  });
});
