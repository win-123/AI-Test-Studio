import type { ExecutorDescriptor, ExecutorRegistry, TestExecutor } from './executor.js';

/** In-memory registry. Host composition is responsible for discovering and loading plugins. */
export class InMemoryExecutorRegistry implements ExecutorRegistry {
  readonly #executors = new Map<string, TestExecutor>();

  register(executor: TestExecutor): void {
    const { id, version } = executor.descriptor;
    if (!id.trim()) throw new Error('Executor id must not be empty');
    if (!version.trim()) throw new Error(`Executor ${id} must declare a version`);
    if (this.#executors.has(id)) throw new Error(`Executor already registered: ${id}`);
    this.#executors.set(id, executor);
  }

  unregister(executorId: string): void {
    this.#executors.delete(executorId);
  }

  get(executorId: string): TestExecutor | undefined {
    return this.#executors.get(executorId);
  }

  list(): ExecutorDescriptor[] {
    return [...this.#executors.values()].map(({ descriptor }) => ({
      ...descriptor,
      capability: {
        ...descriptor.capability,
        scenarioTypes: [...descriptor.capability.scenarioTypes],
        features: [...descriptor.capability.features],
        ...(descriptor.capability.platforms ? { platforms: [...descriptor.capability.platforms] } : {}),
      },
    }));
  }
}
