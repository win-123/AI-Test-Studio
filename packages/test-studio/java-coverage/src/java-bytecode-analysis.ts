export type JavaBytecodeAnnotationValue =
  | { kind: 'string'; value: string }
  | { kind: 'enum'; typeName: string; constantName: string }
  | { kind: 'class'; descriptor: string }
  | { kind: 'constant'; constantPoolIndex: number }
  | { kind: 'annotation'; annotation: JavaBytecodeAnnotation }
  | { kind: 'array'; values: JavaBytecodeAnnotationValue[] };

export interface JavaBytecodeAnnotation {
  descriptor: string;
  values: Record<string, JavaBytecodeAnnotationValue>;
}

export interface JavaBytecodeCall {
  callerName: string;
  callerDescriptor: string;
  owner: string | null;
  name: string;
  descriptor: string;
  opcode: number;
  invocation: 'virtual' | 'special' | 'static' | 'interface' | 'dynamic';
  bytecodeOffset: number;
  sourceLine: number | null;
  resolvedTarget: string | null;
}

export interface JavaBytecodeMethod {
  name: string;
  descriptor: string;
  accessFlags: number;
  maxStack: number | null;
  maxLocals: number | null;
  codeLength: number;
  lineNumbers: Array<{ bytecodeOffset: number; line: number }>;
  calls: JavaBytecodeCall[];
  annotations: JavaBytecodeAnnotation[];
}

export interface JavaBytecodeAnalysis {
  className: string;
  superName: string | null;
  interfaces: string[];
  majorVersion: number;
  minorVersion: number;
  accessFlags: number;
  sourceFile: string | null;
  annotations: JavaBytecodeAnnotation[];
  methods: JavaBytecodeMethod[];
  calls: JavaBytecodeCall[];
  diagnostics: string[];
}

export interface JavaBytecodeOptions {
  maxBytes?: number;
}

type CpEntry =
  | { tag: 1; value: string }
  | { tag: 7; nameIndex: number }
  | { tag: 9 | 10 | 11; classIndex: number; nameAndTypeIndex: number }
  | { tag: 12; nameIndex: number; descriptorIndex: number }
  | { tag: 17 | 18; bootstrapIndex: number; nameAndTypeIndex: number }
  | { tag: 3 | 4 | 5 | 6 | 8 | 15 | 16 | 19 | 20 };

class ClassReader {
  offset = 0;
  constructor(readonly bytes: Uint8Array, readonly end = bytes.length) {}
  ensure(length: number): void {
    if (!Number.isSafeInteger(length) || length < 0 || this.offset + length > this.end) {
      throw new Error('Truncated or invalid Java class file');
    }
  }
  u1(): number { this.ensure(1); return this.bytes[this.offset++]!; }
  u2(): number { this.ensure(2); const n = this.bytes[this.offset]! * 256 + this.bytes[this.offset + 1]!; this.offset += 2; return n; }
  u4(): number {
    this.ensure(4);
    const n = this.bytes[this.offset]! * 0x1000000
      + this.bytes[this.offset + 1]! * 0x10000
      + this.bytes[this.offset + 2]! * 0x100
      + this.bytes[this.offset + 3]!;
    this.offset += 4;
    return n;
  }
  take(length: number): Uint8Array { this.ensure(length); const value = this.bytes.subarray(this.offset, this.offset + length); this.offset += length; return value; }
  sub(length: number): ClassReader { return new ClassReader(this.take(length)); }
}

function decodeModifiedUtf8(bytes: Uint8Array): string {
  const units: number[] = [];
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++]!;
    if ((first & 0x80) === 0) { units.push(first); continue; }
    if ((first & 0xe0) === 0xc0) {
      if (i >= bytes.length) throw new Error('Invalid modified UTF-8 in Java constant pool');
      const second = bytes[i++]!;
      if ((second & 0xc0) !== 0x80) throw new Error('Invalid modified UTF-8 in Java constant pool');
      units.push(((first & 0x1f) << 6) | (second & 0x3f));
      continue;
    }
    if ((first & 0xf0) === 0xe0) {
      if (i + 1 >= bytes.length) throw new Error('Invalid modified UTF-8 in Java constant pool');
      const second = bytes[i++]!, third = bytes[i++]!;
      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80) {
        throw new Error('Invalid modified UTF-8 in Java constant pool');
      }
      units.push(((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f));
      continue;
    }
    throw new Error('Invalid modified UTF-8 in Java constant pool');
  }
  let value = '';
  for (let i = 0; i < units.length; i += 8192) value += String.fromCharCode(...units.slice(i, i + 8192));
  return value;
}

