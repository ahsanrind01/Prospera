import assert from 'node:assert/strict';
import { allowedLeadTransitions, canTransitionLead, isTerminalLeadStatus } from '../lib/leadEngine/leadStateMachine';

assert.equal(canTransitionLead('found', 'won'), false);
assert.equal(canTransitionLead('found', 'proposal_sent'), false);
assert.equal(canTransitionLead('sent', 'contacted'), true);
assert.equal(canTransitionLead('contacted', 'replied'), true);
assert.equal(canTransitionLead('proposal_sent', 'won'), true);
assert.equal(canTransitionLead('won', 'contacted'), false);
assert.equal(isTerminalLeadStatus('won'), true);
assert.equal(isTerminalLeadStatus('awaiting_approval'), false);
assert.ok(!allowedLeadTransitions('found').includes('won'));

console.log('Lead state-machine checks passed');
