import getSinceDate from './getSinceDate';
import {makeLabel} from './testUtils/labelTestUtils';

describe('getSinceDate', () => {
  it('goes back to 10 days before the oldest label', () => {
    expect(
      getSinceDate([
        makeLabel({date: '2020-03-20'}),
        makeLabel({date: '2020-03-15'}),
        makeLabel({date: 'not a date'}),
      ]),
    ).toBe('2020-03-05');
  });

  it('is not known without labels', () => {
    expect(getSinceDate([])).toBeNull();
    expect(getSinceDate([makeLabel({date: ''})])).toBeNull();
  });
});