function readConstantPool(reader: ClassReader): CpEntry[] {
  const count = reader.u2();
  const pool: CpEntry[] = new Array(count);
  for (let i = 1; i < count; i++) {
    const tag = reader.u1();
    switch (tag) {
      case 1: pool[i] = { tag, value: decodeModifiedUtf8(reader.take(reader.u2())) }; break;
      case 3: case 4: reader.take(4); pool[i] = { tag }; break;
      case 5: case 6: reader.take(8); pool[i] = { tag }; i++; break;
      case 7: pool[i] = { tag, nameIndex: reader.u2() }; break;
      case 8: case 16: case 19: case 20: reader.take(2); pool[i] = { tag }; break;
      case 9: case 10: case 11:
        pool[i] = { tag, classIndex: reader.u2(), nameAndTypeIndex: reader.u2() };
        break;
      case 12: pool[i] = { tag, nameIndex: reader.u2(), descriptorIndex: reader.u2() }; break;
      case 17: case 18:
        pool[i] = { tag, bootstrapIndex: reader.u2(), nameAndTypeIndex: reader.u2() };
        break;
      case 15: reader.take(3); pool[i] = { tag }; break;
      default: throw new Error(`Unsupported Java constant-pool tag: ${tag}`);
    }
  }
  return pool;
}

function utf8(pool: CpEntry[], index: number): string {
  const entry = pool[index];
  if (entry?.tag !== 1) throw new Error(`Invalid Java constant-pool UTF-8 index: ${index}`);
  return entry.value;
}

function className(pool: CpEntry[], index: number): string {
  const entry = pool[index];
  if (entry?.tag !== 7) throw new Error(`Invalid Java constant-pool class index: ${index}`);
  return utf8(pool, entry.nameIndex);
}

function memberReference(pool: CpEntry[], index: number): { owner: string; name: string; descriptor: string } {
  const entry = pool[index];
  if (entry?.tag !== 10 && entry?.tag !== 11) {
    throw new Error(`Invalid Java method reference index: ${index}`);
  }
  const nameAndType = pool[entry.nameAndTypeIndex];
  if (nameAndType?.tag !== 12) throw new Error('Invalid Java NameAndType constant');
  return {
    owner: className(pool, entry.classIndex),
    name: utf8(pool, nameAndType.nameIndex),
    descriptor: utf8(pool, nameAndType.descriptorIndex),
  };
}

function dynamicReference(pool: CpEntry[], index: number): { name: string; descriptor: string } {
  const entry = pool[index];
  if (entry?.tag !== 18) throw new Error(`Invalid invokedynamic constant index: ${index}`);
  const nameAndType = pool[entry.nameAndTypeIndex];
  if (nameAndType?.tag !== 12) throw new Error('Invalid invokedynamic NameAndType constant');
  return { name: utf8(pool, nameAndType.nameIndex), descriptor: utf8(pool, nameAndType.descriptorIndex) };
}

function readAnnotationValue(reader: ClassReader, pool: CpEntry[], depth = 0): JavaBytecodeAnnotationValue {
  if (depth > 32) throw new Error('Java annotation nesting exceeds the supported depth');
  const tag = String.fromCharCode(reader.u1());
  if (tag === 's') return { kind: 'string', value: utf8(pool, reader.u2()) };
  if (tag === 'e') return { kind: 'enum', typeName: utf8(pool, reader.u2()), constantName: utf8(pool, reader.u2()) };
  if (tag === 'c') return { kind: 'class', descriptor: utf8(pool, reader.u2()) };
  if (tag === '@') return { kind: 'annotation', annotation: readAnnotation(reader, pool, depth + 1) };
  if (tag === '[') {
    const count = reader.u2();
    if (count > 10_000) throw new Error('Java annotation array exceeds the supported item limit');
    return { kind: 'array', values: Array.from({ length: count }, () => readAnnotationValue(reader, pool, depth + 1)) };
  }
  if ('BCDFIJSZ'.includes(tag)) return { kind: 'constant', constantPoolIndex: reader.u2() };
  throw new Error(`Unsupported Java annotation element tag: ${tag}`);
}

