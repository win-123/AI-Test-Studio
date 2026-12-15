export type JaCoCoCounterType =
  | 'INSTRUCTION'
  | 'BRANCH'
  | 'LINE'
  | 'COMPLEXITY'
  | 'METHOD'
  | 'CLASS';

export interface CoverageCounter {
  type: JaCoCoCounterType;
  missed: number;
  covered: number;
  total: number;
  percentage: number | null;
}

export interface JavaCoverageLine {
  line: number;
  missedInstructions: number;
  coveredInstructions: number;
  missedBranches: number;
  coveredBranches: number;
  instructionCovered: boolean;
  branchCovered: boolean | null;
}

export interface JavaCoverageMethod {
  name: string;
  descriptor: string;
  firstLine: number | null;
  counters: CoverageCounter[];
}

export interface JavaCoverageClass {
  /** JaCoCo CRC64 identity of the instrumented class; not a source-file hash. */
  classId?: string | null;
  name: string;
  sourceFile: string | null;
  methods: JavaCoverageMethod[];
  lines: JavaCoverageLine[];
  counters: CoverageCounter[];
}

export interface JavaCoverageSourceFile {
  name: string;
  lines: JavaCoverageLine[];
  counters: CoverageCounter[];
}

export interface JavaCoveragePackage {
  name: string;
  classes: JavaCoverageClass[];
  sourceFiles: JavaCoverageSourceFile[];
  counters: CoverageCounter[];
}

export interface JavaCoverageReport {
  reportName: string;
  packages: JavaCoveragePackage[];
  counters: CoverageCounter[];
  totals: {
    classes: CoverageCounter | null;
    methods: CoverageCounter | null;
    lines: CoverageCounter | null;
    branches: CoverageCounter | null;
    instructions: CoverageCounter | null;
    complexity: CoverageCounter | null;
  };
  uncovered: {
    classes: string[];
    methods: Array<{ className: string; methodName: string; descriptor: string }>;
    lines: Array<{ className: string | null; sourceFile: string; line: number }>;
    branches: Array<{ className: string | null; sourceFile: string; line: number; missed: number }>;
  };
}

export interface JaCoCoImportOptions {
  /** Reject reports larger than this many UTF-8 bytes. Defaults to 20 MiB. */
  maxBytes?: number;
}
