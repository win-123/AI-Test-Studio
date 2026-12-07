export interface JavaSourceMethod {
  id: string;
  className: string;
  name: string;
  line: number;
  parameterCount: number;
  calls: JavaSourceCall[];
}

export interface JavaSourceCall {
  callerMethodId: string;
  calleeName: string;
  receiver: string | null;
  line: number;
  argumentCount: number;
  resolvedTargetMethodId: string | null;
}

export interface JavaSourceType {
  name: string;
  kind: 'class' | 'interface' | 'enum' | 'record';
  line: number;
  methods: JavaSourceMethod[];
}

export interface JavaSourceAnalysis {
  packageName: string;
  types: JavaSourceType[];
  methods: JavaSourceMethod[];
  calls: JavaSourceCall[];
  diagnostics: string[];
}

interface Token {
  value: string;
  line: number;
  kind: 'identifier' | 'symbol' | 'literal';
}

const CONTROL_CALLS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'synchronized', 'try',
  'return', 'throw', 'new', 'this', 'super', 'assert',
]);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      if (ch === '\n') line++;
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i < source.length) {
        if (source[i] === '\n') line++;
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) throw new Error('Unterminated Java block comment');
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      const textBlock = quote === '"' && source.slice(i, i + 3) === '"""';
      const delimiter = textBlock ? '"""' : quote;
      i += delimiter.length;
      let closed = false;
      while (i < source.length) {
        if (source[i] === '\n') line++;
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source.slice(i, i + delimiter.length) === delimiter) {
          i += delimiter.length;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) throw new Error('Unterminated Java string or character literal');
      tokens.push({ value: '<literal>', line: startLine, kind: 'literal' });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i++;
      while (i < source.length && /[\w$]/.test(source[i]!)) i++;
      tokens.push({ value: source.slice(start, i), line, kind: 'identifier' });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i++;
      while (i < source.length && /[\w.]/.test(source[i]!)) i++;
      tokens.push({ value: source.slice(start, i), line, kind: 'literal' });
      continue;
    }
    tokens.push({ value: ch, line, kind: 'symbol' });
    i++;
  }
  return tokens;
}

function matching(tokens: Token[], start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i]!.value === open) depth++;
    if (tokens[i]!.value === close && --depth === 0) return i;
  }
  return -1;
}

function skipThrows(tokens: Token[], index: number): number {
  let i = index;
  if (tokens[i]?.value === 'throws') {
    i++;
    while (i < tokens.length && tokens[i]!.value !== '{' && tokens[i]!.value !== ';') i++;
  }
  return i;
}

function countParameters(tokens: Token[], open: number, close: number): number {
  if (close === open + 1) return 0;
  let count = 1;
  let depth = 0;
  for (let i = open + 1; i < close; i++) {
    const value = tokens[i]!.value;
    if (value === '(' || value === '[' || value === '<') depth++;
    else if (value === ')' || value === ']' || value === '>') depth--;
    else if (value === ',' && depth === 0) count++;
  }
  return count;
}

function findTypeBody(tokens: Token[], start: number): { open: number; close: number } | null {
  let open = start;
  while (open < tokens.length && tokens[open]!.value !== '{' && tokens[open]!.value !== ';') open++;
  if (tokens[open]?.value !== '{') return null;
  const close = matching(tokens, open, '{', '}');
  return close < 0 ? null : { open, close };
}

/**
 * Best-effort, dependency-free Java source indexer.
 * It deliberately reports unresolved/dynamic calls instead of guessing targets.
 * Use a compiler-backed parser for refactoring-grade AST semantics.
 */
