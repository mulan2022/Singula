import { loadConfig } from './config.js';
import { createPairingOffer, DEFAULT_RELAY_ENDPOINT, loadRelayIdentity } from './relay.js';

const config = await loadConfig();
const identity = await loadRelayIdentity();
const endpoint = process.env.SINGULA_RELAY_ENDPOINT || DEFAULT_RELAY_ENDPOINT;
const offer = createPairingOffer({ token: config.token, identity, endpoint });
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ offer, endpoint, serverId: identity.serverId, publicKey: identity.publicKey }));
} else {
  console.log('Singula Relay pairing (keep this private):');
  console.log(offer);
  console.log('\nPaste it into Code → Singula Relay on the phone.');
}
