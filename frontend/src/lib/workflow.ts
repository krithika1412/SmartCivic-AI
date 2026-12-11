import type { ComplaintStatus } from '@/types';

export const WORKFLOW_TRANSITIONS: Record<ComplaintStatus, ComplaintStatus[]> = {
  submitted: ['triaged', 'assigned', 'accepted', 'escalated', 'rejected'],
  triaged: ['assigned', 'accepted', 'escalated', 'rejected'],
  assigned: ['accepted', 'in_progress', 'on_hold', 'escalated', 'rejected'],
  accepted: ['in_progress', 'on_hold', 'escalated', 'rejected'],
  in_progress: ['awaiting_verification', 'resolved', 'on_hold', 'escalated', 'rejected'],
  on_hold: ['in_progress', 'accepted', 'escalated', 'rejected'],
  awaiting_verification: ['resolved', 'closed', 'reopened', 'in_progress', 'escalated', 'rejected'],
  escalated: ['accepted', 'in_progress', 'awaiting_verification', 'resolved', 'closed', 'rejected'],
  resolved: ['closed', 'reopened'],
  closed: ['reopened'],
  rejected: ['reopened'],
  reopened: ['accepted', 'in_progress', 'awaiting_verification', 'escalated', 'rejected'],
};

export function getAllowedNextStatuses(currentStatus: ComplaintStatus): ComplaintStatus[] {
  return WORKFLOW_TRANSITIONS[currentStatus] ?? [];
}

export interface TransitionValidationInput {
  currentStatus: ComplaintStatus;
  nextStatus: ComplaintStatus;
  remarks?: string;
  completionSummary?: string;
  requireResolutionProof?: boolean;
  resolutionPhotoCount?: number;
}

export interface TransitionValidationResult {
  valid: boolean;
  error: string | null;
}

export function validateStatusTransition(
  input: TransitionValidationInput,
): TransitionValidationResult {
  const allowed = getAllowedNextStatuses(input.currentStatus);
  if (!allowed.includes(input.nextStatus)) {
    return {
      valid: false,
      error: `Invalid transition from "${input.currentStatus.replace('_', ' ')}" to "${input.nextStatus.replace('_', ' ')}".`,
    };
  }

  if (input.nextStatus === 'rejected') {
    if (!input.remarks || input.remarks.trim().length < 5) {
      return {
        valid: false,
        error: 'A mandatory rejection reason (minimum 5 characters) is required.',
      };
    }
  }

  if (input.nextStatus === 'on_hold') {
    if (!input.remarks || input.remarks.trim().length < 5) {
      return {
        valid: false,
        error: 'A mandatory hold reason (minimum 5 characters) is required before putting a complaint on hold.',
      };
    }
  }

  if (input.nextStatus === 'reopened') {
    if (!input.remarks || input.remarks.trim().length < 5) {
      return {
        valid: false,
        error: 'Enter why this resolution is inadequate before reopening (minimum 5 characters).',
      };
    }
  }

  if (input.nextStatus === 'resolved') {
    const summaryText = (input.completionSummary ?? input.remarks ?? '').trim();
    if (summaryText.length < 5) {
      return {
        valid: false,
        error: 'Work completion description / remarks are required before marking resolved.',
      };
    }
    if (input.requireResolutionProof !== false && (input.resolutionPhotoCount ?? 0) < 1) {
      return {
        valid: false,
        error:
          'This department requires at least one uploaded resolution proof photo before marking resolved.',
      };
    }
  }

  return { valid: true, error: null };
}
