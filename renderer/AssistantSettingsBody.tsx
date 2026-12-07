import { GuardedSitesSection } from './GuardedSitesSection.js';
import { ModelSection } from './ModelSection.js';
import { RecordingsSection } from './recordings/RecordingsSection.js';

export function AssistantSettingsBody() {
  return (
    <>
      <ModelSection />
      <GuardedSitesSection />
      <RecordingsSection />
    </>
  );
}
