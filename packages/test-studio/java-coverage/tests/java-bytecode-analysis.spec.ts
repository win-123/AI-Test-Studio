import { describe, expect, it } from 'vitest';
import { analyzeJavaClassFile, buildJavaBytecodeCallGraph, linkJavaBytecodeMethodsToSource } from '../src/java-bytecode-analysis.js';
import { analyzeJavaSource } from '../src/java-source-analysis.js';
import { analyzeSpringJavaBytecode } from '../src/java-framework-analysis.js';

function classFixture(): Uint8Array {
  const bytes: number[] = [];
  const u1 = (n: number) => bytes.push(n & 0xff);
  const u2 = (n: number) => { u1(n >>> 8); u1(n); };
  const u4 = (n: number) => { u1(n >>> 24); u1(n >>> 16); u1(n >>> 8); u1(n); };
  const utf = (value: string) => { u1(1); u2(value.length); for (const ch of value) u1(ch.charCodeAt(0)); };
  u4(0xcafebabe); u2(0); u2(61); u2(22);
  utf('sample/Foo'); u1(7); u2(1);
  utf('java/lang/Object'); u1(7); u2(3);
  utf('run'); utf('()V'); utf('Code'); utf('target');
  u1(12); u2(8); u2(6);
  u1(10); u2(2); u2(9);
  utf('LineNumberTable'); utf('SourceFile'); utf('Foo.java');
  utf('RuntimeVisibleAnnotations');
  utf('Lorg/springframework/web/bind/annotation/RestController;');
  utf('Lorg/springframework/web/bind/annotation/GetMapping;');
  utf('value'); utf('/payments');
  utf('Lorg/springframework/web/bind/annotation/RequestMapping;');
  utf('path'); utf('/api');
  u2(0x0021); u2(2); u2(4); u2(0); u2(0); u2(2);
  // run(): aload_0; invokevirtual sample/Foo.target()V; return
  u2(0x0001); u2(5); u2(6); u2(2); u2(7); u4(29);
  u2(1); u2(1); u4(5); u1(0x2a); u1(0xb6); u2(10); u1(0xb1);
  u2(0); u2(1); u2(11); u4(6); u2(1); u2(0); u2(42);
  // Runtime-visible @GetMapping on run().
  u2(14); u4(12); u2(1); u2(16); u2(1); u2(17); u1(91); u2(1); u1(115); u2(18);
  // target(): return
  u2(0x0001); u2(8); u2(6); u2(1); u2(7); u4(13);
  u2(0); u2(1); u4(1); u1(0xb1); u2(0); u2(0);
  // SourceFile class attribute
  u2(2); u2(12); u4(2); u2(13);
  // Runtime-visible @RestController and class-level @RequestMapping(path = ["/api"]).
  u2(14); u4(18); u2(2); u2(15); u2(0);
  u2(19); u2(1); u2(20); u1(91); u2(1); u1(115); u2(21);
  return new Uint8Array(bytes);
}

describe('analyzeJavaClassFile', () => {
  it('indexes class metadata, methods, invoke instructions and source lines', () => {
    const result = analyzeJavaClassFile(classFixture());
    expect(result.className).toBe('sample/Foo');
    expect(result.superName).toBe('java/lang/Object');
    expect(result.sourceFile).toBe('Foo.java');
    expect(result.methods.map(method => method.name)).toEqual(['run', 'target']);
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]).toMatchObject({
      owner: 'sample/Foo', name: 'target', invocation: 'virtual',
      bytecodeOffset: 1, sourceLine: 42,
      resolvedTarget: 'sample/Foo#target()V',
    });
  });

  it('reads runtime-visible class and method annotations without loading the class', () => {
    const result = analyzeJavaClassFile(classFixture());
    expect(result.annotations.map(annotation => annotation.descriptor)).toEqual([
      'Lorg/springframework/web/bind/annotation/RestController;',
      'Lorg/springframework/web/bind/annotation/RequestMapping;',
    ]);
    expect(result.methods[0]?.annotations.map(annotation => annotation.descriptor)).toEqual([
      'Lorg/springframework/web/bind/annotation/GetMapping;',
    ]);
  });

  it('identifies Spring MVC endpoints and links their resolved downstream service calls', () => {
    const controller = analyzeJavaClassFile(classFixture());
    const service = {
      ...controller,
      className: 'sample/PaymentService',
      annotations: [{ descriptor: 'Lorg/springframework/stereotype/Service;', values: {} }],
      methods: [{ ...controller.methods[1]!, name: 'save' }],
      calls: [],
    };
    const graph = {
      nodes: [
        { id: 'sample/Foo#run()V', className: 'sample/Foo', name: 'run', descriptor: '()V', accessFlags: 1 },
        { id: 'sample/PaymentService#save()V', className: 'sample/PaymentService', name: 'save', descriptor: '()V', accessFlags: 1 },
      ],
      edges: [{
        callerId: 'sample/Foo#run()V', targetId: 'sample/PaymentService#save()V',
        owner: 'sample/PaymentService', name: 'save', descriptor: '()V',
        resolution: 'resolved' as const, sourceLine: 42,
      }],
    };
    const result = analyzeSpringJavaBytecode([controller, service], graph);
    expect(result.components.map(component => component.role)).toEqual(['controller', 'service']);
    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]).toMatchObject({
      controllerClass: 'sample/Foo',
      methodName: 'run',
      httpMethods: ['GET'],
      path: '/api/payments',
      downstreamComponents: ['sample/PaymentService'],
      reachableMethodIds: ['sample/Foo#run()V', 'sample/PaymentService#save()V'],
    });
  });

  it('rejects invalid magic, truncated attributes and oversized inputs', () => {
    expect(() => analyzeJavaClassFile(new Uint8Array([0, 1, 2, 3]))).toThrow(/Truncated|magic/);
    const fixture = classFixture();
    expect(() => analyzeJavaClassFile(fixture.subarray(0, fixture.length - 4))).toThrow(/Truncated|invalid/);
    expect(() => analyzeJavaClassFile(fixture, { maxBytes: 8 })).toThrow(/size limit/);
  });

  it('does not load or execute bytecode', () => {
    const result = analyzeJavaClassFile(classFixture());
    expect(result.diagnostics).toEqual([]);
  });

  it('builds a call graph and links bytecode methods to source declarations', () => {
    const bytecode = analyzeJavaClassFile(classFixture());
    const graph = buildJavaBytecodeCallGraph([bytecode]);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toMatchObject([{
      callerId: 'sample/Foo#run()V',
      targetId: 'sample/Foo#target()V',
      resolution: 'resolved',
      sourceLine: 42,
    }]);
    const source = analyzeJavaSource(`
      package sample;
      class Foo {
        void run() { target(); }
        void target() { }
      }
    `);
    const links = linkJavaBytecodeMethodsToSource([bytecode], [source]);
    expect(links.map(link => link.status)).toEqual(['matched', 'matched']);
    expect(links[0]?.sourceMethodId).toBe(source.methods[0]?.id);
  });

});
