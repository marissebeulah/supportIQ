import assert from "node:assert/strict";
import test from "node:test";
import { createPressedButtons, isRemoteButton } from "../src/lib/pointer-buttons.ts";

test("pointer cancel releases every button still held", () => {
  const buttons = createPressedButtons();
  assert.equal(buttons.press(0), true);
  assert.equal(buttons.press(2), true);
  assert.equal(buttons.size, 2);

  // The browser takes the pointer away mid-drag: the viewer must send a
  // mouse-up for each held button, or the customer's PC stays dragging.
  assert.deepEqual(buttons.takeAll(), [0, 2]);
  assert.equal(buttons.size, 0);
  assert.deepEqual(buttons.takeAll(), [], "a second cancel has nothing left to release");
});

test("pointer up releases only the button that went up", () => {
  const buttons = createPressedButtons();
  buttons.press(0);
  buttons.press(2);

  assert.equal(buttons.release(2), true);
  assert.equal(buttons.size, 1);
  assert.deepEqual(buttons.takeAll(), [0]);

  // Releasing something that was never pressed is forwarded but tracked nowhere.
  assert.equal(buttons.release(1), true);
  assert.equal(buttons.size, 0);
});

test("buttons the viewer does not forward are never tracked", () => {
  const buttons = createPressedButtons();

  assert.equal(isRemoteButton(0), true);
  assert.equal(isRemoteButton(1), true);
  assert.equal(isRemoteButton(2), true);
  assert.equal(isRemoteButton(3), false, "back and forward buttons stay local");
  assert.equal(isRemoteButton(4), false);

  assert.equal(buttons.press(3), false);
  assert.equal(buttons.release(4), false);
  assert.deepEqual(buttons.takeAll(), []);
});
