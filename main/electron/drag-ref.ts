/**
 * The drag action: pick up one element and drop it on another with a real pointer drag. A page's HTML5 drag (draggable
 * elements) would start the system's own drag loop, which blocks a window nobody drags in; the debugger takes the drag
 * over (Input.setInterceptDrags) and plays the drop itself. A page that listens to pointer events alone just sees them.
 */

import type { WebContents } from 'electron';
import { elementRect } from './actuate-refs.js';
import { sleep } from './sleep.js';

interface DragData {
  items: unknown[];
  dragOperationsMask: number;
}

async function pointOf(target: WebContents, ref: string): Promise<{ x: number; y: number }> {
  const rect = await elementRect(target, ref);
  if (!rect) throw new Error(`drag: ref ${ref} not found in the live page`);
  if ('covered' in rect) throw new Error(`drag: ref ${ref} is covered by ${rect.covered}`);
  return { x: Math.round(rect.x), y: Math.round(rect.y) };
}

export async function dragRef(target: WebContents, fromRef: string, toRef: string): Promise<string | void> {
  const from = await pointOf(target, fromRef);
  const to = await pointOf(target, toRef);
  const dbg = target.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  let intercepted: DragData | null = null;
  const onMessage = (_e: unknown, method: string, params: unknown): void => {
    if (method === 'Input.dragIntercepted') intercepted = (params as { data: DragData }).data;
  };
  dbg.on('message', onMessage);
  const send = (method: string, params: object): Promise<unknown> => dbg.sendCommand(method, params);
  const mouse = (type: string, x: number, y: number): Promise<unknown> => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  try {
    await send('Input.setInterceptDrags', { enabled: true });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await mouse('mousePressed', from.x, from.y);
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', Math.round(from.x + ((to.x - from.x) * i) / steps), Math.round(from.y + ((to.y - from.y) * i) / steps));
      if (i === 1) await sleep(60);
    }
    await sleep(80);
    const data = intercepted as DragData | null;
    if (data) {
      for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data });
    }
    await mouse('mouseReleased', to.x, to.y);
    await sleep(250);
    return data ? undefined : 'dragged with the pointer; the page did not start a drag of its own, so check whether anything moved';
  } finally {
    dbg.removeListener('message', onMessage);
    await send('Input.setInterceptDrags', { enabled: false }).catch(() => undefined);
  }
}
