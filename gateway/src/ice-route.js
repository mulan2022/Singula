// Only classify the selected ICE pair. Never expose raw addresses in the UI.
function addressKind(value) {
  if (typeof value !== 'string') return;
  const ip = value.toLowerCase().split('%')[0];
  if (ip.includes(':')) {
    if (!/^[\da-f:]+$/.test(ip) || !URL.canParse('http://[' + ip + ']/')) return;
    if (ip.startsWith('fd7a:115c:a1e0:')) return 'overlay';
    if (ip === '::1' || /^(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(ip)) return 'private';
    if (/^[23][\da-f]{3}:/.test(ip) && !/^2001:0?db8:/.test(ip)) return 'ipv6';
    return;
  }
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return;
  const parts = ip.split('.').map(Number);
  if (parts.some(n => n > 255)) return;
  const [a, b] = parts;
  if (a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254)) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'overlay';
  if (a && a < 224) return 'ipv4';
}

export function lanCandidate(line) {
  const fields = line.trim().split(/\s+/);
  return fields[7] === 'host' && (addressKind(fields[4]) === 'private' || fields[4]?.endsWith('.local'));
}

function classify(local, remote, initiator) {
  if (!local || !remote) return 'direct';
  const types = [local, remote].map(c => c.candidateType ?? c.type);
  if (types.includes('relay')) return 'turn';
  const kinds = [local, remote].map(c => addressKind(c.address || c.ip));
  if (kinds.includes('ipv6')) return 'ipv6';
  if (types.includes('srflx') || kinds.includes('ipv4') || kinds.includes('overlay')) return 'p2p';
  // Chromium may redact the phone address on both ends (mDNS or prflx).
  // Require the actual Gateway endpoint and reject any conflicting evidence.
  const phone = initiator ? local : remote;
  const phoneIP = phone.address || phone.ip;
  const phoneHidden = !phoneIP || phoneIP.endsWith('.local');
  if (kinds[initiator ? 1 : 0] === 'private' && (phoneHidden || kinds[initiator ? 0 : 1] === 'private')
      && types.every(t => t === 'host' || t === 'prflx')) return 'lan';
  return 'direct';
}

export async function selectedRoute(pc, initiator = true) {
  try {
    const pair = pc.sctp?.transport?.iceTransport?.getSelectedCandidatePair?.();
    const route = classify(pair?.local, pair?.remote, initiator);
    if (route !== 'direct') return route;
  } catch { /* Older WebViews may expose only stats. */ }
  try {
    const stats = await pc.getStats();
    const rows = [...stats.values()];
    const transport = rows.find(row => row.type === 'transport' && row.selectedCandidatePairId);
    const nominated = rows.filter(row => row.type === 'candidate-pair' && row.state === 'succeeded' && row.nominated);
    const pair = transport ? stats.get(transport.selectedCandidatePairId)
      : rows.find(row => row.type === 'candidate-pair' && row.selected) ?? (nominated.length === 1 ? nominated[0] : null);
    if (pair && (!pair.state || pair.state === 'succeeded')) {
      return classify(stats.get(pair.localCandidateId), stats.get(pair.remoteCandidateId), initiator);
    }
  } catch { /* Stats can be redacted or unavailable. */ }
  return 'direct';
}
