import { describe, expect, it } from 'vitest';
import { analyzeJavaSource, linkUncoveredJaCoCoMethods } from '../src/java-source-analysis.js';
import { importJaCoCoXml } from '../src/jacoco-xml.js';

describe('analyzeJavaSource', () => {
  it('indexes package, class, methods and same-class method calls', () => {
    const result = analyzeJavaSource(`
      package com.example.payments;
      public class PaymentService {
        public void pay(String id) {
          validate(id);
          gateway.send(id);
        }
        private void validate(String id) { }
      }
    `, 'PaymentService.java');

    expect(result.packageName).toBe('com.example.payments');
    expect(result.types.map((type) => type.name)).toContain('PaymentService');
    expect(result.methods.map((method) => method.name)).toEqual(['pay', 'validate']);
    expect(result.calls.map((call) => call.calleeName)).toEqual(['validate', 'send']);
    expect(result.calls[0]?.resolvedTargetMethodId).toBe(result.methods[1]?.id);
    expect(result.calls[1]?.resolvedTargetMethodId).toBeNull();
  });

  it('ignores comments and string literals that resemble method calls', () => {
    const result = analyzeJavaSource(`
      class Example {
        void run() {
          // fakeCall();
          String text = "alsoFake()";
          realCall();
        }
        void realCall() { }
      }
    `);
    expect(result.calls.map((call) => call.calleeName)).toEqual(['realCall']);
  });

  it('reports unterminated comments and literals rather than silently truncating', () => {
    expect(() => analyzeJavaSource('class A { /* unfinished')).toThrow(/comment/);
    expect(() => analyzeJavaSource('class A { String s = "unfinished; }')).toThrow(/literal/);
  });

  it('does not claim runtime coverage or resolve ambiguous overloads', () => {
    const result = analyzeJavaSource(`
      class Example {
        void run() { send(1); }
        void send(int value) { }
        void send(String value) { }
      }
    `);
    expect(result.calls[0]?.resolvedTargetMethodId).toBeNull();
  });
});
