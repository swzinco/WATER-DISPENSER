// Runs async jobs one at a time, in arrival order. The order service uses it so a webhook,
// a machine message and the timeout sweep never change the same order at the same moment.
export class Mutex {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.last.then(job, job);
    this.last = result.catch(() => undefined);
    return result;
  }
}
