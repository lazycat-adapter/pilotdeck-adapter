// Execute inside the store container so fixture bytes use the actual store writer.
import { createAgentProjectSessionStorage } from '/app/dist/src/session/storage/ProjectSessionStorage.js';

const pilotHome = process.env.PILOT_HOME;
const sessionId = 'web:s_6ad9d0d0-89f9-4a91-8fe0-3788ca8ea22a';
const turnId = 'upgrade-history-turn';
const { transcript } = createAgentProjectSessionStorage({ pilotHome, projectRoot: pilotHome, sessionId });
await transcript.recordAcceptedInput(sessionId, turnId, [
  { role: 'user', content: [{ type: 'text', text: 'Remember this General conversation.' }] },
]);
await transcript.recordDurableMessage(sessionId, turnId, {
  role: 'assistant', content: [{ type: 'text', text: 'The original General history is here.' }],
});