function readAnnotation(reader: ClassReader, pool: CpEntry[], depth = 0): JavaBytecodeAnnotation {
  if (depth > 32) throw new Error('Java annotation nesting exceeds the supported depth');
  const descriptor = utf8(pool, reader.u2());
  const pairCount = reader.u2();
  const values: Record<string, JavaBytecodeAnnotationValue> = {};
  for (let i = 0; i < pairCount; i++) {
    const name = utf8(pool, reader.u2());
    if (Object.hasOwn(values, name)) throw new Error(`Duplicate Java annotation element: ${name}`);
    values[name] = readAnnotationValue(reader, pool, depth + 1);
  }
  return { descriptor, values };
}

function readAnnotationAttribute(reader: ClassReader, pool: CpEntry[]): JavaBytecodeAnnotation[] {
  const count = reader.u2();
  if (count > 10_000) throw new Error('Java annotation count exceeds the supported item limit');
  return Array.from({ length: count }, () => readAnnotation(reader, pool));
}

function appendAnnotations(
  attributeName: string,
  attribute: ClassReader,
  pool: CpEntry[],
  annotations: JavaBytecodeAnnotation[],
): void {
  if (attributeName === 'RuntimeVisibleAnnotations' || attributeName === 'RuntimeInvisibleAnnotations') {
    annotations.push(...readAnnotationAttribute(attribute, pool));
  }
}

function instructionLength(code: Uint8Array, offset: number): number {
  const opcode = code[offset]!;
  if (opcode === 0xaa) {
    const aligned = offset + 1 + ((4 - ((offset + 1) % 4)) % 4);
    if (aligned + 12 > code.length) throw new Error('Invalid tableswitch instruction');
    const low = readI4(code, aligned + 4), high = readI4(code, aligned + 8);
    const count = high - low + 1;
    if (count < 0 || count > (code.length - aligned - 12) / 4) throw new Error('Invalid tableswitch range');
    return aligned - offset + 12 + count * 4;
  }
  if (opcode === 0xab) {
    const aligned = offset + 1 + ((4 - ((offset + 1) % 4)) % 4);
    if (aligned + 8 > code.length) throw new Error('Invalid lookupswitch instruction');
    const pairs = readI4(code, aligned + 4);
    if (pairs < 0 || pairs > (code.length - aligned - 8) / 8) throw new Error('Invalid lookupswitch range');
    return aligned - offset + 8 + pairs * 8;
  }
  if (opcode === 0xc4) {
    const modified = code[offset + 1];
    if (modified === 0x84) return 6;
    return 4;
  }
  if (opcode === 0x10 || opcode === 0x12 || (opcode >= 0x15 && opcode <= 0x19)
    || (opcode >= 0x36 && opcode <= 0x3a) || opcode === 0xa9 || opcode === 0xbc) return 2;
  if (opcode === 0x11 || opcode === 0x13 || opcode === 0x14
    || (opcode >= 0x99 && opcode <= 0xa8) || opcode === 0xc6 || opcode === 0xc7
    || opcode === 0xc8 || opcode === 0xc9 || opcode === 0x84
    || (opcode >= 0xb2 && opcode <= 0xb8) || opcode === 0xbb || opcode === 0xbd
    || opcode === 0xc0 || opcode === 0xc1) return opcode === 0xc8 || opcode === 0xc9 ? 5 : opcode === 0x84 ? 3 : 3;
  if (opcode === 0xb9 || opcode === 0xba) return 5;
  if (opcode === 0xc5) return 4;
  return 1;
}

function readI4(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
}

function sourceLineAt(lines: Array<{ bytecodeOffset: number; line: number }>, offset: number): number | null {
  let line: number | null = null;
  for (const item of lines) {
    if (item.bytecodeOffset > offset) break;
    line = item.line;
  }
  return line;
}

