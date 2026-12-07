import type { ArtifactRef, EntityId } from '@ai-test-studio/domain';

/** Minimal structural surface implemented by a Host-owned Playwright adapter. */
export interface PlaywrightLocator {
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  selectOption(value: string, options?: { timeout?: number }): Promise<void>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
  isVisible(options?: { timeout?: number }): Promise<boolean>;
  count(): Promise<number>;
}

export interface PlaywrightPage {
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<unknown>;
  locator(selector: string): PlaywrightLocator;
  waitForTimeout(timeout: number): Promise<void>;
  screenshot(options?: { fullPage?: boolean; type?: 'png' | 'jpeg' }): Promise<Uint8Array>;
  url(): string;
}

export interface PlaywrightSession {
  page: PlaywrightPage;
  close(): Promise<void>;
  startTrace?(): Promise<void>;
  stopTrace?(): Promise<Uint8Array | undefined>;
}

export interface PlaywrightExecutorOptions {
  /** Host-owned browser launch. Do not accept executable paths or launch args from Renderer. */
  launch(input: { executionId: EntityId; workspaceRoot: string; signal: AbortSignal }): Promise<PlaywrightSession>;
  /** Preflight the top-level navigation. The adapter must also enforce egress policy for every browser request, redirect, frame and popup. */
  assertNavigationAllowed(url: string, input: { executionId: EntityId; projectId: EntityId }): Promise<void>;
  /** Default-deny screenshot capture unless the Host confirms the artifact is safe for this step. */
  shouldCaptureScreenshot(step: UiStep, input: { executionId: EntityId; projectId: EntityId }): Promise<boolean>;
  /** Host validates and persists bytes inside the authorized execution artifact directory. */
  saveArtifact(input: {
    executionId: EntityId;
    kind: 'screenshot' | 'trace';
    fileName: string;
    mediaType: string;
    bytes: Uint8Array;
  }): Promise<ArtifactRef>;
  defaultTimeoutMs?: number;
  maxSteps?: number;
  maxWaitMs?: number;
}

export interface UiStep {
  id: string;
  kind: 'navigate' | 'click' | 'fill' | 'select' | 'wait' | 'assert';
  title?: string;
  target?: string;
  input?: unknown;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
}

export interface UiAssertionResult {
  stepId: string;
  passed: boolean;
  actual?: unknown;
  expected?: unknown;
  message: string;
}
