import type {
  CoverageCounter,
  JaCoCoCounterType,
  JaCoCoImportOptions,
  JavaCoverageClass,
  JavaCoverageLine,
  JavaCoverageMethod,
  JavaCoveragePackage,
  JavaCoverageSourceFile,
  JavaCoverageReport,
} from './types.js';

interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
}

const COUNTER_TYPES = new Set<JaCoCoCounterType>([
  'INSTRUCTION', 'BRANCH', 'LINE', 'COMPLEXITY', 'METHOD', 'CLASS',
]);
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

function decodeXml(value: string): string {
  if (/&(?!(?:#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);)/.test(value)) {
    throw new Error('Unknown or unterminated XML entity reference');
  }
  return value.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_entity, token: string) => {
    if (token === 'amp') return '&';
    if (token === 'lt') return '<';
    if (token === 'gt') return '>';
    if (token === 'quot') return '"';
    if (token === 'apos') return "'";
    const codePoint = token.startsWith('#x')
      ? Number.parseInt(token.slice(2), 16)
      : Number.parseInt(token.slice(1), 10);
    const validXmlCharacter = codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
      || (codePoint >= 0x20 && codePoint <= 0xd7ff)
      || (codePoint >= 0xe000 && codePoint <= 0xfffd)
      || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
    if (!Number.isInteger(codePoint) || !validXmlCharacter) {
      throw new Error(`Invalid XML character reference: &\${token};`);
    }
    return String.fromCodePoint(codePoint);
  });
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([^\s=<>/]+)\s*=\s*("[^"]*"|'[^']*')/g;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (source.slice(consumed, match.index).trim()) throw new Error('Malformed XML attribute list');
    const name = match[1]!;
    if (Object.hasOwn(attributes, name)) throw new Error(`Duplicate XML attribute: \${name}`);
    const quoted = match[2]!;
    attributes[name] = decodeXml(quoted.slice(1, -1));
    consumed = pattern.lastIndex;
  }
  if (source.slice(consumed).trim()) throw new Error('Malformed XML attribute list');
  return attributes;
}

function parseXml(xml: string): XmlNode {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('DOCTYPE and custom XML entities are not supported');
  const root: XmlNode = { name: '#document', attributes: {}, children: [] };
  const stack = [root];
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>/g;
  let cursor = 0;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(xml)) !== null) {
    if (xml.slice(cursor, token.index).trim()) throw new Error('Unexpected text in JaCoCo XML');
    cursor = tokens.lastIndex;
    const raw = token[0];
    if (raw.startsWith('<!--') || raw.startsWith('<?') || raw.startsWith('<![CDATA[')) continue;
    if (raw.startsWith('</')) {
      const closing = raw.slice(2, -1).trim();
      const current = stack.pop();
      if (!current || current === root || current.name !== closing) {
        throw new Error(`Mismatched XML closing tag: ${closing}`);
      }
      continue;
    }
    const selfClosing = /\/\s*>$/.test(raw);
    const inner = raw.slice(1, selfClosing ? raw.lastIndexOf('/') : -1).trim();
    const nameMatch = /^([^\s/>]+)/.exec(inner);
    if (!nameMatch) throw new Error('Malformed XML element');
    const name = nameMatch[1]!;
    const attrSource = inner.slice(nameMatch[0].length).trim();
    const node: XmlNode = { name, attributes: parseAttributes(attrSource), children: [] };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (xml.slice(cursor).trim()) throw new Error('Unexpected trailing content in JaCoCo XML');
  if (stack.length !== 1) throw new Error('Unclosed XML element in JaCoCo report');
  const reports = root.children.filter((node) => node.name === 'report');
  if (reports.length !== 1) throw new Error('Expected exactly one JaCoCo <report> root element');
  return reports[0]!;
}

function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name);
}

function numberAttribute(node: XmlNode, key: string, required = false): number {
  const raw = node.attributes[key];
  if (raw === undefined) {
    if (required) throw new Error(`Missing required XML attribute "${key}"`);
    return 0;
  }
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid non-negative integer for XML attribute "${key}"`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid non-negative integer for XML attribute "${key}"`);
  }
  return value;
}

function safeAdd(left: number, right: number, label: string): number {
  const value = left + right;
  if (!Number.isSafeInteger(value)) throw new Error(`JaCoCo ${label} counter exceeds the safe integer range`);
  return value;
}

