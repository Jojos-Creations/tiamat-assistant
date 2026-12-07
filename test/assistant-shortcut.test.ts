/**
 * What Option+A and the Assistant button do in a workspace: with a page that shows a site, open the Assistant panel beside it;
 * with none, ask the Browser for a new page and show it to the person. Where the Browser puts that page is its own to test.
 * Harness import stays FIRST.
 */
import { cleanup } from './support/dom-harness.js';
import { dom } from './support/jsdom-globals.js';
import './hostFixture.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceHandle } from 'phonux';
import { newPagesOpened, newPagesShownTo, WEB_VIEW } from 'tiamat-renderer-host';
import { assistantForCurrentPage } from '../renderer/assistant/AssistantButton.js';
import { ASSISTANT_TEMPLATE_ID } from '../renderer/assistant/pageAssistants.js';

afterEach(async () => {
  await cleanup();
  newPagesOpened.length = 0;
  newPagesShownTo.length = 0;
  dom.window.document.body.innerHTML = '';
});

/** A workspace holding `pages` as live web panels, recording what is added to it and how the new panel is placed and shown. */
function workspaceOf(pages: string[]) {
  const added: { template: string; options: unknown }[] = [];
  const placed: unknown[] = [];
  const shown: string[] = [];
  const workspace = {
    panels: {
      getSnapshot: () => ({ panels: pages.map((id, index) => ({ id, index, status: 'live', templateId: WEB_VIEW })) }),
      get: () => undefined,
    },
    addPanel: (template: string, options: unknown) => {
      added.push({ template, options });
      return { id: 'assistant-new', place: (p: unknown) => void placed.push(p), show: (source: string) => void shown.push(source), getState: () => ({ status: 'live' }) };
    },
  } as unknown as WorkspaceHandle;
  return { workspace, added, placed, shown };
}

/** The webview a page shows its site in, which is what tells the Assistant the page has something to work on. */
function showSite(id: string): void {
  const holder = dom.window.document.createElement('div');
  holder.setAttribute('data-extra-webview', '');
  holder.setAttribute('data-panel-id', id);
  holder.appendChild(dom.window.document.createElement('webview'));
  dom.window.document.body.appendChild(holder);
}

test('asking for the Assistant with no page that shows a site opens a new page and shows it to the person', () => {
  const { workspace, added } = workspaceOf(['f1', 'f2']);
  assistantForCurrentPage(workspace);
  assert.deepEqual(newPagesOpened, [workspace], 'the Browser was asked for a new page in this workspace');
  assert.deepEqual(newPagesShownTo, ['person']);
  assert.equal(added.length, 0, 'no Assistant panel was opened');
});

test('asking for it with a page that shows a site opens no new page: the Assistant panel opens right of that page', () => {
  showSite('rooms');
  const { workspace, added, placed, shown } = workspaceOf(['f1', 'rooms']);
  assistantForCurrentPage(workspace);
  assert.equal(newPagesOpened.length, 0, 'control: no new page');
  assert.equal(added.length, 1);
  assert.equal(added[0]!.template, ASSISTANT_TEMPLATE_ID);
  assert.deepEqual(placed, [{ anchor: { panel: 'rooms', position: 'right' } }]);
  assert.deepEqual(shown, ['person']);
});
