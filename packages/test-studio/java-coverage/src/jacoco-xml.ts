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
const MAX_XML_NODES = 500_000;
const MAX_XML_DEPTH = 128;

function isValidXmlCharacter(codePoint: number): boolean {
  return codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
}

function decodeXml(value: string): string {
  if (value.includes('<') || [...value].some((character) => !isValidXmlCharacter(character.codePointAt(0)!))) {
    throw new Error('Invalid character in XML attribute value');
  }
  if (/&(?!(?:#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);)/.test(value)) {
    throw new Error('Unknown or malformed XML entity reference');
  }
  const decoded = value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/g, (_entity, token: string) => {
    if (token === 'amp') return '&';
    if (token === 'lt') return '<';
    if (token === 'gt') return '>';
    if (token === 'quot') return '"';
    if (token === 'apos') return "'";
    const codePoint = token.startsWith('#x')
      ? Number.parseInt(token.slice(2), 16)
      : Number.parseInt(token.slice(1), 10);
    if (!Number.isInteger(codePoint) || !isValidXmlCharacter(codePoint)) {
      throw new Error(`Invalid XML character reference: &${token};`);
    }
    return String.fromCodePoint(codePoint);
  });
  return decoded;
}
function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let consumed = '';
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const gap = source.slice(consumed.length, match.index);
    if (gap.trim()) throw new Error('Malformed XML attribute list');
    const name = match[1]!;
    if (Object.prototype.hasOwnProperty.call(attributes, name)) {
      throw new Error(`Duplicate XML attribute: ${name}`);
    }
    attributes[name] = decodeXml(match[3] ?? match[4] ?? '');
    consumed = source.slice(0, pattern.lastIndex);
  }
  if (source.slice(consumed.length).trim()) throw new Error('Malformed XML attribute list');
  return attributes;
}

function parseXml(xml: string): XmlNode {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('DOCTYPE and custom XML entities are not supported');
  const root: XmlNode = { name: '#document', attributes: {}, children: [] };
  const stack = [root];
  let nodeCount = 0;
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[^>"']|"[^"]*"|'[^']*')*>/g;
  let cursor = 0;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(xml)) !== null) {
    if (xml.slice(cursor, token.index).trim()) throw new Error('Unexpected text in JaCoCo XML');
    cursor = tokens.lastIndex;
    const raw = token[0];
    if (raw.startsWith('<!--')) {
      const comment = raw.slice(4, -3);
      if (comment.includes('--') || comment.endsWith('-')) {
        throw new Error('Malformed XML comment');
      }
      continue;
    }
    if (raw.startsWith('<?')) {
      const isXmlDeclaration = /^<\?xml\s+version=(["'])1\.[01]\1(?:\s+encoding=(["'])[A-Za-z][A-Za-z0-9._-]*\2)?(?:\s+standalone=(["'])(?:yes|no)\3)?\s*\?>$/.test(raw);
      if (!isXmlDeclaration || token.index !== 0 || root.children.length > 0 || stack.length !== 1) {
        throw new Error('Unsupported or misplaced XML processing instruction');
      }
      continue;
    }
    if (raw.startsWith('<![CDATA[')) {
      if (stack.length === 1) throw new Error('CDATA is not allowed outside the JaCoCo report root');
      if (raw.slice(9, -3).trim()) throw new Error('Unexpected CDATA content in JaCoCo XML');
      continue;
    }
    if (raw.startsWith('</')) {
      const closingMatch = /^<\/([^\s/>]+)\s*>$/.exec(raw);
      if (!closingMatch) throw new Error('Malformed XML closing tag');
      const closing = closingMatch[1]!;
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
    if (stack.length > MAX_XML_DEPTH) throw new Error('JaCoCo XML exceeds the maximum nesting depth');
    const node: XmlNode = { name, attributes: parseAttributes(attrSource), children: [] };
    stack[stack.length - 1]!.children.push(node);
    nodeCount += 1;
    if (nodeCount > MAX_XML_NODES) throw new Error('JaCoCo XML exceeds the maximum element count');
    if (!selfClosing) stack.push(node);
  }
  if (xml.slice(cursor).trim()) throw new Error('Unexpected trailing content in JaCoCo XML');
  if (stack.length !== 1) throw new Error('Unclosed XML element in JaCoCo report');
  const reports = root.children.filter((node) => node.name === 'report');
  if (root.children.length !== 1 || reports.length !== 1) {
    throw new Error('Expected exactly one JaCoCo <report> document root element');
  }
  return reports[0]!;
}

