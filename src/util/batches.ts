/**
 * Run `task` on `items` in batches of `size`, up to `parallel` batches at once.
 * When a batch fails, no more are started and its error is thrown.
 */
export async function inBatches<T>(
  items: readonly T[],
  { size, parallel }: { size: number; parallel: number },
  task: (batch: T[]) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const batch = items.slice(next, next + size);
      next += size;
      try {
        await task(batch);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
}