function assertUnique<T>(items: T[], key: (item: T) => string, label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) throw new Error(`Duplicate JaCoCo ${label}: ${value}`);
    seen.add(value);
  }
}

function counters(node: XmlNode): CoverageCounter[] {
  const seen = new Set<JaCoCoCounterType>();
  return children(node, 'counter').map((counter) => {
    const type = counter.attributes.type as JaCoCoCounterType | undefined;
    if (!type || !COUNTER_TYPES.has(type)) throw new Error('Unknown JaCoCo counter type');
    if (seen.has(type)) throw new Error(`Duplicate JaCoCo counter type: ${type}`);
    seen.add(type);
    const missed = numberAttribute(counter, 'missed', true);
    const covered = numberAttribute(counter, 'covered', true);
    const total = safeAdd(missed, covered, type);
    return { type, missed, covered, total, percentage: total === 0 ? null : covered / total * 100 };
  });
}

function counterFor(items: CoverageCounter[], type: JaCoCoCounterType): CoverageCounter | null {
  return items.find((item) => item.type === type) ?? null;
}

function parseLines(nodes: XmlNode[]): JavaCoverageLine[] {
  const lines = nodes.flatMap((node) => children(node, 'line').map((line) => {
    const missedBranches = numberAttribute(line, 'mb', true);
    const coveredBranches = numberAttribute(line, 'cb', true);
    const missedInstructions = numberAttribute(line, 'mi', true);
    const coveredInstructions = numberAttribute(line, 'ci', true);
    const branchTotal = safeAdd(missedBranches, coveredBranches, 'BRANCH');
    const lineNumber = numberAttribute(line, 'nr', true);
    if (lineNumber < 1) throw new Error('JaCoCo line number must be greater than zero');
    return {
      line: lineNumber,
      missedInstructions,
      coveredInstructions,
      missedBranches,
      coveredBranches,
      instructionCovered: coveredInstructions > 0,
      branchCovered: branchTotal === 0 ? null : missedBranches === 0,
    };
  }));
  assertUnique(lines, (line) => String(line.line), 'source line');
  return lines;
}

function isValidMethodDescriptor(descriptor: string): boolean {
  let index = 0;
  if (descriptor[index++] !== '(') return false;
  const parseType = (allowVoid: boolean): boolean => {
    let dimensions = 0;
    while (descriptor[index] === '[') {
      dimensions += 1;
      index += 1;
      if (dimensions > 255) return false;
    }
    const type = descriptor[index++];
    if (!type) return false;
    if ('BCDFIJSZ'.includes(type)) return true;
    if (type === 'V') return allowVoid && dimensions === 0;
    if (type !== 'L') return false;
    const end = descriptor.indexOf(';', index);
    if (end < 0) return false;
    const internalName = descriptor.slice(index, end);
    if (!internalName || internalName.startsWith('/') || internalName.endsWith('/')
      || internalName.includes('//') || ['.', ';', '['].some((part) => internalName.includes(part))) return false;
    index = end + 1;
    return true;
  };
  while (descriptor[index] !== ')') {
    if (index >= descriptor.length || !parseType(false)) return false;
  }
  index += 1;
  if (!parseType(true)) return false;
  return index === descriptor.length;
}
function parseMethod(node: XmlNode): JavaCoverageMethod {
  const name = node.attributes.name;
  const descriptor = node.attributes.desc;
  if (!name || !descriptor) throw new Error('JaCoCo method requires name and desc attributes');
  if (!isValidMethodDescriptor(descriptor)) throw new Error(`Invalid JVM method descriptor for ${name}: ${descriptor}`);
  const firstLine = node.attributes.line === undefined ? null : numberAttribute(node, 'line', true);
  if (firstLine !== null && firstLine < 1) throw new Error('JaCoCo method first line must be greater than zero');
  return {
    name,
    descriptor,
    firstLine,
    counters: counters(node),
  };
}

function parseClass(node: XmlNode): JavaCoverageClass {
  const name = node.attributes.name;
  if (!name) throw new Error('JaCoCo class requires a name attribute');
  const classId = node.attributes.id ?? null;
  if (classId !== null && !/^[a-fA-F0-9]{16}$/.test(classId)) {
    throw new Error(`Invalid JaCoCo class id for ${name}`);
  }
  const methodNodes = children(node, 'method');
  const methods = methodNodes.map(parseMethod);
  assertUnique(methods, (method) => `${method.name}${method.descriptor}`, 'method signature');
  return {
    classId,
    name,
    sourceFile: node.attributes.sourcefilename ?? null,
    methods,
    lines: parseLines([node]),
    counters: counters(node),
  };
}

