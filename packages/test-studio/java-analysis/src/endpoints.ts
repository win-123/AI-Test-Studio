import type { JavaDeclaration, JavaParsedSource } from './parser.js'

export interface JavaEndpointMapping {
  id: string
  httpMethod: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'ANY'
  path: string
  qualifiedName: string
  declarationId: string
  sourcePath: string
  startLine: number
  endLine: number
  evidence: string[]
}

interface MappingAnnotation {
  methods: JavaEndpointMapping['httpMethod'][]
  paths: string[]
  source: string
}

const METHOD_ANNOTATIONS: Record<string, JavaEndpointMapping['httpMethod']> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
}

function annotationName(source: string): string {
  return (source.trim().replace(/^@/, '').split(/[ (]/, 1)[0] ?? '').split('.').at(-1) ?? ''
}

function annotationPaths(source: string): string[] {
  const args = source.match(/^[^(]*\(([\s\S]*)\)\s*$/)?.[1] ?? ''
  if (!args) return ['']
  const named = args.match(/(?:value|path)\s*=\s*(\{[^}]*\}|"[^"]*"|'[^']*')/)
  const candidate = named?.[1] ?? (args.trim().startsWith('"') || args.trim().startsWith("'") || args.trim().startsWith('{') ? args.trim().split(/,\s*(?=[A-Za-z_$][\w$]*\s*=)/, 1)[0] : '')
  const values = [...candidate.matchAll(/["']([^"']*)["']/g)].map(match => match[1] ?? '')
  return values.length ? [...new Set(values)] : ['']
}

function annotationMethods(source: string, name: string): JavaEndpointMapping['httpMethod'][] {
  const fixed = METHOD_ANNOTATIONS[name]
  if (fixed) return [fixed]
  if (name !== 'RequestMapping') return []
  const methodValue = source.match(/\bmethod\s*=\s*(\{[^}]*\}|[A-Za-z0-9_$.]+)/)?.[1] ?? ''
  if (!methodValue) return ['ANY']
  const values = [...methodValue.matchAll(/(?:RequestMethod\.)?(GET|POST|PUT|DELETE|PATCH)\b/g)]
    .map(match => match[1] as JavaEndpointMapping['httpMethod'])
  return values.length ? [...new Set(values)] : ['ANY']
}

function mappings(declaration: JavaDeclaration): MappingAnnotation[] {
  return (declaration.annotationSources ?? []).flatMap(source => {
    const name = annotationName(source)
    const methods = annotationMethods(source, name)
    return methods.length ? [{ methods, paths: annotationPaths(source), source }] : []
  })
}

function joinPath(prefix: string, suffix: string): string {
  const joined = `${prefix.replace(/^\/+|\/+$/g, '')}/${suffix.replace(/^\/+|\/+$/g, '')}`
  return joined === '/' ? '/' : `/${joined.replace(/^\/+/, '')}`
}

/**
 * Extract Spring MVC-style controller routes from preserved annotation source.
 * Only explicit Spring mapping annotations are interpreted; custom composed
 * annotations and framework-specific conventions remain outside this result.
 */
export function extractJavaSpringEndpoints(source: JavaParsedSource): JavaEndpointMapping[] {
  const types = new Map(source.declarations
    .filter(item => ['classDeclaration', 'recordDeclaration'].includes(item.kind))
    .map(item => [item.id, item]))
  const classPrefixes = new Map<string, string[]>()
  for (const type of types.values()) {
    const paths = mappings(type).flatMap(item => item.paths)
    classPrefixes.set(type.id, paths.length ? paths : [''])
  }

  const endpoints: JavaEndpointMapping[] = []
  for (const method of source.declarations.filter(item => item.kind === 'methodDeclaration')) {
    const owner = method.ownerId ? types.get(method.ownerId) : undefined
    if (!owner) continue
    const methodMappings = mappings(method)
    for (const mapping of methodMappings) {
      for (const prefix of classPrefixes.get(owner.id) ?? ['']) {
        for (const suffix of mapping.paths) {
          for (const httpMethod of mapping.methods) {
            const path = joinPath(prefix, suffix)
            endpoints.push({
              id: `spring-endpoint:${method.id}:${httpMethod}:${path}`,
              httpMethod,
              path,
              qualifiedName: method.qualifiedName,
              declarationId: method.id,
              sourcePath: source.path,
              startLine: method.range.startLine,
              endLine: method.range.endLine,
              evidence: [...(owner.annotationSources ?? []).filter(value => mappings(owner).some(item => item.source === value)),
                mapping.source],
            })
          }
        }
      }
    }
  }
  return endpoints
}
