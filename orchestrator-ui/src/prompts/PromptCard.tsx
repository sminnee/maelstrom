import type { Attention } from '../protocol/attention';
import { type PromptItem, promptItems } from '../selectors/prompts';
import { UnlockPrompt } from '../secrets/UnlockPrompt';
import { LoginPrompt } from './LoginPrompt';

/** The card of one **Server prompt**, drawn from its detail by kind. */
export function PromptCard({ item }: { item: PromptItem }) {
  switch (item.prompt.kind) {
    case 'login':
      return <LoginPrompt login={item.prompt} />;
    case 'secret_unlock':
      return <UnlockPrompt prompt={item.prompt} />;
  }
}

/** The card of each open Server prompt of `items`, or nothing. */
export function PromptCards({ items }: { items: readonly Attention[] }) {
  const prompts = promptItems(items);
  if (prompts.length === 0) return null;
  return (
    <>
      {prompts.map((item) => (
        <PromptCard key={item.id} item={item} />
      ))}
    </>
  );
}
