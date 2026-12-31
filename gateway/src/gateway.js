import { randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { defaultRuntimes } from '@botiverse/oar';
import { AntigravityHistory } from './antigravity-history.js';
import { ClaudeHistory } from './claude-history.js';
import { externalSnapshot, desktopPresence } from './external-sessions.js';
import { CodexHistory } from './codex-history.js';
import { serverAvailable, serverSession } from './codex-bridge.js';
import { networkOptions } from './network.js';
import { DshHistory } from './dsh-history.js';
import { getGitDiff, getGitStatus } from './git.js';
import { KimiHistory } from './kimi-history.js';
import { listKimiModels } from './kimi-web.js';
import { ModelApi } from './model-api.js';
import { ModelStreams } from './model-streams.js';
import { Embeddings } from './embedding.js';
import { RecallLibrary } from './recall.js';
import { toolActivities } from './tool-activity.js';
import { ToolImages } from './tool-images.js';
import { SessionLedger } from './sessionLedger.js';
import { Continuity, projectKey } from './continuity.js';
import { antigravityOptions, createSubscriptionQuotaReader, SUBSCRIPTION_AGENTS } from './subscription-quotas.js';
import { listWorkspace, readWorkspace, readWorkspaceDownload, writeWorkspace, WorkspaceError, WorkspaceUpload } from './workspace.js';

export const GATEWAY_VERSION = '0.1.0';
export const SUPPORTED_AGENTS = ['codex', 'kimi', 'claude', 'antigravity', 'dsh'];

const harnessOptions = (id, installation) => id === 'dsh' ? networkOptions(id) : antigravityOptions(id, installation);

const DEFAULT_AGENT = 'codex';
const AGENT_NAMES = {
  codex: 'Codex',
  kimi: 'Kimi Code',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  dsh: 'DSH',
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const replyId = ({ requestId }) => typeof requestId === 'string' && UUID_PATTERN.test(requestId)
  ? { requestId } : {};
const DEFAULT_SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const MAX_SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const MAX_SYNC_ENTRIES = 200;

class GatewayError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new GatewayError(code, message);
}

function tokensEqual(received, expected) {
  if (typeof received !== 'string') return false;
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function optionalString(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    fail('invalid_request', `${name} must be a non-empty string.`);
  }
  return value;
}

function publicInstallation(installation) {
  return {
    kind: installation.kind,
    ...(installation.code === undefined ? {} : { code: installation.code }),
    ...(installation.via === undefined ? {} : { via: installation.via }),
    ...(installation.version === undefined ? {} : { version: installation.version }),
    ...(installation.installedVersion === undefined ? {} : { installedVersion: installation.installedVersion }),
    ...(installation.requiredVersion === undefined ? {} : { requiredVersion: installation.requiredVersion }),
  };
}

function publicModel(model) {
  return {
    id: model.id,
    ...(model.resolvedId === undefined ? {} : { resolvedId: model.resolvedId }),
    ...(model.displayName === undefined ? {} : { displayName: model.displayName }),
    ...(model.effortLevels === undefined ? {} : { effortLevels: model.effortLevels }),
    ...(model.defaultEffort === undefined ? {} : { defaultEffort: model.defaultEffort }),
    ...(model.default === undefined ? {} : { default: model.default }),
    ...(model.disabled === undefined ? {} : { disabled: true }),
  };
}

function agentName(agent) {
  return AGENT_NAMES[agent];
}

function selectedAgent(agent, defaultAgent) {
  const selected = agent ?? defaultAgent;
  if (!SUPPORTED_AGENTS.includes(selected)) {
    fail('unsupported_agent', `Supported agents: ${SUPPORTED_AGENTS.join(', ')}.`);
  }
  return selected;
}

function operationError(error, fallbackCode, fallbackMessage, agent = DEFAULT_AGENT) {
  const name = agentName(agent);
  if (error instanceof GatewayError || error instanceof WorkspaceError) return error;
  if (error?.failure === 'auth') {
    return new GatewayError('authentication_required', `${name} authentication is required.`);
  }
  if (error?.name === 'SessionNotFoundError') {
    return new GatewayError('resume_not_found', `The requested ${name} session was not found.`);
  }
  if (error?.name === 'SessionUnavailableError') {
    if (agent === 'codex' && error.reason === 'in_use') {
      return new GatewayError('resume_in_use', 'Another Codex client is using this conversation.');
    }
    return new GatewayError('resume_unavailable', `The requested ${name} session is unavailable.`);
  }
  if (error?.name === 'UnsupportedOptionError' || error?.name === 'ModelConfirmationError') {
    return new GatewayError('invalid_request', `${name} rejected the requested session options.`);
  }
  return new GatewayError(fallbackCode, fallbackMessage);
}

function safeSessionCreateCause(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (current !== null && typeof current === 'object' && !seen.has(current) && chain.length < 6) {
    seen.add(current);
    if (typeof current.message === 'string') chain.push(current.message);
    current = current.cause;
  }

  for (const candidate of chain.reverse()) {
    const message = candidate.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim();
    if (message.length === 0 || message.length > 2_000) continue;
    if (!/\b(?:cwd|working directory|directory|model|config|configuration)\b/iu.test(message)) continue;
    if (/(?:token|secret|password|passwd|api[-_ ]?key|authorization|credential|cookie|bearer|sk-[a-z0-9_-]{6,}|eyJ[a-z0-9_-]{10,}\.)/iu.test(message)) continue;
    return message.slice(0, 300);
  }
  return undefined;
}

function sessionCreateError(error, agent) {
  const name = agentName(agent);
  const publicError = operationError(error, 'session_create_failed', `The ${name} session could not be created.`, agent);
  if (publicError.code !== 'session_create_failed') return publicError;
  const cause = safeSessionCreateCause(error);
  return new GatewayError(publicError.code, `${publicError.message}${cause === undefined ? '' : ` Cause: ${cause}`}`);
}

/**
 * Owns OAR sessions and authenticated WebSocket clients. A registry can be
 * injected with scripted runtimes for tests; production uses defaultRuntimes.
 */
export class Gateway {
  #streams = new ModelStreams();
  #embeddings = new Embeddings();
  #recall;
  #clients = new Set();
  #sessions = new Map();
  #closed = false;
  #idleSweep = null;
  #sessionIdleMs = DEFAULT_SESSION_IDLE_MS;
  #toolImages = new ToolImages();

  constructor({
    token,
    runtimes = defaultRuntimes,
    history,
    histories,
    memoryDirectory,
    recallFile,
    aiMemory,
    version = GATEWAY_VERSION,
    sessionIdleMs,
    readQuotas = createSubscriptionQuotaReader(),
  } = {}) {
    if (typeof token !== 'string' || token === '') {
      throw new Error('A non-empty pairing token is required.');
    }
    this.token = token;
    this.#recall = new RecallLibrary(this.#embeddings, recallFile);
    this.continuity = new Continuity(memoryDirectory);
    this.aiMemory = aiMemory;
    this.runtimes = runtimes;
    this.histories = histories ?? {
      codex: history ?? new CodexHistory(),
      kimi: new KimiHistory(),
      claude: new ClaudeHistory(),
      antigravity: new AntigravityHistory(),
      dsh: new DshHistory(),
    };
    this.version = version;
    this.readQuotas = readQuotas;
    const configuredIdle = sessionIdleMs ?? Number(process.env.SINGULA_SESSION_IDLE_MS);
    if (configuredIdle === 0 || (Number.isFinite(configuredIdle) && configuredIdle >= 60_000 && configuredIdle <= MAX_SESSION_IDLE_MS)) {
      this.#sessionIdleMs = Math.floor(configuredIdle);
    }
    this.#scheduleIdleSweep();
  }

  #scheduleIdleSweep() {
    if (this.#idleSweep) {
      clearInterval(this.#idleSweep);
      this.#idleSweep = null;
    }
    if (this.#closed || this.#sessionIdleMs <= 0) return;
    this.#idleSweep = setInterval(() => {
      void this.#sweepIdleSessions();
    }, Math.min(SESSION_SWEEP_INTERVAL_MS, Math.max(30_000, Math.floor(this.#sessionIdleMs / 4))));
    this.#idleSweep.unref();
  }

  async #sweepIdleSessions() {
    if (this.#closed || this.#sessionIdleMs <= 0) return;
    const cutoff = Date.now() - this.#sessionIdleMs;
    const expired = [...this.#sessions.values()].filter(
      (record) => !record.disposing && !record.running && !record.submitting && !record.switching && record.lastActivityAt < cutoff,
    );
    await Promise.all(expired.map(async (record) => {
      record.disposing = true;
      try {
        record.unsubscribe?.();
      } catch {
        // Best-effort cleanup for expired idle sessions.
      }
      await record.upload.close();
      await record.session.dispose().catch(() => {});
      this.#sessions.delete(record.sessionId);
      this.#broadcast({ type: 'session/disposed', sessionId: record.sessionId });
    }));
  }

  handleConnection(socket) {
    if (this.#closed) {
      socket.close(1012, 'Gateway restarting');
      return;
    }

    const client = { socket, authenticated: false, queue: Promise.resolve() };
    client.models = new ModelApi((reply) => this.#send(client, reply), fetch, this.#streams);
    this.#clients.add(client);

    socket.on('message', (data) => {
      // A slow agent or a file operation must not hold the health check behind it.
      if (client.authenticated && !this.#closed && data.length < 1024) {
        let probe;
        try { probe = JSON.parse(data.toString('utf8')); } catch { /* Normal validation below. */ }
        if (probe?.type === 'session/status' && typeof probe.requestId === 'string' && UUID_PATTERN.test(probe.requestId)) {
          const record = this.#sessions.get(probe.sessionId);
          this.#send(client, {
            type: 'session/status/result', sessionId: probe.sessionId, requestId: probe.requestId,
            exists: Boolean(record && !record.disposing), running: Boolean(record?.running),
            pending: Boolean(record?.submitting), lastInputId: record?.lastInputId,
            revision: record?.revision ?? 0,
          });
          return;
        }
      }
      client.queue = client.queue.then(async () => {
        if (this.#closed) return;
        const scope = {};
        try {
          await this.#handleMessage(client, data, scope);
        } catch (error) {
          const publicError = operationError(error, 'internal_error', 'The gateway could not complete the request.');
          this.#send(client, {
            type: 'error',
            ...scope,
            code: publicError.code,
            message: publicError.message,
          });
        }
      });
    });
    const release = () => {
      client.opening = undefined;
      this.#embeddings.cancel(client);
      client.models.close();
      this.#clients.delete(client);
    };
    socket.on('close', release);
    socket.on('error', release);
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#idleSweep) {
      clearInterval(this.#idleSweep);
      this.#idleSweep = null;
    }
    for (const client of this.#clients) client.models.close();
    this.#streams.close();
    this.#embeddings.close();
    this.#recall.close();
    this.#clients.clear();

    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    this.#toolImages = new ToolImages();
    await Promise.all(sessions.map(async (record) => {
      try {
        record.unsubscribe?.();
      } catch {
        // Continue with native disposal even if an observer already stopped.
      }
      await record.upload.close();
      await record.session.dispose().catch(() => {});
    }));
  }

  async #handleMessage(client, data, scope) {
    let message;
    try {
      message = JSON.parse(data.toString('utf8'));
    } catch {
      fail('invalid_json', 'Messages must contain valid JSON.');
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') {
      fail('invalid_request', 'Messages must be JSON objects with a type.');
    }

    if (!client.authenticated) {
      if (message.type !== 'hello' || !tokensEqual(message.token, this.token)) {
        this.#send(client, { type: 'error', code: 'unauthorized', message: 'Invalid pairing token.' });
        client.socket.close(4001, 'Unauthorized');
        return;
      }
      client.authenticated = true;
      if (message.lanOnly === 1) client.socket.requireLan?.();
      this.#send(client, { type: 'welcome', version: this.version, agents: SUPPORTED_AGENTS });
      return;
    }

    if (message.type === 'hello') {
      fail('already_authenticated', 'This connection is already authenticated.');
    }

    // Scope errors to the initiating operation on capable clients. Legacy replies keep their shape.
    Object.assign(scope, replyId(message));
    if ((client.modern || scope.requestId) && typeof message.sessionId === 'string' && UUID_PATTERN.test(message.sessionId)) {
      scope.sessionId = message.sessionId;
    }
    switch (message.type) {
      case 'recall/request':
        if (!scope.requestId) fail('invalid_request', 'Missing recall request id.');
        this.#recall.request(client, message, reply => this.#send(client, reply));
        break;
      case 'embedding/request':
      case 'embedding/cancel':
        if (!scope.requestId) fail('invalid_request', 'Missing embedding request id.');
        if (message.type === 'embedding/cancel') this.#embeddings.cancel(client, scope.requestId);
        else this.#embeddings.request(client, message, reply => this.#send(client, reply));
        break;
      case 'model/request':
      case 'model/resume':
      case 'model/ack':
      case 'model/cancel':
        if (!scope.requestId) fail('invalid_request', 'Missing model request id.');
        // Keep the socket queue available for cancellation and Code operations.
        void client.models.handle(message);
        break;
      case 'agent/access': {
        const agent = selectedAgent(message.agent);
        if (!scope.requestId) fail('invalid_request', 'Missing access request id.');
        void this.#access(client, agent, scope.requestId);
        break;
      }
      case 'agents/list':
        // Discovery can include five independent model catalogue requests.
        // Do not hold up recovery, messages or transfers while they run.
        if (!client.listing) {
          client.listing = this.#listAgents(client).catch(() => {
            this.#send(client, { type: 'error', code: 'agent_unavailable', message: 'Agent discovery failed.' });
          }).finally(() => { client.listing = undefined; });
        }
        break;
      case 'gateway/config':
        this.#configure(client, message);
        break;
      case 'subscription/quotas': {
        const { requestId, agent: requestedAgent } = message;
        if (typeof requestId !== 'string' || !UUID_PATTERN.test(requestId)) {
          fail('invalid_request', 'A quota request ID is required.');
        }
        if (requestedAgent !== undefined && !SUBSCRIPTION_AGENTS.includes(requestedAgent)) {
          fail('invalid_request', 'The requested harness does not support subscription quotas.');
        }
        const agents = requestedAgent === undefined ? SUBSCRIPTION_AGENTS : [requestedAgent];
        for (const agent of agents) {
          void Promise.resolve().then(() => this.readQuotas(agent)).catch(() => ({ status: 'unavailable', windows: [] }))
            .then(({ status, windows, reason }) => this.#send(client, {
              type: 'subscription/quotas/result', requestId, agent, status, windows, ...(reason ? { reason } : {}),
            }));
        }
        break;
      }
      case 'sessions/list':
        await this.#listSessions(client, message);
        break;
      case 'sessions/active':
        this.#listActiveSessions(client);
        break;
      case 'session/sync':
        this.#syncSession(client, message);
        break;
      case 'session/switch':
        await this.#switchSession(client, message);
        break;
      case 'session/memory': {
        const record = this.#session(message.sessionId);
        if (!record.shared || typeof message.note !== 'string' || message.note.length > 4000) {
          fail('invalid_request', 'Invalid project memory.');
        }
        const { data } = record.shared.project;
        if (message.previous !== data.note || (message.preferences && (
          message.preferences.wasRecall !== data.recall || message.preferences.wasUpdates !== data.updates
        ))) fail('memory_changed', 'Project memory changed. Refresh before editing.');
        if (message.preferences) {
          const { recall, updates } = message.preferences;
          if (typeof recall !== 'boolean' || typeof updates !== 'boolean') fail('invalid_request', 'Invalid memory settings.');
          Object.assign(data, { recall, updates });
        }
        data.note = message.note;
        record.shared.save();
        for (const item of this.#sessions.values()) {
          if (item.shared?.project === record.shared.project) item.revision++;
        }
        this.#syncSession(client, message);
        break;
      }
      case 'session/history':
        await this.#sessionHistory(client, message);
        break;
      case 'session/create':
        if (client.modern && message.interruptible === 1 && scope.requestId) {
          // Slow native startups must not block navigation or a different harness.
          const opening = { id: scope.requestId };
          client.opening = opening;
          void this.#createSession(client, message, opening).catch(error => {
            if (client.opening !== opening) return;
            const detail = operationError(error, 'session_create_failed', 'The session could not be created.');
            this.#send(client, { type: 'error', ...scope, code: detail.code, message: detail.message });
          }).finally(() => { if (client.opening === opening) client.opening = undefined; });
        } else await this.#createSession(client, message);
        break;
      case 'session/cancel-create':
        if (client.opening?.id === scope.requestId) client.opening = undefined;
        break;
      case 'session/prompt':
        // The session guard is set synchronously before the first await.
        // Keep abort and sync available even while the adapter is blocked.
        void this.#prompt(client, message).catch((error) => {
          const detail = operationError(error, 'prompt_failed', 'The prompt could not be submitted.');
          const correlated = client.modern && detail.code === 'prompt_failed' && message.inputId;
          this.#send(client, {
            ...(correlated ? { type: 'session/prompt/result', sessionId: message.sessionId,
              inputId: message.inputId, accepted: false, status: 'rejected', running: false } : { type: 'error', ...(client.modern && typeof message.sessionId === 'string' &&
              UUID_PATTERN.test(message.sessionId) ? { sessionId: message.sessionId } : {}) }),
            code: detail.code, message: detail.message,
          });
        });
        break;
      case 'session/abort':
        await this.#abort(client, message);
        break;
      case 'session/dispose':
        await this.#dispose(client, message);
        break;
      case 'workspace/list':
        await this.#workspaceList(client, message);
        break;
      case 'workspace/read':
        await this.#workspaceRead(client, message);
        break;
      case 'workspace/download':
        await this.#workspaceDownload(client, message);
        break;
      case 'workspace/upload':
      case 'workspace/upload/cancel': {
        const { requestId, transferId } = message;
        if (typeof requestId !== 'string' || !UUID_PATTERN.test(requestId) ||
            typeof transferId !== 'string' || !UUID_PATTERN.test(transferId)) {
          fail('invalid_request', 'Invalid upload ID.');
        }
        try {
          const record = this.#session(message.sessionId);
          if (message.type === 'workspace/upload/cancel') {
            await record.upload.cancel(transferId);
          } else {
            const part = await record.upload.write(record.cwd, message);
            this.#send(client, { type: 'workspace/upload/result', requestId, ...part });
          }
        } catch (error) {
          const detail = operationError(error, 'workspace_write_failed', 'Could not save the uploaded file.');
          this.#send(client, { type: 'workspace/upload/error', requestId, code: detail.code, message: detail.message });
        }
        break;
      }
      case 'workspace/write':
        await this.#workspaceWrite(client, message);
        break;
      case 'git/status':
        await this.#gitStatus(client, message);
        break;
      case 'git/diff':
        await this.#gitDiff(client, message);
        break;
      default:
        fail('unknown_type', 'Unknown message type.');
    }
  }

  #runtime(agent) {
    try {
      return this.runtimes.require(agent);
    } catch {
      fail('unsupported_agent', `${agentName(agent)} is not supported by this gateway.`);
    }
  }

  #history(agent) {
    const history = this.histories[agent];
    if (history === undefined) {
      fail('agent_unavailable', `${agentName(agent)} history is unavailable.`);
    }
    return history;
  }

  async #availableInstallation(runtime, agent) {
    const name = agentName(agent);
    if (typeof runtime.installation !== 'function') {
      fail('agent_unavailable', `${name} installation status is unavailable.`);
    }

    let installation;
    try {
      installation = await runtime.installation();
    } catch {
      fail('agent_unavailable', `${name} installation status could not be read.`);
    }
    if (installation.kind !== 'available') {
      fail('agent_unavailable', `${name} is unavailable (${installation.kind}).`);
    }
    return installation;
  }

  async #access(client, agent, requestId) {
    let timer;
    const check = async () => {
      const runtime = this.#runtime(agent);
      const installation = await runtime.installation();
      if (installation.kind !== 'available') return 'missing';
      const options = await harnessOptions(agent, installation);
      const auth = await runtime.authStatus?.(installation, { ...options, timeoutMs: 8000 });
      return ['logged_in', 'logged_out'].includes(auth?.kind) ? auth.kind : 'unknown';
    };
    const [cli, apps, server] = await Promise.all([
      Promise.race([check().catch(() => 'unknown'), new Promise(resolve => {
        timer = setTimeout(() => resolve('unknown'), 10000);
        timer.unref?.();
      })]), desktopPresence(agent).catch(() => []), agent === 'codex' && serverAvailable(),
    ]);
    clearTimeout(timer);
    this.#send(client, { type: 'agent/access/result', agent, requestId, cli, apps, server });
  }

  async #probeAgent(id) {
    const name = agentName(id);
    let runtime;
    let installation;
    try {
      runtime = this.#runtime(id);
      installation = await runtime.installation?.();
    } catch {
      installation = undefined;
    }

    if (installation?.kind !== 'available') {
      return {
        id,
        ...(installation === undefined ? {} : { installation: publicInstallation(installation) }),
        models: [],
        error: { code: 'agent_unavailable', message: `${name} is not available.` },
      };
    }

    const agent = { id, installation: publicInstallation(installation), models: [] };
    if (typeof runtime.listModels === 'function') {
      try {
        const nativeKimi = id === 'kimi' && installation.via === 'executable';
        const auth = nativeKimi ? await runtime.authStatus?.(installation, { timeoutMs: 8_000 }) : undefined;
        const result = auth?.kind === 'logged_out' ? { kind: 'unauthenticated' }
          : nativeKimi ? await listKimiModels(installation) : await runtime.listModels(installation, await harnessOptions(id, installation));
        if (result.kind === 'ok') {
          agent.models = result.models.map(publicModel);
        } else if (result.kind === 'unauthenticated') {
          agent.error = { code: 'authentication_required', message: `${name} authentication is required.` };
        } else {
          agent.error = { code: 'models_unavailable', message: `${name} models are unavailable for this installation.` };
        }
      } catch {
        agent.error = { code: 'models_unavailable', message: `${name} models could not be listed.` };
      }
    }
    return agent;
  }

  async #listAgents(client) {
    const agents = await Promise.all(SUPPORTED_AGENTS.map(async (id) => {
      let timer;
      try {
        return await Promise.race([this.#probeAgent(id), new Promise((resolve) => {
          timer = setTimeout(() => resolve({ id, models: [], error: {
            code: 'models_unavailable', message: `${agentName(id)} discovery timed out.`,
          } }), 15_000);
          timer.unref?.();
        })]);
      } finally { clearTimeout(timer); }
    }));
    this.#send(client, { type: 'agents/list/result', agents });
  }

  async #listSessions(client, message) {
    const agent = selectedAgent(message.agent, DEFAULT_AGENT);
    let sessions;
    try {
      sessions = await this.#history(agent).listThreads();
    } catch (error) {
      throw operationError(error, 'sessions_list_failed', `${agentName(agent)} sessions could not be listed.`, agent);
    }
    this.#send(client, { type: 'sessions/list/result', ...replyId(message), agent, sessions });
  }

  #proxyUnavailable = false;

  setProxyUnavailable(unavailable) {
    this.#proxyUnavailable = unavailable;
    for (const client of this.#clients) {
      if (client.authenticated && client.modern) this.#send(client, { type: 'gateway/proxy', unavailable });
    }
  }

  #configure(client, message) {
    if (message.protocol === 2) client.modern = true;
    if (client.modern && message.timeline === 1) client.timeline = true;
    if (client.modern && message.lazyImages === 1) client.lazyImages = true;
    if (message.sessionIdleMs !== undefined) {
      const value = message.sessionIdleMs;
      if (typeof value !== 'number' || !Number.isFinite(value) || (value !== 0 && (value < 60_000 || value > MAX_SESSION_IDLE_MS))) {
        fail('invalid_request', 'sessionIdleMs must be 0 or between 60000 and 2592000000.');
      }
      this.#sessionIdleMs = Math.floor(value);
      this.#scheduleIdleSweep();
    }
    // Only paired Relay clients can upgrade. Raw SSH and legacy clients
    // keep their original transport and response schema.
    const direct = message.protocol === 2 && message.direct === 1 ? client.socket.enableDirect?.() : undefined;
    this.#send(client, {
      type: 'gateway/config/result', sessionIdleMs: this.#sessionIdleMs,
      ...(client.lazyImages ? { lazyImages: 1 } : {}),
      ...(message.protocol === 2 ? { modelDelta: 1, modelResume: 1, continuity: 1, projectRecall: 1, memoryTools: 1, toolActivity: 1, externalSessions: 1 } : {}),
      ...(direct ? { direct } : {}),
      ...(message.protocol === 2 ? { protocol: 2 } : {}),
      subscriptionQuotas: true, subscriptionQuotaAgents: SUBSCRIPTION_AGENTS,
    });
    if (client.modern && this.#proxyUnavailable) this.#send(client, { type: 'gateway/proxy', unavailable: true });
  }

  #listActiveSessions(client) {
    const sessions = [...this.#sessions.values()]
      .filter((record) => !record.disposing)
      .map((record) => ({
        sessionId: record.sessionId,
        agent: record.agent,
        cwd: record.cwd,
        nativeSessionId: record.nativeSessionId,
        model: record.model || undefined,
        running: record.running || record.submitting,
        lastActivityAt: record.lastActivityAt,
      }));
    this.#send(client, { type: 'sessions/active/result', sessions });
  }

  #memoryInfo(record) {
    if (!record.shared) return {};
    const { note, recall, updates } = record.shared.project.data;
    const scope = this.aiMemory?.scope(record.cwd);
    return { note, volatile: record.shared.volatile, memory: {
      recall, updates, project: scope ? scope.workspace + '/' + scope.project : '',
      ...record.receipt,
    } };
  }

  #syncSession(client, message) {
    const record = this.#session(message.sessionId);
    this.#send(client, {
      type: 'session/sync/result',
      ...replyId(message),
      sessionId: record.sessionId,
      agent: record.agent,
      cwd: record.cwd,
      nativeSessionId: record.nativeSessionId,
      model: record.model || undefined,
      running: record.running || record.submitting,
      pending: record.submitting,
      ...(record.viaServer ? { viaServer: true } : {}),
      activeMessageId: record.activeMessageId || undefined,
      revision: record.revision,
      lastInputId: record.lastInputId,
      ...this.#memoryInfo(record),
      // The initiating phone already owns this transcript. Fall back to
      // a full sync on a revision mismatch or after a reconnect.
      ...(message.type !== 'session/sync' && message.revision === record.revision - 1
        ? { entries: [] } : record.ledger.snapshot(client.timeline)),
    });
  }

  async #resolveDefaultModel(agent, runtime, installation, options) {
    if (agent !== 'antigravity' || typeof runtime.listModels !== 'function') return undefined;
    try {
      const result = await runtime.listModels(installation, options);
      if (result?.kind !== 'ok' || !Array.isArray(result.models)) return undefined;
      const enabled = result.models.filter((item) => item && typeof item.id === 'string' && !item.disabled);
      const preferred = enabled.find((item) => item.default === true) ?? enabled[0];
      return preferred?.id;
    } catch {
      return undefined;
    }
  }

  async #snapshot(agent, id, cwd, cursor) {
    const history = this.#history(agent);
    const saved = cwd && this.continuity.project(cwd).data.threads.find(t => t.bindings[agent]?.id === id);
    let snapshot;
    try {
      snapshot = history.watch ? await history.watch(id) : { entries: await history.readThread(id) };
      if (!snapshot && !cursor) snapshot = { entries: await history.readThread(id), status: 'snapshot' };
    } catch (error) {
      if (!saved?.entries.length || cursor) throw error;
    }
    if (snapshot?.cwd && cwd && projectKey(snapshot.cwd) !== projectKey(cwd)) fail('resume_mismatch', 'Wrong project.');
    if (!snapshot?.entries?.length && saved?.entries.length) {
      return externalSnapshot(saved.entries, 'snapshot', cursor);
    }
    if (!snapshot) fail('session_history_failed', 'Local history unavailable.');
    return externalSnapshot(snapshot.entries, snapshot.status, cursor);
  }

  async #sessionHistory(client, message) {
    const agent = selectedAgent(message.agent, DEFAULT_AGENT);
    const nativeSessionId = optionalString(message.nativeSessionId, 'nativeSessionId');
    if (nativeSessionId === undefined) fail('invalid_request', 'nativeSessionId is required.');

    let entries;
    try {
      if (message.watch === 1) {
        const snapshot = await this.#snapshot(agent, nativeSessionId, message.cwd, message.cursor);
        this.#send(client, { type: 'session/history/result', ...replyId(message), agent, nativeSessionId, ...snapshot });
        return;
      }
      const saved = message.continuity === 1 && typeof message.cwd === 'string'
        ? this.continuity.project(message.cwd).data.threads.find(t => t.bindings[agent]?.id === nativeSessionId)
        : undefined;
      entries = saved?.entries.length
        ? saved.entries.map(({ role, text }) => ({ role, text }))
        : await this.#history(agent).readThread(nativeSessionId);
    } catch (error) {
      throw operationError(error, 'session_history_failed', `The ${agentName(agent)} session history could not be read.`, agent);
    }
    this.#send(client, { type: 'session/history/result', ...replyId(message), agent, nativeSessionId, entries });
  }

  async #createSession(client, message, opening) {
    const agent = selectedAgent(message.agent);
    const cwd = optionalString(message.cwd, 'cwd');
    if (cwd === undefined) fail('invalid_request', 'cwd is required.');
    const model = optionalString(message.model, 'model');
    let resume = optionalString(message.resume, 'resume');
    const workspaceRoot = path.resolve(cwd);
    let shared;
    if (message.continuity === 1) {
      let seed = [];
      if (message.fromHistory) {
        const source = selectedAgent(message.fromHistory.agent);
        if (!resume) fail('invalid_request', 'Missing history id.');
        const original = (await this.#history(source).listThreads()).find(t => t.id === resume);
        if (!original?.cwd || projectKey(original.cwd) !== projectKey(cwd)) {
          fail('resume_mismatch', 'Open this conversation in its original project.');
        }
        const snapshot = await this.#snapshot(source, resume, cwd);
        if (snapshot.watch.revision !== message.fromHistory.revision) fail('history_changed', 'Refresh the conversation before continuing.');
        if (snapshot.watch.status === 'running') fail('resume_busy', 'This conversation is still running.');
        if (source !== agent && !snapshot.entries.length) fail('session_history_failed', 'No conversation to continue.');
        seed = snapshot.entries;
        // Cross-provider continuation is a new branch. Never pass a foreign id to a runtime.
        if (source !== agent) resume = undefined;
        shared = this.continuity.open(cwd, source, resume, seed);
      } else if (resume && !this.continuity.project(cwd).data.threads.some(t => t.bindings[agent]?.id === resume)) {
        const history = this.#history(agent);
        const original = (await history.listThreads()).find(t => t.id === resume);
        if (!original?.cwd || projectKey(original.cwd) !== projectKey(cwd)) {
          fail('resume_mismatch', 'Open this conversation in its original project.');
        }
        seed = await history.readThread(resume);
      }
      shared ??= this.continuity.open(cwd, agent, resume, seed);
      if ([...this.#sessions.values()].some(r => r.shared?.thread === shared.thread)) {
        fail('resume_busy', 'Open the existing active conversation to continue.');
      }
    }
    const viaServer = message.fromHistory?.server === true;
    if (viaServer && (!shared || !resume || agent !== 'codex')) fail('invalid_request', 'Invalid server route.');
    if (opening && client.opening !== opening) return;
    let opened;
    try {
      opened = viaServer
        ? await serverSession(resume, workspaceRoot).catch(() => fail('resume_unavailable', 'Codex App Server unavailable or busy.'))
        : await this.#openNative(agent, workspaceRoot, model, resume, shared);
    } catch (error) {
      // Claude does not persist an unused session. Only replace a proven empty
      // binding after a definite not-found, never on auth, timeout or lock errors.
      if (error.code !== 'resume_not_found' || agent !== 'claude' || !resume || message.emptyResume !== 1 ||
          shared?.thread.bindings.claude?.id !== resume || shared.thread.entries.length ||
          message.fromHistory || (opening && client.opening !== opening)) throw error;
      opened = await this.#openNative(agent, workspaceRoot, model, undefined, shared);
    }
    const { session, effectiveModel } = opened;
    if ((opening && client.opening !== opening) || this.#closed ||
        (shared && [...this.#sessions.values()].some(r => r.shared?.thread === shared.thread))) {
      await session.dispose().catch(() => {});
      if (opening && client.opening !== opening) return;
      fail('resume_busy', 'Open the existing active conversation to continue.');
    }
    shared?.bind(agent, session.id, effectiveModel, !!resume && session.id === resume);
    const ledger = new SessionLedger(shared?.log.entries.slice(-MAX_SYNC_ENTRIES));
    const record = {
      sessionId: randomUUID(), nativeSessionId: session.id, agent, cwd: workspaceRoot, viaServer,
      model: effectiveModel ?? '', session, shared, unsubscribe: undefined,
      disposing: false, running: false, submitting: false, upload: new WorkspaceUpload(),
      revision: 0, ended: 0, lastActivityAt: Date.now(),
      ledger, entries: ledger.entries,
      activeAssistantIndex: -1, activeMessageId: '',
    };
    this.#sessions.set(record.sessionId, record);
    this.#send(client, {
      type: 'session/created', ...replyId(message), sessionId: record.sessionId,
      ...(message.fromHistory ? { agent } : {}),
      nativeSessionId: record.nativeSessionId, ...(record.model ? { model: record.model } : {}),
      ...this.#memoryInfo(record),
    });
    this.#listen(record);
  }

  async #openNative(agent, workspaceRoot, model, resume, shared) {
    const runtime = this.#runtime(agent);
    const installation = await this.#availableInstallation(runtime, agent);
    const options = await harnessOptions(agent, installation);

    if (typeof runtime.authStatus === 'function') {
      let auth;
      try {
        auth = await runtime.authStatus(installation, options);
      } catch {
        fail('authentication_unavailable', `${agentName(agent)} authentication status could not be read.`);
      }
      if (auth.kind === 'logged_out') {
        fail('authentication_required', `${agentName(agent)} authentication is required.`);
      }
    }

    const effectiveModel = model ?? await this.#resolveDefaultModel(agent, runtime, installation, options);
    const server = shared && this.aiMemory?.serverFor?.(workspaceRoot);
    const supportsTools = server && runtime.sessionCapabilities?.(installation)?.mcpTransports?.includes('stdio');
    const open = nativeId => runtime.session(installation, {
      ...options,
      cwd: workspaceRoot,
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(nativeId === undefined ? {} : { resume: nativeId }),
      ...(supportsTools ? { mcpServers: [server] } : {}),
    });
    let session;
    try {
      session = await open(resume);
    } catch (error) {
      if (agent === 'kimi' && resume !== undefined && /different directory/iu.test(error?.message ?? '')) {
        // Kimi can reject resume when its stored cwd differs from the requested cwd.
        // Continue the same conversation through a fresh native fork instead.
        const forked = await this.#history(agent).forkThread(resume, workspaceRoot);
        try {
          session = await open(forked);
        } catch (forkError) {
          throw sessionCreateError(forkError, agent);
        }
      } else if (
        (agent === 'antigravity' || agent === 'dsh')
        && resume !== undefined
        && /resumes it only there|session not found|not found|no saved session/iu.test(error?.message ?? '')
      ) {
        // Antigravity/DSH sessions can reject resume across directories or legacy formats;
        // fall back to a fresh session in the requested workspace while keeping replayed history.
        try {
          session = await open();
        } catch (fallbackError) {
          throw sessionCreateError(fallbackError, agent);
        }
      } else {
        throw sessionCreateError(error, agent);
      }
    }
    if (this.#closed) {
      await session.dispose().catch(() => {});
      fail('gateway_closed', 'The gateway is shutting down.');
    }

    return { session, effectiveModel };
  }

  async #switchSession(client, message) {
    const record = this.#session(message.sessionId);
    const agent = selectedAgent(message.agent);
    const { shared } = record;
    if (!shared || record.switching || record.submitting || record.running || message.from !== record.agent) {
      fail('busy', 'Refresh this conversation or wait for the current task to finish.');
    }
    const target = shared.thread.bindings[agent];
    const model = optionalString(message.model, 'model') ?? target?.model;
    record.switching = true;
    try {
      // A runtime may never persist an empty session. Only a definite
      // not-found error permits starting fresh. Never bypass a writer lock.
      let opened;
      try {
        if (message.viaServer === true) {
          if (agent !== 'codex' || record.agent !== 'codex' || !target?.id) fail('invalid_request', 'Invalid server route.');
          opened = await serverSession(target.id, record.cwd).catch(() => fail('resume_unavailable', 'Codex App Server unavailable or busy.'));
        } else {
          opened = await this.#openNative(agent, record.cwd, model, target?.id, shared);
        }
      } catch (error) {
        if (!target || error.code !== 'resume_not_found') throw error;
        opened = await this.#openNative(agent, record.cwd, model, undefined, shared);
      }
      const { session, effectiveModel } = opened;
      if (record.disposing || !this.#sessions.has(record.sessionId)) {
        await session.dispose().catch(() => {});
        fail('invalid_session', 'Conversation closed during switch.');
      }
      const old = record.session;
      record.unsubscribe?.();
      Object.assign(record, { session, agent, model: effectiveModel ?? '', nativeSessionId: session.id, viaServer: message.viaServer === true,
        activeAssistantIndex: -1, activeMessageId: '', revision: record.revision + 1 });
      shared.bind(agent, session.id, effectiveModel, !!target && target.id === session.id);
      this.#syncSession(client, message);
      this.#listen(record);
      if (old !== session) void old.dispose().catch(() => {});
    } finally { record.switching = false; }
  }

  #finishTurn(record) {
    const turn = record.turn;
    if (!turn?.accepted || !turn.ended) return;
    record.turn = undefined;
    if (turn.completed) turn.commit(turn.entries);
  }

  #listen(record) {
    const { session } = record;
    // events() replays existing records first, so subscribing after the create
    // response neither loses initial events nor reorders them before it.
    const tools = toolActivities(record.agent, record.cwd);
    const deliver = (incoming) => {
      if (record.session !== session || record.disposing) return;
      let event = incoming;
      try { event = tools.adapt(incoming); } catch { /* Preserve unrecognized runtime events. */ }
      record.lastActivityAt = Date.now();
      record.revision++;
      if (event?.kind === 'text_delta' && typeof event.text === 'string') {
        const messageId = typeof event.messageId === 'string' ? event.messageId : '';
        if (
          record.activeAssistantIndex >= 0
          && record.entries[record.activeAssistantIndex]
          && (!messageId || !record.activeMessageId || record.activeMessageId === messageId)
        ) {
          if (messageId) record.activeMessageId = messageId;
          record.entries[record.activeAssistantIndex].text += event.text;
        } else {
          record.entries.push({ id: randomUUID(), role: 'assistant', text: event.text });
          record.turn?.entries.push(record.entries.at(-1));
          if (record.entries.length > MAX_SYNC_ENTRIES) {
            record.entries.splice(0, record.entries.length - MAX_SYNC_ENTRIES);
          }
          record.activeAssistantIndex = record.entries.length - 1;
          record.activeMessageId = messageId;
        }
      } else if (event?.kind === 'turn_ended') {
        if (record.turn) {
          record.turn.ended = true;
          record.turn.completed = !['failed', 'aborted'].includes(event.outcome?.kind);
          this.#finishTurn(record);
        }
        record.ended++;
        record.running = false;
        record.activeAssistantIndex = -1;
        record.activeMessageId = '';
      }
      const entryId = record.ledger.observe(event, record.entries[record.activeAssistantIndex]);
      this.#broadcast({ type: 'session/event', sessionId: record.sessionId, revision: record.revision, event }, entryId);
    };
    const detachRaw = session.rawEvents?.(record => tools.observe(record, deliver));
    const detachEvents = session.events(deliver, { coalesceText: { maxHoldMs: 50 } });
    record.unsubscribe = () => { detachRaw?.(); detachEvents(); };
  }

  #session(sessionId) {
    const record = typeof sessionId === 'string' ? this.#sessions.get(sessionId) : undefined;
    if (record === undefined || record.disposing) {
      fail('invalid_session', 'Unknown or disposed session.');
    }
    record.lastActivityAt = Date.now();
    return record;
  }

  async #workspaceList(client, message) {
    const record = this.#session(message.sessionId);
    if (message.includeDotfiles !== undefined && typeof message.includeDotfiles !== 'boolean') {
      fail('invalid_request', 'includeDotfiles must be a boolean.');
    }
    const result = await listWorkspace(record.cwd, message.path, {
      includeDotfiles: message.includeDotfiles === true,
    });
    this.#send(client, {
      type: 'workspace/list/result',
      sessionId: record.sessionId,
      ...result,
    });
  }

  async #workspaceRead(client, message) {
    const record = this.#session(message.sessionId);
    const preview = client.lazyImages && message.previewImage === 1;
    const result = await readWorkspace(record.cwd, message.path, client.modern, preview);
    this.#send(client, {
      type: 'workspace/read/result',
      ...(preview ? replyId(message) : {}),
      sessionId: record.sessionId,
      ...result,
    });
  }

  async #workspaceWrite(client, message) {
    const record = this.#session(message.sessionId);
    const result = await writeWorkspace(record.cwd, message.path, message.base64);
    this.#send(client, {
      type: 'workspace/write/result',
      ...replyId(message),
      sessionId: record.sessionId,
      ...result,
    });
  }

  async #workspaceDownload(client, message) {
    const { requestId, offset } = message;
    if (typeof requestId !== 'string' || requestId.length > 100 || !requestId) {
      fail('invalid_request', 'A download request ID is required.');
    }
    try {
      const record = this.#session(message.sessionId);
      const { maxBytes } = message;
      if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)) {
        fail('invalid_request', 'Invalid download chunk size.');
      }
      const limit = Math.min(maxBytes ?? Infinity, client.modern && client.socket.downloadChunkBytes
        ? 192 * 1024 : client.socket.downloadChunkBytes ?? Infinity);
      const result = message.imageId !== undefined
        ? this.#toolImages.read(record.sessionId, message.imageId, offset, limit)
        : await readWorkspaceDownload(record.cwd, message.path, offset, message.revision, limit);
      this.#send(client, { type: 'workspace/download/result', requestId, ...result });
    } catch (error) {
      const { code, message: detail } = operationError(error, 'workspace_read_failed', 'The requested workspace file could not be read.');
      this.#send(client, { type: 'workspace/download/error', requestId, code, message: detail });
    }
  }

  async #gitStatus(client, message) {
    const record = this.#session(message.sessionId);
    const result = await getGitStatus(record.cwd);
    this.#send(client, {
      type: 'git/status/result',
      sessionId: record.sessionId,
      ...result,
    });
  }

  async #gitDiff(client, message) {
    const record = this.#session(message.sessionId);
    const result = await getGitDiff(record.cwd, message.path);
    this.#send(client, {
      type: 'git/diff/result',
      sessionId: record.sessionId,
      ...result,
    });
  }

  async #prompt(client, message) {
    const record = this.#session(message.sessionId);
    if (typeof message.text !== 'string') {
      fail('invalid_request', 'text must be a string.');
    }
    if (message.inputId !== undefined && (typeof message.inputId !== 'string' || !UUID_PATTERN.test(message.inputId))) {
      fail('invalid_request', 'inputId must be a UUID.');
    }

    if (message.inputId && record.ledger.accepted.has(message.inputId)) {
      this.#send(client, { type: 'session/prompt/result', sessionId: record.sessionId, inputId: message.inputId,
        accepted: true, status: 'accepted', running: record.running });
      return;
    }
    if (record.submitting || record.running || record.switching || (record.shared && message.agent !== record.agent)) {
      this.#send(client, { type: 'session/prompt/result', sessionId: record.sessionId, inputId: message.inputId,
        accepted: false, status: 'rejected', running: true, code: 'busy' });
      return;
    }
    const before = record.ended;
    const question = { id: message.inputId ?? randomUUID(), role: 'user', text: message.text };
    const submission = Symbol();
    record.submission = submission;
    record.submitting = true;
    record.activeAssistantIndex = -1;
    record.activeMessageId = '';
    record.entries.push(question);
    const rollback = () => {
      record.turn = undefined;
      const index = record.entries.indexOf(question);
      if (index >= 0) record.entries.splice(index, 1);
    };
    let result;
    let receipt;
    try {
      let recall;
      if (record.shared?.project.data.recall && this.aiMemory) {
        const controller = new AbortController();
        record.lookup = { controller, rollback, client, inputId: message.inputId };
        try {
          recall = await this.aiMemory.retrieve(record.cwd, message.text, controller.signal);
        } catch { recall = { status: 'offline', pages: [] }; }
        if (record.lookup?.controller === controller) record.lookup = undefined;
        if (record.submission !== submission || record.disposing || this.#closed) return;
      }
      const prepared = record.shared?.prepare(record.agent, message.text, recall?.pages);
      if (prepared) {
        record.turn = { entries: [question], commit: prepared.commit };
        receipt = { sources: prepared.sources, status: record.shared.project.data.recall
          ? (recall?.status ?? 'unbound') : 'off' };
      }
      result = await record.session.prompt(prepared?.wire ?? message.text, {
        ...(message.inputId === undefined ? {} : { inputId: message.inputId }),
      });
    } catch (error) {
      if (record.submission !== submission) return;
      rollback();
      throw operationError(error, 'prompt_failed', 'The prompt could not be submitted.', record.agent);
    } finally {
      if (record.submission === submission) record.submitting = false;
    }

    if (record.submission !== submission || record.disposing) return;
    if (result.kind === 'accepted') {
      // Some runtimes can deliver the final event before prompt() resolves.
      record.receipt = receipt;
      if (record.turn) {
        record.turn.accepted = true;
        this.#finishTurn(record);
      }
      record.running = record.ended === before;
      record.lastInputId = message.inputId ?? result.request.body.inputId;
      record.ledger.accept(question.id);
      record.revision++;
      record.lastActivityAt = Date.now();
      if (record.entries.length > MAX_SYNC_ENTRIES) {
        const removed = record.entries.splice(0, record.entries.length - MAX_SYNC_ENTRIES);
        if (record.activeAssistantIndex >= 0) record.activeAssistantIndex -= removed.length;
      }
    } else { rollback(); }

    this.#send(client, {
      type: 'session/prompt/result',
      sessionId: record.sessionId,
      inputId: message.inputId ?? result.request.body.inputId,
      running: record.running,
      revision: record.revision,
      accepted: result.kind === 'accepted',
      ...(result.kind === 'accepted' && record.shared ? { memory: this.#memoryInfo(record).memory } : {}),
      status: result.kind,
      ...(result.kind === 'accepted' ? {} : { code: result.code, message: 'The prompt was rejected.' }),
    });
  }

  async #abort(client, message) {
    const record = this.#session(message.sessionId);
    if (record.lookup) {
      const lookup = record.lookup;
      lookup.controller.abort();
      record.lookup = undefined;
      record.submission = undefined;
      record.submitting = false;
      lookup.rollback();
      this.#send(lookup.client, { type: 'session/prompt/result', sessionId: record.sessionId, inputId: lookup.inputId,
        accepted: false, status: 'rejected', running: false, code: 'cancelled' });
      this.#send(client, { type: 'session/abort/result', sessionId: record.sessionId, accepted: true, status: 'accepted' });
      return;
    }
    let result;
    try {
      result = await record.session.abort();
    } catch {
      fail('abort_failed', 'The session could not be aborted.');
    }
    if (result.kind === 'accepted') {
      record.ended++;
      record.running = false;
      record.submission = undefined;
      record.turn = undefined;
      record.submitting = false;
      record.lastActivityAt = Date.now();
    }
    if (result.code === 'no_active_turn' && record.submitting) {
      this.#send(client, { type: 'session/abort/result', sessionId: record.sessionId,
        accepted: false, status: 'rejected', code: 'submission_pending' });
      return;
    }
    if (result.code === 'no_active_turn') record.running = false;
    this.#send(client, {
      type: 'session/abort/result',
      sessionId: record.sessionId,
      accepted: result.kind === 'accepted',
      status: result.kind,
      ...(result.kind === 'accepted' ? {} : { code: result.code, message: 'The abort was rejected.' }),
    });
  }

  async #dispose(client, message) {
    if (typeof message.sessionId !== 'string' || message.sessionId.trim() === '') {
      fail('invalid_session', 'Unknown or disposed session.');
    }
    const existing = this.#sessions.get(message.sessionId);
    if (existing === undefined || existing.disposing) {
      // Idempotent dispose: a session already gone (e.g. after gateway restart or idle sweep)
      // still acknowledges disposal cleanly so mobile clients never get stuck on stale rows.
      this.#send(client, { type: 'session/disposed', sessionId: message.sessionId });
      return;
    }
    const record = existing;
    record.disposing = true;
    try {
      await record.session.dispose();
    } catch {
      record.disposing = false;
      fail('session_dispose_failed', 'The session could not be disposed.');
    }

    try {
      record.unsubscribe?.();
    } catch {
      // Native disposal already succeeded; stale observers are inert after close.
    }
    this.#sessions.delete(record.sessionId);
    await record.upload.close();
    this.#broadcast({ type: 'session/disposed', sessionId: record.sessionId });
  }

  #broadcast(message, entryId) {
    if (message.type === 'session/disposed') this.#toolImages.release(message.sessionId);
    let lazy;
    for (const client of this.#clients) {
      if (!client.authenticated) continue;
      if (client.lazyImages && message.event?.kind === 'tool_call_ended') {
        lazy ??= { ...message, event: this.#toolImages.defer(message.sessionId, message.event) };
      }
      const outgoing = client.lazyImages && lazy ? lazy : message;
      this.#send(client, client.timeline && entryId ? { ...outgoing, entryId } : outgoing);
    }
  }

  #send(client, message) {
    if (client.socket.readyState !== 1) return;
    try {
      client.socket.send(JSON.stringify(message));
    } catch {
      // A closing socket must not interrupt OAR's event subscription.
    }
  }
}
