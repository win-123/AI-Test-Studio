/** Durable AI Test Studio records, stored outside Session history. */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

const secretReferenceSchema = z.object({ $secret: z.string().regex(/^[a-z0-9-]{1,80}$/) }).strict()
const environmentVariableSchema = z.union([z.string().max(4096), secretReferenceSchema])

export const environmentRecordSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  name: z.string().min(1).max(120),
  baseUrl: z.string().max(2048),
  variables: z.record(z.string(), environmentVariableSchema),
  updatedAt: z.string(),
}).strict()
export interface StoredEnvironment { id: string; name: string; baseUrl: string; variables: Record<string, string | { $secret: string }>; updatedAt: string }

export const secretMetadataSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().min(1).max(120),
  updatedAt: z.string(),
}).strict()
export interface StoredSecret { id: string; name: string; updatedAt: string }

export const executionRecordSchema = z.object({
  id: z.string().min(1).max(128),
  status: z.string().min(1).max(32),
  startedAt: z.string(),
  finishedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  message: z.string().max(2000),
  events: z.array(z.json()).max(150),
}).strict()
export type StoredRun = z.infer<typeof executionRecordSchema>

export const apiTestStudioDomain = defineDomain({
  name: 'ai_test_studio',
  version: 1,
  layout: 'per-record',
  tables: {
    environments: domainTable<string, StoredEnvironment>(environmentRecordSchema),
    secrets: domainTable<string, StoredSecret>(secretMetadataSchema),
    executions: domainTable<string, StoredRun>(executionRecordSchema),
  },
})
