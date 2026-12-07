# @ai-test-studio/java-coverage

JaCoCo XML import and Java runtime-coverage analysis primitives.

## Usage

```ts
import { importJaCoCoXml } from '@ai-test-studio/java-coverage';

const report = importJaCoCoXml(jacocoXml, {
  maxBytes: 20 * 1024 * 1024,
});

console.log(report.totals.lines?.percentage);
console.log(report.uncovered.methods);
console.log(report.uncovered.lines);
console.log(report.uncovered.branches);
```

The importer accepts JaCoCo XML text and does not read files, execute Java, extract WAR archives, or access the network. The caller owns file selection and workspace authorization.

## Data semantics

- Coverage percentages are based on JaCoCo's missed/covered counters.
- A counter with no executable elements has `percentage: null`; it is not treated as 0% or 100%.
- Line and branch locations are read from JaCoCo `sourcefile` nodes.
- When multiple classes share one source file, line locations are not arbitrarily assigned to one class.
- Branch locations report missed branch counts at a source line; they do not imply that a particular test caused the miss.

## Input safety

- DTD and custom entity declarations are rejected.
- Malformed XML, invalid counters, and oversized reports are rejected.
- The default UTF-8 input limit is 20 MiB and can be changed through `maxBytes`.

## Commands

- `pnpm --filter @ai-test-studio/java-coverage typecheck`
- `pnpm --filter @ai-test-studio/java-coverage test`

This package reports runtime coverage only from imported JaCoCo instrumentation output. Static Java/WAR inspection must remain a separate analysis capability and must not be presented as execution coverage.

## Java source indexing (static analysis)

`analyzeJavaSource(source, sourceFile?)` provides a dependency-free, best-effort source index:

- package and top-level class/interface/enum/record declarations;
- method names, source line numbers and parameter counts;
- method call sites with receiver and argument count;
- conservative same-class call resolution when exactly one method matches by name and arity.

Example:

```ts
import { analyzeJavaSource } from '@ai-test-studio/java-coverage';

const index = analyzeJavaSource(javaSource, 'PaymentService.java');
console.log(index.methods);
console.log(index.calls);
console.log(index.diagnostics);
```

This is a lightweight lexical index, not a full Java compiler AST. It does not resolve overloads by Java type system, inherited methods, reflection, dynamic dispatch, lambdas, generated code or cross-module symbols. Unresolved targets remain `null`; consumers must not infer a confirmed call edge from a name-only match. Use compiler-backed analysis for refactoring-grade semantics.

Static source indexing is separate from JaCoCo runtime coverage. It does not claim that any method or branch executed.

### Correlate uncovered methods with source

`linkUncoveredJaCoCoMethods(report, analyses)` matches uncovered JaCoCo methods to indexed Java methods using the JVM method descriptor's parameter arity. It only returns a source method ID when exactly one candidate exists. Same-name, same-arity overloads remain `ambiguous`; synthetic methods, inherited methods and unavailable sources remain `not_found`.

This conservative link is useful for navigation and gap triage, but it is not test-to-method attribution and does not identify which test should cover a method.

## Java class-file analysis

`analyzeJavaClassFile(bytes, options?)` parses a bounded Java `.class` byte array without loading or executing the class. It reports class/superclass/interface metadata, method descriptors and access flags, bytecode invocation instructions, bytecode offsets, and source lines when a `LineNumberTable` is present. The default class-file size limit is 64 MiB and can be lowered or raised explicitly.

`buildJavaBytecodeCallGraph(analyses)` links symbolic method references across the supplied class files by exact JVM owner, name and descriptor. Calls to classes not included in the input remain external; `invokedynamic` sites remain dynamic and unresolved.

`linkJavaBytecodeMethodsToSource(bytecode, sources)` correlates methods with the source index using class name, method name and descriptor parameter arity. Ambiguous overloads remain ambiguous because the lightweight source index does not perform Java type resolution.

This parser is a static bytecode index, not a JVM verifier or execution engine. It does not evaluate control flow, resolve reflection, infer runtime dispatch targets, unpack JAR/WAR files, or provide runtime coverage. JaCoCo instrumentation data remains the source of runtime coverage.

## WAR/JAR archive inventory

`inspectJavaArchive(bytes, options?)` reads ZIP end records, the central directory, and each local file header to produce a metadata-only inventory for JAR and WAR archives. Pass the original filename through `fileName` to label the archive as `jar`, `war`, or generic `zip`.

The inventory classifies `WEB-INF/classes` application classes, `WEB-INF/lib` dependency JARs, `WEB-INF/web.xml`, `META-INF/MANIFEST.MF`, class files, and nested JARs. It does not extract or inflate entries, create files, load Java classes, execute bytecode, or invoke shell utilities.

Security boundaries:

