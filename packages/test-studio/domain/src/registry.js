/** In-memory registry. Host composition is responsible for discovering and loading plugins. */
export class InMemoryExecutorRegistry {
    #executors = new Map();
    register(executor) {
        const { id, version } = executor.descriptor;
        if (!id.trim())
            throw new Error('Executor id must not be empty');
        if (!version.trim())
            throw new Error(`Executor ${id} must declare a version`);
        if (this.#executors.has(id))
            throw new Error(`Executor already registered: ${id}`);
        this.#executors.set(id, executor);
    }
    unregister(executorId) {
        this.#executors.delete(executorId);
    }
    get(executorId) {
        return this.#executors.get(executorId);
    }
    list() {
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
