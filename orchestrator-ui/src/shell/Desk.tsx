import { DeckList } from '../deck/DeckList';
import { DeskKanban } from '../deck/DeskKanban';
import { SlotCard } from '../deck/SlotCard';
import { useLoc } from '../nav/useNav';
import { Canvas } from '../canvas/Canvas';
import { DeskTools } from './DeskTools';
import styles from './Desk.module.css';

/**
 * The desk on the wide and medium layouts: the desk tools, and the mode under them. Kanban and
 * list have no graph to grow a card on, so their card opens at the right edge of the view.
 */
export function Desk() {
  const { mode } = useLoc();
  return (
    <div className={styles.desk}>
      <DeskTools />
      <div className={styles.view}>
        {mode === 'graph' ? <Canvas /> : mode === 'kanban' ? <DeskKanban /> : <DeckList />}
        {mode !== 'graph' && <SlotCard />}
      </div>
    </div>
  );
}