function readCodeAttribute(reader: ClassReader, pool: CpEntry[], methodName: string, methodDescriptor: string) {
  const maxStack = reader.u2(), maxLocals = reader.u2();
  const codeLength = reader.u4();
  const code = reader.take(codeLength);
  const exceptionCount = reader.u2();
  reader.take(exceptionCount * 8);
  const nestedCount = reader.u2();
  const lineNumbers: Array<{ bytecodeOffset: number; line: number }> = [];
  for (let i = 0; i < nestedCount; i++) {
    const name = utf8(pool, reader.u2());
    const length = reader.u4();
    const attribute = reader.sub(length);
    if (name === 'LineNumberTable') {
      const count = attribute.u2();
      for (let j = 0; j < count; j++) lineNumbers.push({ bytecodeOffset: attribute.u2(), line: attribute.u2() });
    }
  }
  lineNumbers.sort((a, b) => a.bytecodeOffset - b.bytecodeOffset);
  const calls: JavaBytecodeCall[] = [];
  for (let offset = 0; offset < code.length;) {
    const opcode = code[offset]!;
    if (opcode >= 0xb6 && opcode <= 0xb9) {
      const index = code[offset + 1]! * 256 + code[offset + 2]!;
      const target = memberReference(pool, index);
      calls.push({
        callerName: methodName, callerDescriptor: methodDescriptor,
        owner: target.owner, name: target.name, descriptor: target.descriptor,
        opcode, invocation: opcode === 0xb6 ? 'virtual' : opcode === 0xb7 ? 'special' : opcode === 0xb8 ? 'static' : 'interface',
        bytecodeOffset: offset, sourceLine: sourceLineAt(lineNumbers, offset), resolvedTarget: null,
      });
    } else if (opcode === 0xba) {
      const index = code[offset + 1]! * 256 + code[offset + 2]!;
      const target = dynamicReference(pool, index);
      calls.push({
        callerName: methodName, callerDescriptor: methodDescriptor,
        owner: null, name: target.name, descriptor: target.descriptor,
        opcode, invocation: 'dynamic', bytecodeOffset: offset,
        sourceLine: sourceLineAt(lineNumbers, offset), resolvedTarget: null,
      });
    }
    const length = instructionLength(code, offset);
    if (length < 1 || offset + length > code.length) throw new Error('Invalid Java bytecode instruction boundary');
    offset += length;
  }
  return { maxStack, maxLocals, codeLength, lineNumbers, calls };
}

/**
 * Parses a Java class file without loading or executing it.
 * Only symbolic invocation instructions are indexed; invokedynamic remains unresolved.
 */
export function analyzeJavaClassFile(bytes: Uint8Array, options: JavaBytecodeOptions = {}): JavaBytecodeAnalysis {
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error('Java class file is empty or exceeds the configured size limit');
  }
  const reader = new ClassReader(bytes);
  if (reader.u4() !== 0xcafebabe) throw new Error('Invalid Java class file magic');
  const minorVersion = reader.u2(), majorVersion = reader.u2();
  const pool = readConstantPool(reader);
  const accessFlags = reader.u2();
  const thisClass = reader.u2(), superClass = reader.u2();
  const thisName = className(pool, thisClass);
  const superName = superClass === 0 ? null : className(pool, superClass);
  const interfaceCount = reader.u2();
  const interfaces = Array.from({ length: interfaceCount }, () => className(pool, reader.u2()));
  const fieldCount = reader.u2();
  for (let i = 0; i < fieldCount; i++) {
    reader.take(6);
    const attrs = reader.u2();
    for (let j = 0; j < attrs; j++) { reader.u2(); reader.take(reader.u4()); }
  }
  const methodCount = reader.u2();
  const methods: JavaBytecodeMethod[] = [];
  for (let i = 0; i < methodCount; i++) {
    const flags = reader.u2();
    const name = utf8(pool, reader.u2());
    const descriptor = utf8(pool, reader.u2());
    const attributeCount = reader.u2();
    let codeInfo = { maxStack: null as number | null, maxLocals: null as number | null, codeLength: 0, lineNumbers: [] as Array<{bytecodeOffset:number;line:number}>, calls: [] as JavaBytecodeCall[] };
    const annotations: JavaBytecodeAnnotation[] = [];
    for (let j = 0; j < attributeCount; j++) {
      const attributeName = utf8(pool, reader.u2());
      const attribute = reader.sub(reader.u4());
      if (attributeName === 'Code') codeInfo = readCodeAttribute(attribute, pool, name, descriptor);
      appendAnnotations(attributeName, attribute, pool, annotations);
    }
    methods.push({ name, descriptor, accessFlags: flags, annotations, ...codeInfo });
  }
  const sourceFileAttribute = { value: null as string | null };
  const classAnnotations: JavaBytecodeAnnotation[] = [];
  const classAttributeCount = reader.u2();
  for (let i = 0; i < classAttributeCount; i++) {
    const name = utf8(pool, reader.u2());
    const attribute = reader.sub(reader.u4());
    if (name === 'SourceFile') sourceFileAttribute.value = utf8(pool, attribute.u2());
    appendAnnotations(name, attribute, pool, classAnnotations);
  }
  const calls = methods.flatMap(method => method.calls);
  for (const call of calls) {
    if (call.owner !== thisName) continue;
    const candidates = methods.filter(method => method.name === call.name && method.descriptor === call.descriptor);
    if (candidates.length === 1) call.resolvedTarget = `${thisName}#${call.name}${call.descriptor}`;
  }
  return {
    className: thisName, superName, interfaces, majorVersion, minorVersion,
    accessFlags, sourceFile: sourceFileAttribute.value, annotations: classAnnotations, methods, calls, diagnostics: [],
  };
}

