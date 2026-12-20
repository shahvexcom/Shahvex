import { ConversationSilence as SharedConversationSilence } from '../gateway/conversation-silence.cjs';
// Browser tester listening windows. Native media uses its own policy.
export class ConversationSilence extends SharedConversationSilence {
  constructor() { super([5000, 4000, 3000, 5000]); }
}
