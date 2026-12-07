/** What the Assistant says where the Browser's new page and address field offer it the text typed there. */
import type { TaskWords } from 'tiamat-renderer-host';
import { RecordingLine } from '../recordings/RecordingLine.js';

export const ASSISTANT_TASK_HINT = 'Type an address, a search or a task. One field takes all three.';

export const assistantTaskWords: TaskWords = {
  field: 'Address, search or task',
  placeholder: 'Type an address, a search or a task',
  choice: { title: 'Do it for me', detail: 'Tiamat browses and brings back the answer' },
  asked: 'No, do what I typed',
  // The run switches are not on the new page, so a task from it never sees passwords: the goal field's line, less its "unless".
  notice: 'Text and screenshots of the pages the Assistant works on are sent to Anthropic. Passwords, card numbers and codes are hidden from it. On bank, health, tax and insurance pages, amounts, names and account numbers are hidden too.',
  NoticeExtra: () => <RecordingLine sx={{ mt: 0.5 }} />,
};
