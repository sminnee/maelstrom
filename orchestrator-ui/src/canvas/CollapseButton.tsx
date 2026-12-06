import { useCard } from '../nav/useCard';
import { IconButton } from '../ui/IconButton';

/** The × at a card's top right. It collapses the open card. */
export function CollapseButton() {
  const { collapse } = useCard();
  return <IconButton label="Collapse" icon="close" onClick={() => collapse()} />;
}