export function analyzeJavaSource(source: string, sourceFile = 'Unknown.java'): JavaSourceAnalysis {
  const tokens = tokenize(source);
  const diagnostics: string[] = [];
  const packageParts: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.value === 'package') {
      for (let j = i + 1; j < tokens.length && tokens[j]!.value !== ';'; j++) {
        if (tokens[j]!.kind === 'identifier') packageParts.push(tokens[j]!.value);
      }
      break;
    }
  }
  const packageName = packageParts.join('.');
  const types: JavaSourceType[] = [];
  const typeKeywords = new Map([['class', 'class'], ['interface', 'interface'], ['enum', 'enum'], ['record', 'record']] as const);

  for (let i = 0; i < tokens.length - 2; i++) {
    const kind = typeKeywords.get(tokens[i]!.value);
    if (!kind || tokens[i + 1]!.kind !== 'identifier') continue;
    const name = tokens[i + 1]!.value;
    const body = findTypeBody(tokens, i + 2);
    if (!body) {
      diagnostics.push(`Could not locate body for ${kind} ${name}`);
      continue;
    }
    const methods: JavaSourceMethod[] = [];
    let depth = 1;
    for (let j = body.open + 1; j < body.close; j++) {
      const value = tokens[j]!.value;
      if (value === '{') { depth++; continue; }
      if (value === '}') { depth--; continue; }
      if (depth !== 1 || tokens[j]!.kind !== 'identifier' || tokens[j + 1]?.value !== '(') continue;
      if (CONTROL_CALLS.has(value) || tokens[j - 1]?.value === '.' || tokens[j - 1]?.value === 'new') continue;
      const paramsEnd = matching(tokens, j + 1, '(', ')');
      if (paramsEnd < 0) continue;
      const after = skipThrows(tokens, paramsEnd + 1);
      if (tokens[after]?.value !== '{') continue;
      const methodEnd = matching(tokens, after, '{', '}');
      if (methodEnd < 0) {
        diagnostics.push(`Unclosed method body: ${name}#${value}`);
        continue;
      }
      const method: JavaSourceMethod = {
        id: `${packageName ? packageName + '.' : ''}${name}#${value}@${tokens[j]!.line}`,
        className: `${packageName ? packageName + '.' : ''}${name}`,
        name: value,
        line: tokens[j]!.line,
        parameterCount: countParameters(tokens, j + 1, paramsEnd),
        calls: [],
      };
      for (let k = after + 1; k < methodEnd - 1; k++) {
        if (tokens[k]!.kind !== 'identifier' || tokens[k + 1]?.value !== '(') continue;
        const calleeName = tokens[k]!.value;
        if (CONTROL_CALLS.has(calleeName)) continue;
        if (tokens[k - 1]?.value === 'new') continue;
        const callEnd = matching(tokens, k + 1, '(', ')');
        if (callEnd < 0) continue;
        const receiver = tokens[k - 1]?.value === '.'
          ? (tokens[k - 2]?.value ?? null)
          : null;
        method.calls.push({
          callerMethodId: method.id,
          calleeName,
          receiver,
          line: tokens[k]!.line,
          argumentCount: countParameters(tokens, k + 1, callEnd),
          resolvedTargetMethodId: null,
        });
      }
      methods.push(method);
      j = methodEnd;
    }
    types.push({ name, kind, line: tokens[i]!.line, methods });
    i = body.close;
  }

  const methods = types.flatMap((type) => type.methods);
  const calls = methods.flatMap((method) => method.calls);
  for (const call of calls) {
    const caller = methods.find((method) => method.id === call.callerMethodId);
    const candidates = methods.filter((method) =>
      method.className === caller?.className
      && method.name === call.calleeName
      && method.parameterCount === call.argumentCount,
    );
    if (candidates.length === 1 && call.receiver === null) {
      call.resolvedTargetMethodId = candidates[0]!.id;
    }
  }

  if (types.length === 0) diagnostics.push(`No top-level Java types discovered in ${sourceFile}`);
  return { packageName, types, methods, calls, diagnostics };
}

function callArgumentCount(tokens: Token[], line: number, name: string): number {
  const index = tokens.findIndex((token, i) => token.line === line && token.value === name && tokens[i + 1]?.value === '(');
  if (index < 0) return -1;
  const end = matching(tokens, index + 1, '(', ')');
  return end < 0 ? -1 : countParameters(tokens, index + 1, end);
}

export interface UncoveredMethodSourceLink {
  className: string;
  methodName: string;
  descriptor: string;
  status: 'matched' | 'ambiguous' | 'not_found';
  sourceMethodId: string | null;
  candidateMethodIds: string[];
}

function descriptorParameterCount(descriptor: string): number | null {
  if (!descriptor.startsWith('(')) return null;
  let index = 1;
  let count = 0;
  while (index < descriptor.length && descriptor[index] !== ')') {
    while (descriptor[index] === '[') index++;
    if (descriptor[index] === 'L') {
      const end = descriptor.indexOf(';', index);
      if (end < 0) return null;
      index = end + 1;
    } else if ('BCDFIJSZ'.includes(descriptor[index] ?? '')) {
      index++;
    } else {
      return null;
    }
    count++;
  }
  return descriptor[index] === ')' ? count : null;
}

/**
 * Correlates JaCoCo uncovered methods to source-index methods conservatively.
 * JVM descriptors are used for parameter arity; overloaded methods with the same
 * arity remain ambiguous because this lightweight source index does not resolve types.
 */
export function linkUncoveredJaCoCoMethods(
  report: import('./types.js').JavaCoverageReport,
  analyses: JavaSourceAnalysis[],
): UncoveredMethodSourceLink[] {
  const sourceMethods = analyses.flatMap((analysis) => analysis.methods);
  return report.uncovered.methods.map((uncovered) => {
    const normalizedClass = uncovered.className.replaceAll('/', '.');
    const parameterCount = descriptorParameterCount(uncovered.descriptor);
    const candidates = sourceMethods.filter((method) =>
      method.className === normalizedClass
      && method.name === uncovered.methodName
      && parameterCount !== null
      && method.parameterCount === parameterCount,
    );
    return {
      className: uncovered.className,
      methodName: uncovered.methodName,
      descriptor: uncovered.descriptor,
      status: candidates.length === 1 ? 'matched' : candidates.length > 1 ? 'ambiguous' : 'not_found',
      sourceMethodId: candidates.length === 1 ? candidates[0]!.id : null,
      candidateMethodIds: candidates.map((candidate) => candidate.id),
    };
  });
}
