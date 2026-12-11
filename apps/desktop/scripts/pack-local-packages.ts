/** Stage local-branded DSH and private Test Studio packages for unsigned Desktop builds. */

import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  readClientBuildRecord,
  repositoryClientBuildEnvironment,
  resolveClientBuildEnvironment,
} from '../../../scripts/client-build-environment.ts'
import { releaseFamily } from '../../../scripts/release/families.ts'
import { packFamilyMembers, parsePackConcurrency } from '../../../scripts/release/pack.ts'
import { runConcurrent } from '../../../scripts/release/process.ts'
import { pnpmInvocation } from '../../../scripts/pnpm-invocation.ts'

/** Private workspace packages required by the Desktop Test Studio Host at runtime. */
const TEST_STUDIO_RUNTIME_PACKAGES = [
  'packages/test-studio/domain',
  'packages/test-studio/api-replay',
  'packages/test-studio/performance-engine',
  'packages/test-studio/java-analysis',
] as const

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, concurrency: { type: 'string' } },
    allowPositionals: false,
  })
  if (values.out === undefined) throw new Error('desktop local pack: --out must name the package staging directory')
  const concurrency = parsePackConcurrency(values.concurrency)
  const root = process.cwd()
  const environment = resolveClientBuildEnvironment(repositoryClientBuildEnvironment(root), 'local')
  readClientBuildRecord(root, environment)
  const destination = resolve(root, values.out)
  const packed = await packFamilyMembers(root, releaseFamily('dsh'), destination, concurrency)
  for (const directory of TEST_STUDIO_RUNTIME_PACKAGES) {
    const invocation = pnpmInvocation(['--dir', directory, 'pack', '--pack-destination', destination])
    await runConcurrent(invocation.command, invocation.args, { cwd: root })
  }
  console.log(`desktop local pack: ${String(packed.length + TEST_STUDIO_RUNTIME_PACKAGES.length)} tarball(s) in ${destination}`)
}

await main()
