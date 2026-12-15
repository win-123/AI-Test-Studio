import { describe, expect, it } from 'vitest';
import { importJaCoCoXml } from '../src/index.js';

const fixture = `<?xml version="1.0" encoding="UTF-8"?>
<report name="payments">
  <package name="com/example/payments">
    <class id="fedcba9876543210" name="com/example/payments/PaymentService" sourcefilename="PaymentService.java">
      <method name="pay" desc="(Ljava/lang/String;)V" line="12">
        <counter type="METHOD" missed="0" covered="1"/>
      </method>
      <method name="refund" desc="(Ljava/lang/String;)V" line="30">
        <counter type="METHOD" missed="1" covered="0"/>
      </method>
      <counter type="INSTRUCTION" missed="2" covered="3"/>
      <counter type="BRANCH" missed="1" covered="2"/>
      <counter type="LINE" missed="1" covered="1"/>
      <counter type="METHOD" missed="1" covered="1"/>
      <counter type="CLASS" missed="0" covered="1"/>
    </class>
    <sourcefile name="PaymentService.java">
      <line nr="12" mi="0" ci="3" mb="0" cb="2"/>
      <line nr="30" mi="2" ci="0" mb="1" cb="0"/>
      <counter type="INSTRUCTION" missed="2" covered="3"/>
      <counter type="BRANCH" missed="1" covered="2"/>
      <counter type="LINE" missed="1" covered="1"/>
    </sourcefile>
    <counter type="INSTRUCTION" missed="2" covered="3"/>
    <counter type="BRANCH" missed="1" covered="2"/>
    <counter type="LINE" missed="1" covered="1"/>
    <counter type="METHOD" missed="1" covered="1"/>
    <counter type="CLASS" missed="0" covered="1"/>
  </package>
  <counter type="INSTRUCTION" missed="2" covered="3"/>
  <counter type="BRANCH" missed="1" covered="2"/>
  <counter type="LINE" missed="1" covered="1"/>
  <counter type="METHOD" missed="1" covered="1"/>
  <counter type="CLASS" missed="0" covered="1"/>
</report>`;