function sumCounters(packages: JavaCoveragePackage[]): CoverageCounter[] {
  const totals = new Map<JaCoCoCounterType, { missed: number; covered: number }>();
  for (const pkg of packages) {
    for (const counter of pkg.counters) {
      const current = totals.get(counter.type) ?? { missed: 0, covered: 0 };
      current.missed = safeAdd(current.missed, counter.missed, `${counter.type} missed`);
      current.covered = safeAdd(current.covered, counter.covered, `${counter.type} covered`);
      totals.set(counter.type, current);
    }
  }
  return [...totals].map(([type, value]) => {
    const total = safeAdd(value.missed, value.covered, type);
    return { type, ...value, total, percentage: total === 0 ? null : value.covered / total * 100 };
  });
}

/** Parse a JaCoCo XML report without loading external entities or requiring a runtime dependency. */
export function importJaCoCoXml(xml: string, options: JaCoCoImportOptions = {}): JavaCoverageReport {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('maxBytes must be a positive safe integer');
  if (new TextEncoder().encode(xml).byteLength > maxBytes) throw new Error('JaCoCo XML exceeds the configured size limit');
  const report = parseXml(xml);
  const packages: JavaCoveragePackage[] = children(report, 'package').map((pkg) => {
    const packageName = pkg.attributes.name;
    if (packageName === undefined) throw new Error('JaCoCo package requires a name attribute');
    const classes = children(pkg, 'class').map(parseClass);
    assertUnique(classes, (cls) => cls.name, 'class name');
    const sourceFiles: JavaCoverageSourceFile[] = children(pkg, 'sourcefile').map((source) => {
      const name = source.attributes.name;
      if (!name) throw new Error('JaCoCo sourcefile requires a name attribute');
      return { name, lines: parseLines([source]), counters: counters(source) };
    });
    assertUnique(sourceFiles, (source) => source.name, 'source file');
    return { name: packageName, classes, sourceFiles, counters: counters(pkg) };
  });
  assertUnique(packages, (pkg) => pkg.name, 'package name');

  const reportCounters = counters(report);
  const aggregate = reportCounters.length ? reportCounters : sumCounters(packages);
  const totals = {
    classes: counterFor(aggregate, 'CLASS'),
    methods: counterFor(aggregate, 'METHOD'),
    lines: counterFor(aggregate, 'LINE'),
    branches: counterFor(aggregate, 'BRANCH'),
    instructions: counterFor(aggregate, 'INSTRUCTION'),
    complexity: counterFor(aggregate, 'COMPLEXITY'),
  };

  const uncoveredClasses: string[] = [];
  const uncoveredMethods: JavaCoverageReport['uncovered']['methods'] = [];
  const uncoveredLines: JavaCoverageReport['uncovered']['lines'] = [];
  const uncoveredBranches: JavaCoverageReport['uncovered']['branches'] = [];
  for (const pkg of packages) {
    for (const cls of pkg.classes) {
      const classCounter = counterFor(cls.counters, 'CLASS');
      if (classCounter?.missed) uncoveredClasses.push(cls.name);
      for (const method of cls.methods) {
        if ((counterFor(method.counters, 'METHOD')?.missed ?? 0) > 0) {
          uncoveredMethods.push({ className: cls.name, methodName: method.name, descriptor: method.descriptor });
        }
      }
    }
    for (const source of pkg.sourceFiles) {
      const matchingClasses = pkg.classes.filter((cls) => cls.sourceFile === source.name);
      const className = matchingClasses.length === 1 ? matchingClasses[0]!.name : null;
      for (const line of source.lines) {
        if (!line.instructionCovered) uncoveredLines.push({ className, sourceFile: source.name, line: line.line });
        if (line.missedBranches > 0) uncoveredBranches.push({
          className, sourceFile: source.name, line: line.line, missed: line.missedBranches,
        });
      }
    }
  }

  return {
    reportName: report.attributes.name ?? '',
    packages,
    counters: aggregate,
    totals,
    uncovered: {
      classes: uncoveredClasses,
      methods: uncoveredMethods,
      lines: uncoveredLines,
      branches: uncoveredBranches,
    },
  };
}
