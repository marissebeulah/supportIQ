/** Mouse buttons the remote viewer forwards: left, middle, right. */
export function isRemoteButton(button: number) {
  return button === 0 || button === 1 || button === 2;
}

/**
 * Tracks which mouse buttons are still held on the customer's PC.
 *
 * The viewer needs this so a cancelled pointer — the browser taking the
 * pointer away mid-drag, or the viewer losing capture — can release every
 * button it left down instead of leaving the remote machine stuck dragging.
 */
export function createPressedButtons() {
  const pressed = new Set<number>();

  return {
    /** Records a press; false when the button is not forwarded at all. */
    press(button: number) {
      if (!isRemoteButton(button)) return false;
      pressed.add(button);
      return true;
    },
    /** Records a release; false when the button is not forwarded at all. */
    release(button: number) {
      if (!isRemoteButton(button)) return false;
      pressed.delete(button);
      return true;
    },
    /** Every button still held, in press order; empties the tracking. */
    takeAll() {
      const buttons = [...pressed];
      pressed.clear();
      return buttons;
    },
    get size() {
      return pressed.size;
    },
  };
}
