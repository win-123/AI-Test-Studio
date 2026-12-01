import type { Requirement, TestExecution, TestScenario } from './model.js';
import type { ValidationIssue, ValidationResult } from './executor.js';

const isNonEmpty = (value: string): boolean => value.trim().length > 0;
const validDate = (value: string): boolean => Number.isFinite(Date.parse(value));

export function validateRequirement(value: Requirement): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isNonEmpty(value.id)) issues.push({ code: 'requirement.id.empty', message: 'Requirement id is required', path: 'id', severity: 'error' });
  if (!isNonEmpty(value.projectId)) issues.push({ code: 'requirement.project.empty', message: 'Project id is required', path: 'projectId', severity: 'error' });
  if (!isNonEmpty(value.key)) issues.push({ code: 'requirement.key.empty', message: 'Requirement key is required', path: 'key', severity: 'error' });
  if (!isNonEmpty(value.title)) issues.push({ code: 'requirement.title.empty', message: 'Requirement title is required', path: 'title', severity: 'error' });
  if (!validDate(value.createdAt) || !validDate(value.updatedAt)) issues.push({ code: 'requirement.date.invalid', message: 'createdAt and updatedAt must be valid ISO-compatible dates', path: 'createdAt', severity: 'error' });
  return { valid: issues.every((issue) => issue.severity !== 'error'), issues };
}

export function validateScenario(value: TestScenario): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isNonEmpty(value.id)) issues.push({ code: 'scenario.id.empty', message: 'Scenario id is required', path: 'id', severity: 'error' });
  if (!isNonEmpty(value.projectId)) issues.push({ code: 'scenario.project.empty', message: 'Project id is required', path: 'projectId', severity: 'error' });
  if (!isNonEmpty(value.title)) issues.push({ code: 'scenario.title.empty', message: 'Scenario title is required', path: 'title', severity: 'error' });
  if (!Number.isInteger(value.version) || value.version < 1) issues.push({ code: 'scenario.version.invalid', message: 'Scenario version must be a positive integer', path: 'version', severity: 'error' });
  if (!validDate(value.createdAt) || !validDate(value.updatedAt)) issues.push({ code: 'scenario.date.invalid', message: 'createdAt and updatedAt must be valid ISO-compatible dates', path: 'createdAt', severity: 'error' });
  if (value.steps.length === 0) issues.push({ code: 'scenario.steps.empty', message: 'Scenario should contain at least one step', path: 'steps', severity: 'warning' });
  const stepIds = new Set<string>();
  value.steps.forEach((step, index) => {
    if (!isNonEmpty(step.id)) issues.push({ code: 'scenario.step.id.empty', message: 'Step id is required', path: `steps.${index}.id`, severity: 'error' });
    if (stepIds.has(step.id)) issues.push({ code: 'scenario.step.id.duplicate', message: `Duplicate step id: ${step.id}`, path: `steps.${index}.id`, severity: 'error' });
    stepIds.add(step.id);
    if (!isNonEmpty(step.title)) issues.push({ code: 'scenario.step.title.empty', message: 'Step title is required', path: `steps.${index}.title`, severity: 'error' });
  });
  return { valid: issues.every((issue) => issue.severity !== 'error'), issues };
}

export function validateExecutionTransition(from: TestExecution['status'], to: TestExecution['status']): ValidationResult {
  const allowed: Record<TestExecution['status'], TestExecution['status'][]> = {
    queued: ['preparing', 'cancelled', 'error'],
    preparing: ['running', 'cancelled', 'error', 'timed_out'],
    running: ['passed', 'failed', 'cancelled', 'error', 'timed_out'],
    passed: [], failed: [], cancelled: [], error: [], timed_out: [],
  };
  const issues: ValidationIssue[] = allowed[from].includes(to)
    ? []
    : [{ code: 'execution.transition.invalid', message: `Execution cannot transition from ${from} to ${to}`, path: 'status', severity: 'error' }];
  return { valid: issues.length === 0, issues };
}
