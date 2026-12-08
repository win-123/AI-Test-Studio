import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Language, Parser } from "web-tree-sitter";
import { wasmURL } from "@2h2d/tree-sitter-wasms";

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
const language = await Language.load(fileURLToPath(wasmURL("java")));
const parser = new Parser();

try {
  parser.setLanguage(language);
  const tree = parser.parse(source);
  try {
    assert.equal(tree.rootNode.type, "program", "Java grammar should produce a program root");
    assert.equal(tree.rootNode.hasError(), false, "valid Java fixture should parse without errors");

    const methods = [];
    const invocations = [];
    const visit = (node) => {
      if (node.type === "method_declaration") {
        methods.push(node.childForFieldName("name")?.text);
      }
      if (node.type === "method_invocation") {
        invocations.push(node.childForFieldName("name")?.text);
      }
      for (const child of node.children) visit(child);
    };
    visit(tree.rootNode);

    assert.deepEqual(methods.sort(), ["greet", "helper"]);
    assert.ok(invocations.includes("helper"), "method invocation should be present in the CST");
    process.stdout.write(
      `Java Tree-sitter WASM smoke passed: root=${tree.rootNode.type}, methods=${methods.join(",")}, invocations=${invocations.join(",")}\\n`,
    );
  } finally {
    tree.delete();
  }
} finally {
  parser.delete();
}
