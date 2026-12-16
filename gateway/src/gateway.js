import { randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { defaultRuntimes } from '@botiverse/oar';
import { AntigravityHistory } from './antigravity-history.js';
import { ClaudeHistory } from './claude-history.js';
import { CodexHistory } from './codex-history.js';
import { DshHistory } from './dsh-history.js';
import { getGitDiff, getGitStatus } from './git.js';
import { KimiHistory } from './kimi-history.js';
import { listKimiModels } from './kimi-web.js';
import { createSubscriptionQuotaReader, SUBSCRIPTION_AGENTS } from './subscription-quotas.js';
import { listWorkspace, readWorkspace, readWorkspaceDownload, writeWorkspace, WorkspaceError, WorkspaceUpload } from './workspace.js';

export const GATEWAY_VERSION = '0.1.0';
export const SUPPORTED_AGENTS = ['codex', 'kimi', 'claude', 'antigravity', 'dsh'];

const DEFAULT_AGENT = 'codex';
const AGENT_NAMES = {
  codex: 'Codex',
  kimi: 'Kimi Code',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  dsh: 'DSH',
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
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
  #clients = new Set();
  #sessions = new Map();
  #closed = false;
  #idleSweep = null;
  #sessionIdleMs = DEFAULT_SESSION_IDLE_MS;

  constructor({
    token,
    runtimes = defaultRuntimes,
    history,
    histories,
    version = GATEWAY_VERSION,
    sessionIdleMs,
    readQuotas = createSubscriptionQuotaReader(),
  } = {}) {
    if (typeof token !== 'string' || token === '') {
      throw new Error('A non-empty pairing token is required.');
    }
    this.token = token;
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
      (record) => !record.disposing && !record.running && !record.submitting && record.lastActivityAt < cutoff,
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
        try {
          await this.#handleMessage(client, data);
        } catch (error) {
          const publicError = operationError(error, 'internal_error', 'The gateway could not complete the request.');
          this.#send(client, {
            type: 'error',
            code: publicError.code,
            message: publicError.message,
          });
        }
      });
    });
    socket.on('close', () => this.#clients.delete(client));
    socket.on('error', () => this.#clients.delete(client));
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#idleSweep) {
      clearInterval(this.#idleSweep);
      this.#idleSweep = null;
    }
    this.#clients.clear();

    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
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

  async #handleMessage(client, data) {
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
      this.#send(client, { type: 'welcome', version: this.version, agents: SUPPORTED_AGENTS });
      return;
    }

    if (message.type === 'hello') {
      fail('already_authenticated', 'This connection is already authenticated.');
    }

    switch (message.type) {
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
      case 'session/history':
        await this.#sessionHistory(client, message);
        break;
      case 'session/create':
        await this.#createSession(client, message);
        break;
      case 'session/prompt':
        // The session guard is set synchronously before the first await.
        // Keep abort and sync available even while the adapter is blocked.
        void this.#prompt(client, message).catch((error) => {
          const detail = operationError(error, 'prompt_failed', 'The prompt could not be submitted.');
          const correlated = client.modern && detail.code === 'prompt_failed' && message.inputId;
          this.#send(client, {
            ...(correlated ? { type: 'session/prompt/result', sessionId: message.sessionId,
              inputId: message.inputId, accepted: false, status: 'rejected', running: false } : { type: 'error' }),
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
          : nativeKimi ? await listKimiModels(installation) : await runtime.listModels(installation);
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
    this.#send(client, { type: 'sessions/list/result', agent, sessions });
  }

  #configure(client, message) {
    if (message.protocol === 2) client.modern = true;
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
      ...(direct ? { direct } : {}),
      ...(message.protocol === 2 ? { protocol: 2 } : {}),
      subscriptionQuotas: true, subscriptionQuotaAgents: SUBSCRIPTION_AGENTS,
    });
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

  #syncSession(client, message) {
    const record = this.#session(message.sessionId);
    this.#send(client, {
      type: 'session/sync/result',
      sessionId: record.sessionId,
      agent: record.agent,
      cwd: record.cwd,
      nativeSessionId: record.nativeSessionId,
      model: record.model || undefined,
      running: record.running || record.submitting,
      pending: record.submitting,
      activeMessageId: record.activeMessageId || undefined,
      revision: record.revision,
      lastInputId: record.lastInputId,
      entries: record.entries,
    });
  }

  async #resolveDefaultModel(agent, runtime, installation) {
    if (agent !== 'antigravity' || typeof runtime.listModels !== 'function') return undefined;
    try {
      const result = await runtime.listModels(installation);
      if (result?.kind !== 'ok' || !Array.isArray(result.models)) return undefined;
      const enabled = result.models.filter((item) => item && typeof item.id === 'string' && !item.disabled);
      const preferred = enabled.find((item) => item.default === true) ?? enabled[0];
      return preferred?.id;
    } catch {
      return undefined;
    }
  }

  async #sessionHistory(client, message) {
    const agent = selectedAgent(message.agent, DEFAULT_AGENT);
    const nativeSessionId = optionalString(message.nativeSessionId, 'nativeSessionId');
    if (nativeSessionId === undefined) fail('invalid_request', 'nativeSessionId is required.');

    let entries;
    try {
      entries = await this.#history(agent).readThread(nativeSessionId);
    } catch (error) {
      throw operationError(error, 'session_history_failed', `The ${agentName(agent)} session history could not be read.`, agent);
    }
    this.#send(client, { type: 'session/history/result', agent, nativeSessionId, entries });
  }

  async #createSession(client, message) {
    const agent = selectedAgent(message.agent);
    const cwd = optionalString(message.cwd, 'cwd');
    if (cwd === undefined) fail('invalid_request', 'cwd is required.');
    const model = optionalString(message.model, 'model');
    const resume = optionalString(message.resume, 'resume');
    const runtime = this.#runtime(agent);
    const installation = await this.#availableInstallation(runtime, agent);

    if (typeof runtime.authStatus === 'function') {
      let auth;
      try {
        auth = await runtime.authStatus(installation);
      } catch {
        fail('authentication_unavailable', `${agentName(agent)} authentication status could not be read.`);
      }
      if (auth.kind === 'logged_out') {
        fail('authentication_required', `${agentName(agent)} authentication is required.`);
      }
    }

    const workspaceRoot = path.resolve(cwd);
    const effectiveModel = model ?? await this.#resolveDefaultModel(agent, runtime, installation);
    let session;
    try {
      session = await runtime.session(installation, {
        cwd: workspaceRoot,
        ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
        ...(resume === undefined ? {} : { resume }),
      });
    } catch (error) {
      if (agent === 'kimi' && resume !== undefined && /different directory/iu.test(error?.message ?? '')) {
        // Kimi can reject resume when its stored cwd differs from the requested cwd.
        // Continue the same conversation through a fresh native fork instead.
        const forked = await this.#history(agent).forkThread(resume, workspaceRoot);
        try {
          session = await runtime.session(installation, {
            cwd: workspaceRoot,
            ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
            resume: forked,
          });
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
          session = await runtime.session(installation, {
            cwd: workspaceRoot,
            ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
          });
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

    const record = {
      sessionId: randomUUID(),
      nativeSessionId: session.id,
      agent,
      cwd: workspaceRoot,
      model: effectiveModel ?? '',
      session,
      unsubscribe: undefined,
      disposing: false,
      running: false,
      submitting: false,
      upload: new WorkspaceUpload(),
      revision: 0,
      ended: 0,
      lastActivityAt: Date.now(),
      entries: [],
      activeAssistantIndex: -1,
      activeMessageId: '',
    };
    this.#sessions.set(record.sessionId, record);
    this.#send(client, {
      type: 'session/created',
      sessionId: record.sessionId,
      nativeSessionId: record.nativeSessionId,
      ...(record.model ? { model: record.model } : {}),
    });

    // events() replays existing records first, so subscribing after the create
    // response neither loses initial events nor reorders them before it.
    record.unsubscribe = session.events((event) => {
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
          record.entries.push({ role: 'assistant', text: event.text });
          if (record.entries.length > MAX_SYNC_ENTRIES) {
            record.entries.splice(0, record.entries.length - MAX_SYNC_ENTRIES);
          }
          record.activeAssistantIndex = record.entries.length - 1;
          record.activeMessageId = messageId;
        }
      } else if (event?.kind === 'turn_ended') {
        record.ended++;
        record.running = false;
        record.activeAssistantIndex = -1;
        record.activeMessageId = '';
      }
      this.#broadcast({ type: 'session/event', sessionId: record.sessionId, revision: record.revision, event });
    }, { coalesceText: { maxHoldMs: 50 } });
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
    const result = await readWorkspace(record.cwd, message.path, client.modern);
    this.#send(client, {
      type: 'workspace/read/result',
      sessionId: record.sessionId,
      ...result,
    });
  }

  async #workspaceWrite(client, message) {
    const record = this.#session(message.sessionId);
    const result = await writeWorkspace(record.cwd, message.path, message.base64);
    this.#send(client, {
      type: 'workspace/write/result',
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
      const result = await readWorkspaceDownload(record.cwd, message.path, offset, message.revision, limit);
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

    if (message.inputId && message.inputId === record.lastInputId) {
      this.#send(client, { type: 'session/prompt/result', sessionId: record.sessionId, inputId: message.inputId,
        accepted: true, status: 'accepted', running: record.running });
      return;
    }
    if (record.submitting || record.running) {
      this.#send(client, { type: 'session/prompt/result', sessionId: record.sessionId, inputId: message.inputId,
        accepted: false, status: 'rejected', running: true, code: 'busy' });
      return;
    }
    const before = record.ended;
    const question = { role: 'user', text: message.text };
    const submission = Symbol();
    record.submission = submission;
    record.submitting = true;
    record.activeAssistantIndex = -1;
    record.activeMessageId = '';
    record.entries.push(question);
    const rollback = () => {
      const index = record.entries.indexOf(question);
      if (index >= 0) record.entries.splice(index, 1);
    };
    let result;
    try {
      result = await record.session.prompt(message.text, {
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
      record.running = record.ended === before;
      record.lastInputId = message.inputId ?? result.request.body.inputId;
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
      status: result.kind,
      ...(result.kind === 'accepted' ? {} : { code: result.code, message: 'The prompt was rejected.' }),
    });
  }

  async #abort(client, message) {
    const record = this.#session(message.sessionId);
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

  #broadcast(message) {
    for (const client of this.#clients) {
      if (client.authenticated) this.#send(client, message);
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
