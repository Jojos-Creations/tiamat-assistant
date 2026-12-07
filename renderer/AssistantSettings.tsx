/** The Assistant's Settings: its model, the sites it is kept to exactly, then its recordings. One seam entry, so the copied shell lists them as one. */
import { IfAddon } from 'tiamat-renderer-host';
import { AssistantSettingsBody } from './AssistantSettingsBody.js';

export function AssistantSettings() {
  return (
    <IfAddon id="assistant">
      <AssistantSettingsBody />
    </IfAddon>
  );
}
