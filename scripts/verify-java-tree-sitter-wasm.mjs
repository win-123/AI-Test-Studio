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
  process.stdout.write("Java Tree-sitter WASM + java-analysis adapter smoke passed\\n");
} finally {
  parser.delete();
}
