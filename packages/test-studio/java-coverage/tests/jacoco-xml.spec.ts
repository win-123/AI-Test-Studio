import { describe, expect, it } from 'vitest';
import { importJaCoCoXml } from '../src/index.js';

const fixture = `<?xml version="1.0" encoding="UTF-8"?>
<report name="payments">
  <package name="com/example/payments">
    <class name="com/example/payments/PaymentService" sourcefilename="PaymentService.java">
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
  it('imports report totals, methods, lines and uncovered branch locations', () => {
    const result = importJaCoCoXml(fixture);
    expect(result.reportName).toBe('payments');
    expect(result.packages[0]?.classes[0]?.methods).toHaveLength(2);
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

  it('enforces the import size limit', () => {
    expect(() => importJaCoCoXml('<report/>', { maxBytes: 4 })).toThrow(/size limit/);
  });

  it('rejects missing counter attributes, duplicate counters and unsafe totals', () => {
    expect(() => importJaCoCoXml('<report><counter type="LINE" covered="1"/></report>')).toThrow(/missing required.*missed/i);
    expect(() => importJaCoCoXml('<report><counter type="LINE" missed="0" covered="1"/><counter type="LINE" missed="1" covered="0"/></report>')).toThrow(/Duplicate JaCoCo LINE counter/);
    expect(() => importJaCoCoXml('<report><counter type="LINE" missed="9007199254740991" covered="1"/></report>')).toThrow(/safe integer range/);
  });

  it('rejects duplicate attributes, unknown entities and additional document roots', () => {
    expect(() => importJaCoCoXml('<report name="a" name="b"/>')).toThrow(/Duplicate XML attribute/);
    expect(() => importJaCoCoXml('<report name="&custom;"/>')).toThrow(/entity reference/);
    expect(() => importJaCoCoXml('<report/><other/>')).toThrow(/document root/);
  });

  it('bounds XML nesting and ignores nested counters when reading report aggregates', () => {
    const nested = '<report>' + '<x>'.repeat(130) + '</x>'.repeat(130) + '</report>';
    expect(() => importJaCoCoXml(nested)).toThrow(/nesting depth/);

    const result = importJaCoCoXml('<report><package><sourcefile><counter type="LINE" missed="9" covered="1"/></sourcefile><counter type="LINE" missed="9" covered="1"/></package><counter type="LINE" missed="1" covered="3"/></report>');
    expect(result.totals.lines).toMatchObject({ missed: 1, covered: 3, total: 4, percentage: 75 });
  });

  it('accepts reports without source debug metadata and empty packages', () => {
    const noSourceMetadata = importJaCoCoXml(
      '<report><package name="generated"><class name="generated/Proxy"><counter type="INSTRUCTION" missed="0" covered="4"/></class><counter type="INSTRUCTION" missed="0" covered="4"/></package><counter type="INSTRUCTION" missed="0" covered="4"/></report>',
    );
    expect(noSourceMetadata.packages[0]?.classes[0]?.sourceFile).toBeNull();
    expect(noSourceMetadata.packages[0]?.sourceFiles).toEqual([]);
    expect(noSourceMetadata.totals.instructions?.covered).toBe(4);
    expect(noSourceMetadata.totals.lines).toBeNull();

    const empty = importJaCoCoXml('<report name="empty"><package name="empty"/></report>');
    expect(empty.packages).toHaveLength(1);
    expect(empty.packages[0]?.classes).toEqual([]);
    expect(empty.packages[0]?.sourceFiles).toEqual([]);
    expect(empty.counters).toEqual([]);
    expect(empty.totals.instructions).toBeNull();
  });

  it('accepts source files without line entries when JaCoCo has no line metadata', () => {
    const result = importJaCoCoXml(
      '<report><package><class sourcefilename="Generated.java"><counter type="INSTRUCTION" missed="0" covered="1"/></class><sourcefile name="Generated.java"><counter type="INSTRUCTION" missed="0" covered="1"/></sourcefile><counter type="INSTRUCTION" missed="0" covered="1"/></package><counter type="INSTRUCTION" missed="0" covered="1"/></report>',
    );
    expect(result.packages[0]?.sourceFiles[0]?.lines).toEqual([]);
    expect(result.totals.lines).toBeNull();
  });

  it('rejects report and package counters that disagree with direct child aggregates', () => {
    expect(() => importJaCoCoXml(
      '<report><package><class><counter type="INSTRUCTION" missed="0" covered="2"/></class><counter type="INSTRUCTION" missed="0" covered="1"/></package><counter type="INSTRUCTION" missed="0" covered="1"/></report>',
    )).toThrow(/package INSTRUCTION counter does not match/);

    expect(() => importJaCoCoXml(
      '<report><package><class><counter type="INSTRUCTION" missed="0" covered="2"/></class><counter type="INSTRUCTION" missed="0" covered="2"/></package><counter type="INSTRUCTION" missed="0" covered="1"/></report>',
    )).toThrow(/report INSTRUCTION counter does not match/);
  });

  it('validates nested JaCoCo group aggregates and imports their packages', () => {
    const valid = importJaCoCoXml(
      '<report><group name="root"><group name="module"><package name="sample"><class><counter type="INSTRUCTION" missed="1" covered="2"/></class><counter type="INSTRUCTION" missed="1" covered="2"/></package><counter type="INSTRUCTION" missed="1" covered="2"/></group><counter type="INSTRUCTION" missed="1" covered="2"/></group><counter type="INSTRUCTION" missed="1" covered="2"/></report>',
    );
    expect(valid.packages).toHaveLength(1);
    expect(valid.packages[0]?.name).toBe('sample');
    expect(valid.totals.instructions?.covered).toBe(2);

    expect(() => importJaCoCoXml(
      '<report><group name="root"><package name="sample"><class><counter type="INSTRUCTION" missed="1" covered="2"/></class><counter type="INSTRUCTION" missed="1" covered="1"/></package><counter type="INSTRUCTION" missed="1" covered="1"/></group><counter type="INSTRUCTION" missed="1" covered="1"/></report>',
    )).toThrow(/package INSTRUCTION counter does not match/);
  });

  it('does not compare package LINE totals with summed class LINE totals', () => {
    const result = importJaCoCoXml(
      '<report><package><class><counter type="LINE" missed="0" covered="2"/></class><class><counter type="LINE" missed="0" covered="2"/></class><sourcefile><counter type="LINE" missed="0" covered="3"/></sourcefile><counter type="LINE" missed="0" covered="3"/></package><counter type="LINE" missed="0" covered="3"/></report>',
    );
    expect(result.totals.lines?.covered).toBe(3);
  });

  it('preserves greater-than characters inside quoted XML attributes', () => {
    const result = importJaCoCoXml('<report name="A>B"><counter type="LINE" missed="0" covered="1"/></report>');
    expect(result.reportName).toBe('A>B');
  });

  it('decodes the five predefined XML entities without accepting custom entities', () => {
    const result = importJaCoCoXml('<report name="R&amp;D"><counter type="LINE" missed="0" covered="1"/></report>');
    expect(result.reportName).toBe('R&D');
  });

  it('treats predefined XML entity names as case-sensitive', () => {
    expect(() => importJaCoCoXml('<report name="R&AMP;D"/>')).toThrow(/entity reference/);
    expect(() => importJaCoCoXml('<report name="R&amP;D"/>')).toThrow(/entity reference/);
  });

  it('accepts lowercase hexadecimal character references and rejects uppercase x', () => {
    expect(importJaCoCoXml('<report name="&#x41;"/>').reportName).toBe('A');
    expect(() => importJaCoCoXml('<report name="&#X41;"/>')).toThrow(/entity reference/);
  });

  it('rejects raw less-than signs and forbidden XML control characters in attributes', () => {
    expect(() => importJaCoCoXml('<report name="a<b"/>')).toThrow(/Invalid character/);
    expect(() => importJaCoCoXml('<report name="bad\u0001value"/>')).toThrow(/Invalid character/);
  });

  it('rejects malformed comments and processing instructions outside the XML declaration', () => {
    expect(() => importJaCoCoXml('<report/><!-- invalid -- comment -->')).toThrow(/Malformed XML comment/);
    expect(() => importJaCoCoXml('<?target data?><report/>')).toThrow(/processing instruction/);
    expect(() => importJaCoCoXml('<report/><?target data?>')).toThrow(/processing instruction/);
    expect(() => importJaCoCoXml(' <?xml version="1.0"?><report/>')).toThrow(/processing instruction/);
  });

  it('rejects malformed closing-tag syntax and CDATA outside the report root', () => {
    expect(() => importJaCoCoXml('<report></ report>')).toThrow(/Malformed XML closing tag/);
    expect(() => importJaCoCoXml('<![CDATA[]]><report/>')).toThrow(/outside the JaCoCo report root/);
  });

});