describe('importJaCoCoXml', () => {
  it('imports report totals, methods, lines and uncovered branch locations from JaCoCo package-level source files', () => {
    const result = importJaCoCoXml(fixture);
    expect(result.reportName).toBe('payments');
    expect(result.packages[0]?.classes[0]?.methods).toHaveLength(2);
    expect(result.packages[0]?.classes[0]?.classId).toBe('fedcba9876543210');
    expect(result.packages[0]?.sourceFiles).toHaveLength(1);
    expect(result.packages[0]?.sourceFiles[0]?.lines).toHaveLength(2);
    expect(result.totals.lines?.percentage).toBe(50);
    expect(result.totals.branches?.missed).toBe(1);
    expect(result.uncovered.methods).toEqual([{
      className: 'com/example/payments/PaymentService',
      methodName: 'refund',
      descriptor: '(Ljava/lang/String;)V',
    }]);
    expect(result.uncovered.lines).toEqual([{
      className: 'com/example/payments/PaymentService',
      sourceFile: 'PaymentService.java',
      line: 30,
    }]);
    expect(result.uncovered.branches[0]?.missed).toBe(1);
  });

  it('preserves reports without class IDs and rejects malformed class IDs', () => {
    const legacy = importJaCoCoXml('<report><package name="p"><class name="p/Legacy" sourcefilename="Legacy.java"/></package></report>');
    expect(legacy.packages[0]?.classes[0]?.classId).toBeNull();
    expect(() => importJaCoCoXml('<report><package name="p"><class id="not-a-class-id" name="p/Bad"/></package></report>')).toThrow(/class id/i);
  });

  it('keeps percentages null when a counter has no executable elements', () => {
    const result = importJaCoCoXml('<report name="empty"><counter type="BRANCH" missed="0" covered="0"/></report>');
    expect(result.totals.branches?.percentage).toBeNull();
  });

  it('rejects DTD and custom entity declarations', () => {
    expect(() => importJaCoCoXml('<!DOCTYPE report [<!ENTITY x "y">]><report/>')).toThrow(/DOCTYPE/);
  });

  it('rejects malformed XML and invalid counters', () => {
    expect(() => importJaCoCoXml('<report><package></report>')).toThrow(/Mismatched|Unclosed/);
    expect(() => importJaCoCoXml('<report><counter type="LINE" missed="-1" covered="0"/></report>')).toThrow(/integer/);
  });

  it('decodes predefined XML entities in attributes', () => {
    const result = importJaCoCoXml('<report name="payments &amp; refunds"/>');
    expect(result.reportName).toBe('payments & refunds');
  });

  it('rejects unknown and unterminated XML entity references', () => {
    expect(() => importJaCoCoXml('<report name="payments &external;"/>')).toThrow(/entity/i);
    expect(() => importJaCoCoXml('<report name="payments &"/>')).toThrow(/entity/i);
  });

  it('rejects duplicate attributes and invalid XML character references', () => {
    expect(() => importJaCoCoXml('<report name="one" name="two"/>')).toThrow(/Duplicate XML attribute/);
    expect(() => importJaCoCoXml('<report name="&#0;"/>')).toThrow(/Invalid XML character reference/);
  });

  it('rejects duplicate counter types instead of silently selecting the first value', () => {
    const xml = '<report><counter type="LINE" missed="1" covered="0"/><counter type="LINE" missed="0" covered="1"/></report>';
    expect(() => importJaCoCoXml(xml)).toThrow(/Duplicate JaCoCo counter type/);
  });

  it('requires both missed and covered values on every counter', () => {
    expect(() => importJaCoCoXml('<report><counter type="LINE" missed="1"/></report>')).toThrow(/Missing required XML attribute "covered"/);
  });

  it('rejects counter totals that exceed the safe integer range', () => {
    expect(() => importJaCoCoXml('<report><counter type="LINE" missed="9007199254740991" covered="1"/></report>')).toThrow(/safe integer range/);
  });

  it('rejects duplicate line numbers in one source file', () => {
    const xml = '<report><package name="p"><sourcefile name="A.java"><line nr="4" mi="1" ci="0" mb="0" cb="0"/><line nr="4" mi="0" ci="1" mb="0" cb="0"/></sourcefile></package></report>';
    expect(() => importJaCoCoXml(xml)).toThrow(/Duplicate JaCoCo source line/);
  });

  it('validates JVM method descriptors before accepting method records', () => {
    const valid = '<report><package name="p"><class name="A"><method name="run" desc="([Ljava/lang/String;I)[[B"/></class></package></report>';
    expect(() => importJaCoCoXml(valid)).not.toThrow();
    for (const descriptor of ['run()V', '(V)V', '(Ljava/lang/String)V', '([)V', '()VV', '(I)']) {
      const xml = `<report><package name="p"><class name="A"><method name="run" desc="${descriptor}"/></class></package></report>`;
      expect(() => importJaCoCoXml(xml)).toThrow(/Invalid JVM method descriptor/);
    }
  });

  it('rejects non-positive first executable line numbers on methods', () => {
    expect(() => importJaCoCoXml('<report><package name="p"><class name="A"><method name="run" desc="()V" line="0"/></class></package></report>')).toThrow(/greater than zero/);
  });
  it('rejects duplicate method signatures and duplicate classes within a package', () => {
    const duplicateMethod = '<report><package name="p"><class name="A"><method name="run" desc="()V"/><method name="run" desc="()V"/></class></package></report>';
    const duplicateClass = '<report><package name="p"><class name="A"/><class name="A"/></package></report>';
    expect(() => importJaCoCoXml(duplicateMethod)).toThrow(/Duplicate JaCoCo method signature/);
    expect(() => importJaCoCoXml(duplicateClass)).toThrow(/Duplicate JaCoCo class name/);
  });

  it('rejects duplicate package and source-file records', () => {
    const duplicatePackage = '<report><package name="p"/><package name="p"/></report>';
    const duplicateSource = '<report><package name="p"><sourcefile name="A.java"/><sourcefile name="A.java"/></package></report>';
    expect(() => importJaCoCoXml(duplicatePackage)).toThrow(/Duplicate JaCoCo package name/);
    expect(() => importJaCoCoXml(duplicateSource)).toThrow(/Duplicate JaCoCo source file/);
  });

  it('enforces the import size limit', () => {
    expect(() => importJaCoCoXml('<report/>', { maxBytes: 4 })).toThrow(/size limit/);
  });
});