function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name);
}

function numberAttribute(node: XmlNode, key: string, fallback = 0): number {
  const raw = node.attributes[key];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid non-negative integer for XML attribute "${key}"`);
  }
  return value;
}

function requiredCounterAttribute(node: XmlNode, key: 'missed' | 'covered'): number {
  if (node.attributes[key] === undefined) {
    throw new Error(`JaCoCo counter is missing required XML attribute \"${key}\"`);
  }
  return numberAttribute(node, key);
}

function counters(node: XmlNode): CoverageCounter[] {
  const seen = new Set<JaCoCoCounterType>();
  return children(node, 'counter').map((counter) => {
    const type = counter.attributes.type as JaCoCoCounterType | undefined;
    if (!type || !COUNTER_TYPES.has(type)) throw new Error('Unknown JaCoCo counter type');
    if (seen.has(type)) throw new Error(`Duplicate JaCoCo ${type} counter in the same report element`);
    seen.add(type);
    const missed = requiredCounterAttribute(counter, 'missed');
    const covered = requiredCounterAttribute(counter, 'covered');
    const total = missed + covered;
    if (!Number.isSafeInteger(total)) throw new Error(`JaCoCo ${type} counter total exceeds the safe integer range`);
    return { type, missed, covered, total, percentage: total === 0 ? null : covered / total * 100 };
  });
}

function counterFor(items: CoverageCounter[], type: JaCoCoCounterType): CoverageCounter | null {
  return items.find((item) => item.type === type) ?? null;
}

function parseLines(nodes: XmlNode[]): JavaCoverageLine[] {
  return nodes.flatMap((node) => children(node, 'line').map((line) => {
    const missedBranches = numberAttribute(line, 'mb');
    const coveredBranches = numberAttribute(line, 'cb');
    return {
      line: numberAttribute(line, 'nr'),
      missedInstructions: numberAttribute(line, 'mi'),
      coveredInstructions: numberAttribute(line, 'ci'),
      missedBranches,
      coveredBranches,
      instructionCovered: numberAttribute(line, 'ci') > 0,
      branchCovered: missedBranches + coveredBranches === 0
        ? null
        : missedBranches === 0,
    };
  }));
}

function parseMethod(node: XmlNode): JavaCoverageMethod {
  return {
    name: node.attributes.name ?? '',
    descriptor: node.attributes.desc ?? '',
    firstLine: node.attributes.line === undefined ? null : numberAttribute(node, 'line'),
    counters: counters(node),
  };
}

function parseClass(node: XmlNode): JavaCoverageClass {
  const methodNodes = children(node, 'method');
  return {
    name: node.attributes.name ?? '',
    sourceFile: node.attributes.sourcefilename ?? null,
    methods: methodNodes.map(parseMethod),
    lines: parseLines([node]),
    counters: counters(node),
  };
}

function assertCountersMatchChildren(
  parent: XmlNode,
  childNodes: XmlNode[],
  scope: string,
  excludedTypes: ReadonlySet<JaCoCoCounterType> = new Set(),
): void {
  const expected = new Map<JaCoCoCounterType, { missed: number; covered: number }>();
  for (const child of childNodes) {
    for (const counter of counters(child)) {
      if (excludedTypes.has(counter.type)) continue;
      const current = expected.get(counter.type) ?? { missed: 0, covered: 0 };
      current.missed += counter.missed;
      current.covered += counter.covered;
      if (!Number.isSafeInteger(current.missed) || !Number.isSafeInteger(current.covered)) {
        throw new Error(`JaCoCo ${scope} child aggregate exceeds the safe integer range`);
      }
      expected.set(counter.type, current);
    }
  }

  const actual = new Map(counters(parent)
    .filter((counter) => !excludedTypes.has(counter.type))
    .map((counter) => [counter.type, { missed: counter.missed, covered: counter.covered }]));
  const types = new Set([...actual.keys(), ...expected.keys()]);
  for (const type of types) {
    const parentValue = actual.get(type) ?? { missed: 0, covered: 0 };
    const childValue = expected.get(type) ?? { missed: 0, covered: 0 };
    if (parentValue.missed !== childValue.missed || parentValue.covered !== childValue.covered) {
      throw new Error(`JaCoCo ${scope} ${type} counter does not match its direct children`);
    }
  }
}

