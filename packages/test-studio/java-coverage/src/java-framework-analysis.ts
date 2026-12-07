import type {
  JavaBytecodeAnalysis,
  JavaBytecodeAnnotation,
  JavaBytecodeAnnotationValue,
  JavaBytecodeCallGraph,
} from './java-bytecode-analysis.js';

export type JavaFrameworkComponentRole = 'controller' | 'service' | 'repository' | 'component';

export interface JavaFrameworkComponent {
  className: string;
  role: JavaFrameworkComponentRole;
  annotation: string;
}

export interface JavaFrameworkEndpoint {
  id: string;
  controllerClass: string;
  methodName: string;
  methodDescriptor: string;
  httpMethods: string[];
  path: string;
  mappingAnnotation: string;
  sourceLine: number | null;
  reachableMethodIds: string[];
  downstreamComponents: string[];
  unresolvedCalls: Array<{ owner: string | null; name: string; descriptor: string }>;
}

export interface JavaFrameworkAnalysis {
  components: JavaFrameworkComponent[];
  endpoints: JavaFrameworkEndpoint[];
  diagnostics: string[];
}

const ROLE_ANNOTATIONS: Array<{ descriptor: string; role: JavaFrameworkComponentRole }> = [
  { descriptor: 'Lorg/springframework/web/bind/annotation/RestController;', role: 'controller' },
  { descriptor: 'Lorg/springframework/stereotype/Controller;', role: 'controller' },
  { descriptor: 'Lorg/springframework/stereotype/Service;', role: 'service' },
  { descriptor: 'Lorg/springframework/stereotype/Repository;', role: 'repository' },
  { descriptor: 'Lorg/springframework/stereotype/Component;', role: 'component' },
];

const MAPPING_ANNOTATIONS: Record<string, string[]> = {
  'Lorg/springframework/web/bind/annotation/GetMapping;': ['GET'],
  'Lorg/springframework/web/bind/annotation/PostMapping;': ['POST'],
  'Lorg/springframework/web/bind/annotation/PutMapping;': ['PUT'],
  'Lorg/springframework/web/bind/annotation/PatchMapping;': ['PATCH'],
  'Lorg/springframework/web/bind/annotation/DeleteMapping;': ['DELETE'],
  'Lorg/springframework/web/bind/annotation/RequestMapping;': [],
};

const REQUEST_METHOD_DESCRIPTOR = 'Lorg/springframework/web/bind/annotation/RequestMethod;';

function annotationByDescriptor(
  annotations: JavaBytecodeAnnotation[],
  descriptor: string,
): JavaBytecodeAnnotation | undefined {
  return annotations.find(annotation => annotation.descriptor === descriptor);
}

function stringValues(value: JavaBytecodeAnnotationValue | undefined): string[] {
  if (!value) return [];
  if (value.kind === 'string') return [value.value];
  if (value.kind === 'array') return value.values.flatMap(item => item.kind === 'string' ? [item.value] : []);
  return [];
}

function requestMethods(value: JavaBytecodeAnnotationValue | undefined): string[] {
  if (!value) return [];
  const values = value.kind === 'array' ? value.values : [value];
  return values.flatMap(item => {
    if (item.kind !== 'enum' || item.typeName !== REQUEST_METHOD_DESCRIPTOR) return [];
    return [item.constantName];
  });
}

function combinePaths(classPaths: string[], methodPaths: string[]): string[] {
  const bases = classPaths.length ? classPaths : [''];
  const suffixes = methodPaths.length ? methodPaths : [''];
  return bases.flatMap(base => suffixes.map(suffix => {
    const left = base.endsWith('/') ? base.slice(0, -1) : base;
    const right = suffix.startsWith('/') ? suffix.slice(1) : suffix;
    const combined = left && right ? `${left}/${right}` : left || right;
    return combined.startsWith('/') || combined === '' ? combined : `/${combined}`;
  }));
}

function mappingPaths(annotation: JavaBytecodeAnnotation): string[] {
  return [...new Set([...stringValues(annotation.values.value), ...stringValues(annotation.values.path)])];
}

function classPaths(analysis: JavaBytecodeAnalysis): string[] {
  const mapping = annotationByDescriptor(
    analysis.annotations,
    'Lorg/springframework/web/bind/annotation/RequestMapping;',
  );
  return mapping ? mappingPaths(mapping) : [''];
}