export interface JavaBytecodeCallGraphEdge {
  callerId: string;
  targetId: string | null;
  owner: string | null;
  name: string;
  descriptor: string;
  resolution: 'resolved' | 'external' | 'dynamic';
  sourceLine: number | null;
}

export interface JavaBytecodeCallGraph {
  nodes: Array<{ id: string; className: string; name: string; descriptor: string; accessFlags: number }>;
  edges: JavaBytecodeCallGraphEdge[];
}

/** Builds a cross-class symbolic call graph from the supplied class files only. */
export function buildJavaBytecodeCallGraph(analyses: JavaBytecodeAnalysis[]): JavaBytecodeCallGraph {
  const nodes = analyses.flatMap(analysis => analysis.methods.map(method => ({
    id: `${analysis.className}#${method.name}${method.descriptor}`,
    className: analysis.className,
    name: method.name,
    descriptor: method.descriptor,
    accessFlags: method.accessFlags,
  })));
  const known = new Set(nodes.map(node => node.id));
  const edges = analyses.flatMap(analysis => analysis.calls.map(call => {
    const callerId = `${analysis.className}#${call.callerName}${call.callerDescriptor}`;
    const targetId = call.owner === null ? null : `${call.owner}#${call.name}${call.descriptor}`;
    const resolution = call.invocation === 'dynamic'
      ? 'dynamic' as const
      : targetId !== null && known.has(targetId) ? 'resolved' as const : 'external' as const;
    return {
      callerId, targetId: resolution === 'resolved' ? targetId : null,
      owner: call.owner, name: call.name, descriptor: call.descriptor,
      resolution, sourceLine: call.sourceLine,
    };
  }));
  return { nodes, edges };
}

export interface JavaBytecodeSourceMethodLink {
  className: string;
  methodName: string;
  descriptor: string;
  status: 'matched' | 'ambiguous' | 'not_found';
  sourceMethodId: string | null;
  candidateMethodIds: string[];
}

function methodDescriptorParameterCount(descriptor: string): number | null {
  if (!descriptor.startsWith('(')) return null;
  let index = 1, count = 0;
  while (index < descriptor.length && descriptor[index] !== ')') {
    while (descriptor[index] === '[') index++;
    if (descriptor[index] === 'L') {
      const end = descriptor.indexOf(';', index);
      if (end < 0) return null;
      index = end + 1;
    } else if ('BCDFIJSZ'.includes(descriptor[index] ?? '')) index++;
    else return null;
    count++;
  }
  return descriptor[index] === ')' ? count : null;
}

/** Links bytecode methods to source-index methods without guessing Java parameter types. */
export function linkJavaBytecodeMethodsToSource(
  bytecode: JavaBytecodeAnalysis[],
  sources: import('./java-source-analysis.js').JavaSourceAnalysis[],
): JavaBytecodeSourceMethodLink[] {
  const sourceMethods = sources.flatMap(source => source.methods);
  return bytecode.flatMap(analysis => analysis.methods.map(method => {
    const className = analysis.className.replaceAll('/', '.');
    const parameterCount = methodDescriptorParameterCount(method.descriptor);
    const candidates = sourceMethods.filter(source =>
      source.className === className
      && source.name === method.name
      && parameterCount !== null
      && source.parameterCount === parameterCount,
    );
    return {
      className: analysis.className,
      methodName: method.name,
      descriptor: method.descriptor,
      status: candidates.length === 1 ? 'matched' : candidates.length > 1 ? 'ambiguous' : 'not_found',
      sourceMethodId: candidates.length === 1 ? candidates[0]!.id : null,
      candidateMethodIds: candidates.map(candidate => candidate.id),
    };
  }));
}
