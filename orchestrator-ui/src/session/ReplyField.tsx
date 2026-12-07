import type { Agent } from '../protocol/entities';
import { MessageInput } from './MessageInput';
import { useSendMessage } from './useSendMessage';

/**
 * The reply to an unanswered agent, sent from outside its session. Its draft is held apart from
 * the message typed in the session tab.
 */
export function ReplyField({ agent }: { agent: Pick<Agent, 'id' | 'project'> }) {
  const send = useSendMessage(agent.id);
  return (
    <MessageInput
      inline
      project={agent.project}
      bucket={`agent-${agent.id}`}
      agentId={agent.id}
      {...send}
    />
  );
}
