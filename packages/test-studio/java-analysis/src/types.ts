export interface JavaSourceFile {
  /** Workspace-relative, slash-separated source path. */
  path: string;
  content: string;
  byteLength: number;
}

export type JavaSourceDiagnosticCode =
  | 'FILE_COUNT_LIMIT'
  | 'INVALID_RELATIVE_PATH'
  | 'DUPLICATE_PATH'
  | 'PATH_OUTSIDE_WORKSPACE'
  | 'NOT_A_FILE'
  | 'FILE_SIZE_LIMIT'
  | 'TOTAL_SIZE_LIMIT'
  | 'INVALID_UTF8'
  | 'READ_FAILED';

export interface JavaSourceDiagnostic {
  code: JavaSourceDiagnosticCode;
  path: string | null;
  message: string;
}

export interface JavaSourceWorkspaceOptions {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface JavaSourceWorkspaceResult {
  workspaceRoot: string;
  sources: JavaSourceFile[];
  diagnostics: JavaSourceDiagnostic[];
  totalBytes: number;
}
