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
    expect(restoreMemo({current, maxLength: 200, previous, written})).toEqual({
      memo: expected,
    });
  });

  it('does not put a label back that is there already', () => {
    const label = 'note ✳️ Hose';
    expect(
      restoreMemo({
        current: label,
        maxLength: 200,
        previous: label,
        written: 'note',
      }),
    ).toEqual({memo: label});
  });

  it.each([
    ['a part of the label is gone', 'note', 'note ✳️ Hose', 'note ✳️ Ho'],
    ['the last word goes on', 'note', 'note ✳️ Hose', 'note ✳️ Hoses and more'],
    [
      'there is no room to put it back',
      `✳️ ${'x'.repeat(190)}`,
      null,
      'some new words',
    ],
  ])('leaves the memo alone: %s', (_name, previous, written, current) => {
    expect(
      restoreMemo({current, maxLength: 200, previous, written}),
    ).toBeNull();
  });
});
