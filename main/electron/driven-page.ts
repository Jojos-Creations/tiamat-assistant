import { getActiveSharedTargetId } from './act-service.js';

/** Whether the acting loop's current run is working in this page, so its clicks cannot accept a warning page. */
export function assistantDrivesPage(pageId: number): boolean {
  return getActiveSharedTargetId() === pageId;
}
