import { clientBundle } from '../tsdown.client.ts'

const PRIVATE_RUNTIME_PACKAGES = new Set([
  '@ai-test-studio/api-replay',
  '@ai-test-studio/domain',
  '@ai-test-studio/playwright-executor',
])

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  hostPhase: true,
  lib: {
    deps: {
      // These workspace packages are intentionally private and are not published
      // to npm. Inline their runtime code into the public Test Studio package.
      alwaysBundle: (specifier: string) => PRIVATE_RUNTIME_PACKAGES.has(specifier),
    },
  },
})