- Archive bytes default to a 128 MiB maximum; entry count defaults to 20,000.
- A single declared uncompressed entry defaults to at most 64 MiB; aggregate declared uncompressed size defaults to 512 MiB.
- Declared compression ratio defaults to at most 200:1.
- ZIP64 and multi-disk archives are rejected rather than partially interpreted.
- Central-directory and local-header metadata, offsets, names, sizes and CRC declarations are checked for consistency.
- Absolute paths, drive-prefixed paths, NULs, dot segments and parent traversal are marked unsafe. Duplicate names, encrypted entries and Unix symbolic links are reported in diagnostics and are never followed.
- Only ASCII or UTF-8 entry names are accepted. Unsupported compression methods are inventoried but never decompressed.

The inventory is a structural index, not proof that archive contents are valid Java classes or safe to execute. A later extraction phase, if introduced, must independently enforce streaming decompression limits, CRC verification, path containment and workspace authorization. Static archive inventory must not be represented as JaCoCo runtime coverage.

## Spring MVC and service entry analysis

The class-file parser exposes direct runtime-visible and runtime-invisible annotations on classes and methods as structured metadata. Annotation values preserve strings, enum constants, class descriptors, nested annotations, arrays, and constant-pool references without loading the annotated class.

`analyzeSpringJavaBytecode(analyses, callGraph)` uses that metadata to identify direct Spring `@RestController` / `@Controller`, `@Service`, `@Repository`, and `@Component` stereotypes. It recognizes method-level `@GetMapping`, `@PostMapping`, `@PutMapping`, `@PatchMapping`, `@DeleteMapping`, and `@RequestMapping`, plus direct class-level `@RequestMapping` paths. It returns endpoint method IDs, HTTP methods when explicitly declared, combined paths, reachable method IDs from exact resolved bytecode call-graph edges, downstream service/repository classes, and unresolved calls.

Example:

```ts
import {
  analyzeSpringJavaBytecode,
  analyzeJavaClassFile,
  buildJavaBytecodeCallGraph,
} from '@ai-test-studio/java-coverage';

const bytecode = classFiles.map(bytes => analyzeJavaClassFile(bytes));
const graph = buildJavaBytecodeCallGraph(bytecode);
const framework = analyzeSpringJavaBytecode(bytecode, graph);
console.log(framework.endpoints);
console.log(framework.components);
```

This is static annotation and symbolic-call analysis only. It does not start Spring, evaluate component scanning, inspect meta-annotations, resolve inherited or composed mappings, account for proxies/AOP, infer runtime dispatch, or prove that an endpoint is registered or reachable at runtime. A route annotation without an explicit HTTP method is returned with an empty `httpMethods` array rather than guessing. A reachable service/repository is reported only when an exact resolved call-graph edge exists between supplied class files. Unresolved and dynamic calls remain unresolved.
For API test planning, endpoint-to-service links are navigation hints: verify the actual runtime route, authorization filters, transaction boundaries, and executed code with integration tests and JaCoCo data before treating them as verified behavior.

## Link API test cases to Spring code and JaCoCo gaps

`linkApiCasesToSpringJavaCoverage(testCases, framework, coverageReport?)` accepts API cases with the same structural fields as the API importer's `ApiRequestCase` (`id`, optional `name`, `method`, and `url`). It matches request paths against statically discovered Spring endpoint paths, including common `{variable}`, `*`, and `**` path segments, and requires the HTTP method to match when the endpoint declares one.

Example:

```ts
import { linkApiCasesToSpringJavaCoverage } from '@ai-test-studio/java-coverage';
import { importHar } from '@ai-test-studio/api-import';

const imported = importHar(harText);
const links = linkApiCasesToSpringJavaCoverage(
  imported.requests,
  frameworkAnalysis,
  jacocoReport,
);
console.log(links);
```

A case is linked only when exactly one endpoint matches both path and declared HTTP method. Overlapping routes are `ambiguous`; a Spring mapping without an explicit HTTP method is `method_unknown`; mismatched or invalid requests remain `unmatched`. Query strings are not used for route matching and credentials in URLs are rejected. The result contains endpoint IDs, reachable method IDs, downstream component names, unresolved-call counts, and any exact JaCoCo uncovered methods found in the supplied report.

Coverage status is deliberately conservative: `has_uncovered` means at least one reachable method appears in JaCoCo's uncovered-method list; `covered_in_report` means every reachable method was present in the report and none were listed as uncovered; `partially_reported` means some, but not all, reachable methods were found in the report; `not_reported` means no reachable method could be found in the supplied report; `not_linked` means no definitive endpoint link was established. This is endpoint-to-code navigation and coverage-gap triage, not proof that a specific API test executed or caused a method to be covered. Runtime test-to-method attribution requires execution-level tracing or other verified instrumentation.