function reachableFrom(
  startId: string,
  graph: JavaBytecodeCallGraph,
): { methodIds: string[]; unresolvedCalls: JavaFrameworkEndpoint['unresolvedCalls'] } {
  const outgoing = new Map<string, typeof graph.edges>();
  for (const edge of graph.edges) {
    const list = outgoing.get(edge.callerId) ?? [];
    list.push(edge);
    outgoing.set(edge.callerId, list);
  }
  const visited = new Set<string>([startId]);
  const queue = [startId];
  const unresolvedCalls: JavaFrameworkEndpoint['unresolvedCalls'] = [];
  while (queue.length) {
    const current = queue.shift()!;
    for (const edge of outgoing.get(current) ?? []) {
      if (edge.resolution !== 'resolved' || edge.targetId === null) {
        unresolvedCalls.push({ owner: edge.owner, name: edge.name, descriptor: edge.descriptor });
        continue;
      }
      if (!visited.has(edge.targetId)) {
        visited.add(edge.targetId);
        queue.push(edge.targetId);
      }
    }
  }
  return { methodIds: [...visited], unresolvedCalls };
}

/**
 * Identifies direct Spring stereotypes and MVC request mappings from class-file
 * annotations, then walks only exact resolved edges in the supplied bytecode graph.
 * Meta-annotations, inheritance, proxy dispatch and runtime route registration are
 * intentionally outside this static analysis.
 */
export function analyzeSpringJavaBytecode(
  analyses: JavaBytecodeAnalysis[],
  graph: JavaBytecodeCallGraph,
): JavaFrameworkAnalysis {
  const diagnostics: string[] = [];
  const components: JavaFrameworkComponent[] = [];
  for (const analysis of analyses) {
    const roleAnnotation = ROLE_ANNOTATIONS.find(item =>
      annotationByDescriptor(analysis.annotations, item.descriptor) !== undefined,
    );
    if (roleAnnotation) {
      components.push({
        className: analysis.className,
        role: roleAnnotation.role,
        annotation: roleAnnotation.descriptor,
      });
    }
  }

  const componentByClass = new Map(components.map(component => [component.className, component]));
  const endpoints: JavaFrameworkEndpoint[] = [];
  for (const analysis of analyses) {
    const component = componentByClass.get(analysis.className);
    if (component?.role !== 'controller') continue;
    const basePaths = classPaths(analysis);
    for (const method of analysis.methods) {
      const mapping = method.annotations.find(annotation =>
        Object.hasOwn(MAPPING_ANNOTATIONS, annotation.descriptor),
      );
      if (!mapping) continue;
      const methodId = `${analysis.className}#${method.name}${method.descriptor}`;
      const reachable = reachableFrom(methodId, graph);
      const downstreamComponents = [...new Set(reachable.methodIds
        .map(id => id.slice(0, id.indexOf('#')))
        .filter(className => {
          const role = componentByClass.get(className)?.role;
          return role === 'service' || role === 'repository';
        }))];
      const httpMethods = MAPPING_ANNOTATIONS[mapping.descriptor]!;
      const declaredMethods = requestMethods(mapping.values.method);
      const effectiveMethods = httpMethods.length ? httpMethods : declaredMethods;
      const paths = combinePaths(basePaths, mappingPaths(mapping));
      for (const path of paths) {
        endpoints.push({
          id: `${methodId} ${path}`,
          controllerClass: analysis.className,
          methodName: method.name,
          methodDescriptor: method.descriptor,
          httpMethods: effectiveMethods,
          path,
          mappingAnnotation: mapping.descriptor,
          sourceLine: method.lineNumbers[0]?.line ?? null,
          reachableMethodIds: reachable.methodIds,
          downstreamComponents,
          unresolvedCalls: reachable.unresolvedCalls,
        });
      }
    }
    if (!analysis.methods.some(method => method.annotations.some(annotation =>
      Object.hasOwn(MAPPING_ANNOTATIONS, annotation.descriptor),
    ))) {
      diagnostics.push(`Controller has no direct request mapping annotations: ${analysis.className}`);
    }
  }

  return { components, endpoints, diagnostics };
}
