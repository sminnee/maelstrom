// Keeps the blocks of a document on the 12 px vertical unit.
//
// A table or a code block has a height that is off the unit. This script adds the
// missing pixels below it. It adds the top margin of the next block too, because the
// two margins collapse, and the larger one would hide the correction.
const UNIT = 12;

function snap() {
  for (const block of document.querySelectorAll('.doc pre, .doc table')) {
    block.style.marginBottom = '0';
    const height = block.getBoundingClientRect().height;
    const over = height % UNIT;
    // A height within 0.05 px of the unit, on either side, is on the unit.
    const missing = over < 0.05 || UNIT - over < 0.05 ? 0 : UNIT - over;
    const next = block.nextElementSibling;
    const nextMargin = next ? parseFloat(getComputedStyle(next).marginTop) : 0;
    block.style.marginBottom = missing === 0 ? '0' : `${nextMargin + missing}px`;
  }
}

snap();
// A face that arrives late changes the height of each block.
document.fonts.ready.then(snap);
addEventListener('resize', snap);
