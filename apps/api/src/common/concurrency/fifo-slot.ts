interface Waiter {
  start: () => void;
  timer: NodeJS.Timeout;
}

/**
 * Un semáforo de un lugar con fila en orden de llegada y espera máxima. Al
 * terminar una operación, el lugar pasa DIRECTO a la siguiente de la fila (no
 * se libera para que otra se lo gane). Quien se va por tiempo sale de la fila
 * y su operación no corre.
 */
export class FifoSlot {
  private busy = false;
  private readonly queue: Waiter[] = [];

  async run<T>(
    task: () => Promise<T>,
    options: { waitMs: number; onTimeout: () => Error },
  ): Promise<T> {
    await this.acquire(options);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(options: { waitMs: number; onTimeout: () => Error }): Promise<void> {
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        start: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        timer: setTimeout(() => {
          const index = this.queue.indexOf(waiter);
          if (index !== -1) {
            this.queue.splice(index, 1);
          }
          reject(options.onTimeout());
        }, options.waitMs),
      };
      // Una espera pendiente no mantiene vivo el proceso (pruebas, apagado).
      waiter.timer.unref();
      this.queue.push(waiter);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      next.start();
      return;
    }
    this.busy = false;
  }
}