function collectPackageNodes(node: XmlNode): XmlNode[] {
  return [
    ...children(node, 'package'),
    ...children(node, 'group').flatMap(collectPackageNodes),
  ];
}

function validateGroupAggregates(group: XmlNode): void {
  const childNodes = [...children(group, 'group'), ...children(group, 'package')];
  for (const childGroup of children(group, 'group')) validateGroupAggregates(childGroup);
  if (childNodes.length > 0) assertCountersMatchChildren(group, childNodes, 'group');
}

function sumCounters(packages: JavaCoveragePackage[]): CoverageCounter[] {
  const totals = new Map<JaCoCoCounterType, { missed: number; covered: number }>();
  for (const pkg of packages) {
    for (const counter of pkg.counters) {
      const current = totals.get(counter.type) ?? { missed: 0, covered: 0 };
      current.missed += counter.missed;
      current.covered += counter.covered;
      if (!Number.isSafeInteger(current.missed) || !Number.isSafeInteger(current.covered)) {
        throw new Error(`JaCoCo ${counter.type} aggregate exceeds the safe integer range`);
      }
      totals.set(counter.type, current);
    }
  }
  return [...totals].map(([type, value]) => {
    const total = value.missed + value.covered;
    if (!Number.isSafeInteger(total)) throw new Error(`JaCoCo ${type} aggregate total exceeds the safe integer range`);
    return { type, ...value, total, percentage: total === 0 ? null : value.covered / total * 100 };
  });
}

/** Parse a JaCoCo XML report without loading external entities or requiring a runtime dependency. */
export function importJaCoCoXml(xml: string, options: JaCoCoImportOptions = {}): JavaCoverageReport {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('maxBytes must be a positive safe integer');
  if (new TextEncoder().encode(xml).byteLength > maxBytes) throw new Error('JaCoCo XML exceeds the configured size limit');
  const report = parseXml(xml);
  const topLevelGroups = children(report, 'group');
  const topLevelNodes = topLevelGroups.length > 0 ? topLevelGroups : children(report, 'package');
  for (const group of topLevelGroups) validateGroupAggregates(group);
  const packageNodes = topLevelNodes.flatMap((node) => (
    node.name === 'package' ? [node] : collectPackageNodes(node)
  ));
  const packages: JavaCoveragePackage[] = packageNodes.map((pkg) => {
    const classNodes = children(pkg, 'class');
    const classes = classNodes.map(parseClass);
    const sourceFiles: JavaCoverageSourceFile[] = children(pkg, 'sourcefile').map((source) => ({
      name: source.attributes.name ?? '',
      lines: parseLines([source]),
      counters: counters(source),
    }));
    // JaCoCo package LINE counters are based on source files, not the sum of
    // class LINE counters: multiple classes can map to the same source line.
    const sourceFileNodes = children(pkg, 'sourcefile');
    assertCountersMatchChildren(pkg, classNodes, 'package', new Set(['LINE']));
    assertCountersMatchChildren(
      pkg,
      sourceFileNodes,
      'package sourcefile',
      new Set(['INSTRUCTION', 'BRANCH', 'COMPLEXITY', 'METHOD', 'CLASS']),
    );
    return { name: pkg.attributes.name ?? '', classes, sourceFiles, counters: counters(pkg) };
  });

  const reportCounters = counters(report);
  if (topLevelNodes.length > 0) assertCountersMatchChildren(report, topLevelNodes, 'report');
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
