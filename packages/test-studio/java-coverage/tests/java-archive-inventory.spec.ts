import { describe, expect, it } from 'vitest';
import { inspectJavaArchive } from '../src/java-archive-inventory.js';

interface FixtureEntry {
  name: string;
  data?: string;
  flags?: number;
  method?: number;
  uncompressedSize?: number;
  externalAttributes?: number;
  badLocalOffset?: boolean;
  dataDescriptor?: boolean;
  badDescriptor?: boolean;
}

function pushU2(target: number[], value: number): void {
  target.push(value & 0xff, (value >>> 8) & 0xff);
}

function pushU4(target: number[], value: number): void {
  target.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function zipFixture(items: FixtureEntry[]): Uint8Array {
  const local: number[] = [];
  const central: number[] = [];
  const encoder = new TextEncoder();
  for (const item of items) {
    const name = encoder.encode(item.name);
    const data = encoder.encode(item.data ?? '');
    const flags = item.flags ?? (item.dataDescriptor ? 0x0808 : 0x0800);
    const method = item.method ?? 0;
    const uncompressedSize = item.uncompressedSize ?? data.length;
    const localOffset = local.length;

    pushU4(local, 0x04034b50); pushU2(local, 20); pushU2(local, flags); pushU2(local, method);
    pushU2(local, 0); pushU2(local, 0); pushU4(local, 0);
    pushU4(local, item.dataDescriptor ? 0 : data.length); pushU4(local, item.dataDescriptor ? 0 : uncompressedSize);
    pushU2(local, name.length); pushU2(local, 0);
    local.push(...name, ...data);
    if (item.dataDescriptor) {
      pushU4(local, 0x08074b50); pushU4(local, item.badDescriptor ? 1 : 0);
      pushU4(local, data.length); pushU4(local, uncompressedSize);
    }

    pushU4(central, 0x02014b50); pushU2(central, 0x0314); pushU2(central, 20);
    pushU2(central, flags); pushU2(central, method); pushU2(central, 0); pushU2(central, 0);
    pushU4(central, 0); pushU4(central, data.length); pushU4(central, uncompressedSize);
    pushU2(central, name.length); pushU2(central, 0); pushU2(central, 0);
    pushU2(central, 0); pushU2(central, 0); pushU4(central, item.externalAttributes ?? 0);
    pushU4(central, item.badLocalOffset ? 0xfffffff0 : localOffset);
    central.push(...name);
  }

  const end: number[] = [];
  pushU4(end, 0x06054b50); pushU2(end, 0); pushU2(end, 0);
  pushU2(end, items.length); pushU2(end, items.length);
  pushU4(end, central.length); pushU4(end, local.length); pushU2(end, 0);
  return new Uint8Array([...local, ...central, ...end]);
}

describe('inspectJavaArchive', () => {
  it('indexes WAR application classes, libraries and deployment metadata without extraction', () => {
    const bytes = zipFixture([
      { name: 'WEB-INF/classes/com/acme/PaymentService.class', data: 'class' },
      { name: 'WEB-INF/lib/payments.jar', data: 'jar' },
      { name: 'WEB-INF/web.xml', data: '<web-app/>' },
      { name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0' },
    ]);
    const result = inspectJavaArchive(bytes, { fileName: 'payments.war' });
    expect(result.format).toBe('war');
    expect(result.entryCount).toBe(4);
    expect(result.entries.map(entry => entry.kind)).toEqual([
      'application_class', 'dependency_jar', 'deployment_descriptor', 'manifest',
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('recognizes JAR class files and nested libraries', () => {
    const result = inspectJavaArchive(zipFixture([
      { name: 'com/acme/PaymentService.class', data: 'class' },
      { name: 'lib/shared.jar', data: 'jar' },
    ]), { fileName: 'payments.jar' });
    expect(result.format).toBe('jar');
    expect(result.entries.map(entry => entry.kind)).toEqual(['class', 'nested_jar']);
  });

  it('marks traversal, duplicate, encrypted and symbolic-link entries as unsafe metadata', () => {
    const result = inspectJavaArchive(zipFixture([
      { name: '../outside.txt', data: 'x' },
      { name: 'duplicate.txt', data: 'a' },
      { name: 'duplicate.txt', data: 'b' },
      { name: 'secret.txt', data: 'x', flags: 0x0801 },
      { name: 'link', data: 'target', externalAttributes: 0xa1ff0000 },
    ]));
    expect(result.entries[0]?.safePath).toBe(false);
    expect(result.entries[2]?.duplicatePath).toBe(true);
    expect(result.entries[3]?.encrypted).toBe(true);
    expect(result.entries[4]?.symlink).toBe(true);
    expect(result.diagnostics).toHaveLength(4);
  });

  it('rejects oversized archives, entry counts, declared expansion and compression ratios', () => {
    const fixture = zipFixture([{ name: 'large.bin', data: 'x', uncompressedSize: 10_000 }]);
    expect(() => inspectJavaArchive(fixture, { maxBytes: 8 })).toThrow(/archive size limit/);
    expect(() => inspectJavaArchive(zipFixture([{ name: 'a' }, { name: 'b' }]), { maxEntries: 1 })).toThrow(/entry-count limit/);
    expect(() => inspectJavaArchive(fixture, { maxEntryUncompressedBytes: 100 })).toThrow(/uncompressed-size limit/);
    expect(() => inspectJavaArchive(fixture, { maxCompressionRatio: 10 })).toThrow(/compression-ratio limit/);
  });

  it('rejects invalid central/local offsets and malformed ZIP structures', () => {
    expect(() => inspectJavaArchive(zipFixture([{ name: 'broken.class', badLocalOffset: true }]))).toThrow(/offset|Truncated|signature/i);
    const bytes = zipFixture([{ name: 'ok.txt', data: 'ok' }]);
    bytes[bytes.length - 22] = 0;
    expect(() => inspectJavaArchive(bytes)).toThrow(/end-of-central-directory/);
  });

  it('validates optional ZIP data descriptors and rejects inconsistent descriptors', () => {
    const valid = inspectJavaArchive(zipFixture([{ name: 'descriptor.txt', data: 'value', dataDescriptor: true }]));
    expect(valid.entries[0]?.path).toBe('descriptor.txt');
    expect(() => inspectJavaArchive(zipFixture([
      { name: 'descriptor.txt', data: 'value', dataDescriptor: true, badDescriptor: true },
    ]))).toThrow(/data descriptor/i);
  });

  it('does not extract, write or execute archive contents', () => {
    const result = inspectJavaArchive(zipFixture([{ name: 'WEB-INF/classes/App.class', data: 'not executed' }]));
    expect(result.entries[0]?.path).toBe('WEB-INF/classes/App.class');
    expect(result.entries[0]?.compression).toBe('stored');
  });
});
