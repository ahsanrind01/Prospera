import { ConversationState } from '../../../src/types';

export class InvalidConversationTransitionError extends Error {
  constructor(public fromState: ConversationState, public toState: ConversationState, reason?: string) {
    super(`Invalid conversation state transition from "${fromState}" to "${toState}"${reason ? `: ${reason}` : ''}`);
    this.name = 'InvalidConversationTransitionError';
  }
}

/**
 * Valid state transition matrix for the conversational AI concierge.
 */
const VALID_CONVERSATION_TRANSITIONS: Record<ConversationState, ConversationState[]> = {
  new: ['qualifying', 'booking', 'lead_captured', 'awaiting_human', 'closed', 'spam'],
  qualifying: ['qualifying', 'booking', 'lead_captured', 'awaiting_human', 'closed', 'spam'],
  booking: ['booking', 'booked', 'qualifying', 'awaiting_human', 'closed', 'spam'],
  booked: ['qualifying', 'booking', 'awaiting_human', 'closed'],
  lead_captured: ['qualifying', 'booking', 'awaiting_human', 'closed'],
  awaiting_human: ['qualifying', 'booking', 'booked', 'lead_captured', 'closed', 'spam'],
  closed: ['new', 'qualifying', 'booking', 'awaiting_human'], // Customer re-engaging re-opens conversation
  spam: ['closed', 'qualifying'],
};

/**
 * Checks if a transition between two conversation states is legally allowed.
 */
export function canTransitionConversation(from: ConversationState, to: ConversationState): boolean {
  if (from === to) return true;
  const allowed = VALID_CONVERSATION_TRANSITIONS[from];
  return Boolean(allowed && allowed.includes(to));
}

/**
 * Asserts that a transition between two conversation states is valid, throwing if illegal.
 */
export function assertConversationTransition(from: ConversationState, to: ConversationState): void {
  if (!canTransitionConversation(from, to)) {
    throw new InvalidConversationTransitionError(from, to);
  }
}
