/**
 * @template Item
 * @returns {{iterable: AsyncIterable<Item>, push: (item: Item) => void, close: () => void}}
 */
export function createInputQueue() {
  /** @type {Item[]} */
  const buffer = [];
  let closed = false;
  let wake = () => {};

  async function* drain() {
    for (;;) {
      if (buffer.length > 0) {
        yield /** @type {Item} */ (buffer.shift());
      } else if (closed) {
        return;
      } else {
        await new Promise((resolve) => {
          wake = () => resolve(undefined);
        });
      }
    }
  }

  return {
    iterable: drain(),
    push(item) {
      if (closed) {
        throw new Error('Input queue is closed');
      }
      buffer.push(item);
      wake();
    },
    close() {
      closed = true;
      wake();
    },
  };
}
