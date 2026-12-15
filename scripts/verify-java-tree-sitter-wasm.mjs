import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Language, Parser } from "web-tree-sitter";

const source = `package smoke;

public class ParserSmoke {
  private final String name = "AI Test Studio";

  public String greet(String target) {
    return helper(target);
  }

  private String helper(String target) {
    return "hello " + target;
  }
}
`;

await Parser.init();
const language = await Language.load(fileURLToPath(
  (await import("@2h2d/tree-sitter-wasms")).wasmURL("java"),
));
const parser = new Parser();

try {
  parser.setLanguage(language);

  const rawTree = parser.parse(source);
  try {
    assert.equal(rawTree.rootNode.type, "program", "Java grammar should produce a program root");
    assert.equal(rawTree.rootNode.hasError, false, "valid Java fixture should parse without errors");

    const methods = [];
    const invocations = [];
    const visit = (node) => {
      if (node.type === "method_declaration") methods.push(node.childForFieldName("name")?.text);
      if (node.type === "method_invocation") invocations.push(node.childForFieldName("name")?.text);
      for (const child of node.children) visit(child);
    };
    visit(rawTree.rootNode);

    assert.deepEqual(methods.sort(), ["greet", "helper"]);
    assert.ok(invocations.includes("helper"), "method invocation should be present in the CST");
  } finally {
    rawTree.delete();
  }

  const backendUrl = pathToFileURL(process.env.JAVA_BACKEND_PATH);
  const { createTreeSitterJavaBackend } = await import(backendUrl.href);
  const result = createTreeSitterJavaBackend(parser).parse(source, "ParserSmoke.java");
  assert.equal(result.kind, "compilationUnit");

  const declarations = [];
  const visitSyntax = (node) => {
    declarations.push(node);
    for (const child of node.children ?? []) visitSyntax(child);
  };
  visitSyntax(result);

  assert.ok(declarations.some(node => node.kind === "classDeclaration" && node.name === "ParserSmoke"));
  assert.deepEqual(
    declarations.filter(node => node.kind === "methodDeclaration").map(node => node.name).sort(),
    ["greet", "helper"],
  );
  assert.ok(declarations.some(node => node.kind === "methodInvocation" && node.name === "helper"));

  const constructorSource = `
class Base { Base(Object value) {} }
class Outer {
  class Inner extends Base {
    Inner(Object value) { /* leading comment */ super(value); }
    Inner() { this(factory()); }
    Inner(String value) { outer.super(value); }
    Object factory() { return null; }
  }
}
record Compact(int value) {
  Compact { consume(value); }
  void consume(int value) {}
}
`;

  const constructorTree = parser.parse(constructorSource);
  try {
    assert.equal(constructorTree.rootNode.hasError, false,
      "constructor delegation and compact-record fixture should parse without syntax errors");

    const explicitNodes = [];
    const constructorBodies = [];
    const compactConstructors = [];
    const visitConcrete = (node) => {
      if (node.type === "explicit_constructor_invocation") explicitNodes.push(node);
      if (node.type === "constructor_body") constructorBodies.push(node);
      if (node.type === "compact_constructor_declaration") compactConstructors.push(node);
      for (const child of node.children) visitConcrete(child);
    };
    visitConcrete(constructorTree.rootNode);

    assert.equal(explicitNodes.length, 3,
      "super(...), this(...), and qualified outer.super(...) should be distinct CST nodes");
    assert.deepEqual(explicitNodes.map(node => node.childForFieldName("constructor")?.text),
      ["super", "this", "super"]);
    assert.equal(explicitNodes[2].childForFieldName("object")?.text, "outer",
      "qualified super invocation should preserve its receiver field");
    assert.equal(constructorBodies.length, 4,
      "the fixture includes the base constructor plus three inner-class constructors");
    const leadingDelegationBodies = constructorBodies.filter(body =>
      body.namedChildren.filter(child => child.type !== "line_comment" && child.type !== "block_comment")[0]?.type === "explicit_constructor_invocation");
    assert.equal(leadingDelegationBodies.length, 3,
      "the Java grammar places each explicit constructor invocation before ordinary constructor statements");

    assert.equal(compactConstructors.length, 1);
    assert.equal(compactConstructors[0].childForFieldName("body")?.type, "block",
      "a record compact constructor uses a block, not constructor_body");
    assert.ok(!compactConstructors[0].childForFieldName("body")?.namedChildren
      .some(child => child.type === "explicit_constructor_invocation"),
    "valid compact record constructor body should not be classified as explicit delegation");
  } finally {
    constructorTree.delete();
  }

  const mappedConstructorTree = createTreeSitterJavaBackend(parser).parse(
    constructorSource, "ConstructorSmoke.java",
  );
  const mappedNodes = [];
  const visitMapped = (node) => {
    mappedNodes.push(node);
    for (const child of node.children ?? []) visitMapped(child);
  };
  visitMapped(mappedConstructorTree);

  const mappedInvocations = mappedNodes.filter(node => node.kind === "explicitConstructorInvocation");
  assert.equal(mappedInvocations.length, 3);
  assert.deepEqual(mappedInvocations.map(node => node.name), ["super", "this", "super"]);
  assert.deepEqual(mappedInvocations.map(node => node.constructorInvocationKind), [
    "super-initialization", "this-delegation", "qualified-super-initialization",
  ], "constructor delegation and superclass initialization must retain distinct graph semantics");
  assert.ok(mappedInvocations.every(node => node.constructorInvocationPosition === "first"),
    "all grammar-labelled delegations should retain first-statement placement");
  assert.equal(mappedInvocations[2].receiver, "outer",
    "qualified super receiver should survive concrete-syntax mapping");
  assert.ok(mappedNodes.some(node => node.kind === "methodInvocation" && node.name === "factory"),
    "nested factory() call inside this(factory()) should remain visible to static analysis");
  assert.ok(mappedNodes.some(node => node.kind === "methodInvocation" && node.name === "consume"),
    "ordinary method calls inside a compact record constructor should remain visible");
  process.stdout.write("Java Tree-sitter WASM + java-analysis adapter smoke passed\\n");
} finally {
  parser.delete();
}
