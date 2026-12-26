import createExclusiveRunner from './createExclusiveRunner';

describe('createExclusiveRunner', () => {
  it('refuses a second task while the first one is running', async () => {
    const run = createExclusiveRunner();
    const started: string[] = [];
    let finishFirst: () => void = () => {};

    const first = run(async () => {
      started.push('first');
      await new Promise<void>((resolve) => {
        finishFirst = resolve;
      });
    });
    const second = await run(async () => {
      started.push('second');
    });
    expect(second).toBe(false);

    finishFirst();
    expect(await first).toBe(true);
    expect(started).toEqual(['first']);
  });

  it('accepts a new task after one that failed', async () => {
    const run = createExclusiveRunner();
    await expect(
      run(async () => {
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');
    expect(await run(async () => {})).toBe(true);
  });
});
