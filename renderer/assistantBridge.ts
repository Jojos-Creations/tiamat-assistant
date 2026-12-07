/** The Browser's bridge as the Assistant sees it: the base's own members, plus the channels the add-on's main process opened, reached through the Browser's generic add-on channel. */
import { bridge as hostBridge, type Bridge } from 'tiamat-renderer-host';
import { assistantApi, inertApi, type AssistantApi } from './assistantApi.js';

export type { ActApi, AllowanceApi, AssistantApi, ByokApi, ConsentApi, ModelApi } from './assistantApi.js';
export { assistantApi, inertApi };
export type AssistantBridge = Bridge & AssistantApi;

const wrapped = new WeakMap<object, AssistantBridge>();

/**
 * The Browser's bridge with the Assistant's namespaces on it. A namespace the bridge already carries wins, read each
 * time, so a bridge that supplies its own (a test's, an older one) is used as it is.
 */
export const bridge = (): AssistantBridge => {
  const host = hostBridge() as unknown as Record<string, unknown>;
  let made = wrapped.get(host);
  if (!made) {
    const addons = host.addons as Bridge['addons'];
    const extras = (addons?.call && addons.on ? assistantApi({ call: addons.call, on: addons.on }) : inertApi()) as unknown as Record<string, unknown>;
    made = new Proxy(host, { get: (target, key) => (key in target ? target[key as string] : extras[key as string]), has: (target, key) => key in target || key in extras }) as unknown as AssistantBridge;
    wrapped.set(host, made);
  }
  return made;
};

/** Swallows the throw a build with no desktop bridge (a browser preview, a test) makes, so the panel still renders. */
export function tryBridge<T>(use: (b: AssistantBridge) => T): T | undefined {
  try {
    return use(bridge());
  } catch {
    return undefined;
  }
}
