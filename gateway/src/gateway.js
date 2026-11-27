import { randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { defaultRuntimes } from '@botiverse/oar';
import { AntigravityHistory } from './antigravity-history.js';
import { ClaudeHistory } from './claude-history.js';
import { CodexHistory } from './codex-history.js';
import { getGitDiff, getGitStatus } from './git.js';
import { KimiHistory } from './kimi-history.js';
import { listWorkspace, readWorkspace, writeWorkspace, WorkspaceError } from './workspace.js';

export const GATEWAY_VERSION = '0.1.0';
export const SUPPORTED_AGENTS = ['codex', 'kimi', 'claude', 'antigravity'];

const DEFAULT_AGENT = 'codex';
const AGENT_NAMES = { codex: 'Codex', kimi: 'Kimi', claude: 'Claude', antigravity: 'Antigravity' };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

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

  constructor({ token, runtimes = defaultRuntimes, history, histories, version = GATEWAY_VERSION } = {}) {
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
    };
    this.version = version;
  }

  handleConnection(socket) {
    if (this.#closed) {
      socket.close(1012, 'Gateway restarting');
      return;
    }

    const client = { socket, authenticated: false, queue: Promise.resolve() };
    this.#clients.add(client);

    socket.on('message', (data) => {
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
    this.#clients.clear();

    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.all(sessions.map(async (record) => {
      try {
        record.unsubscribe?.();
      } catch {
        // Continue with native disposal even if an observer already stopped.
      }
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
        await this.#listAgents(client);
        break;
      case 'sessions/list':
        await this.#listSessions(client, message);
        break;
      case 'sessions/active':
        this.#listActiveSessions(client);
        break;
      case 'session/history':
        await this.#sessionHistory(client, message);
        break;
      case 'session/create':
        await this.#createSession(client, message);
        break;
      case 'session/prompt':
        await this.#prompt(client, message);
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
        const result = await runtime.listModels(installation);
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
    const agents = await Promise.all(SUPPORTED_AGENTS.map((agent) => this.#probeAgent(agent)));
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

  #listActiveSessions(client) {
    const sessions = [...this.#sessions.values()]
      .filter((record) => !record.disposing)
      .map((record) => ({
        sessionId: record.sessionId,
        agent: record.agent,
        cwd: record.cwd,
        nativeSessionId: record.nativeSessionId,
      }));
    this.#send(client, { type: 'sessions/active/result', sessions });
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
    let session;
    try {
      session = await runtime.session(installation, {
        cwd: workspaceRoot,
        ...(model === undefined ? {} : { model }),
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
            ...(model === undefined ? {} : { model }),
            resume: forked,
          });
        } catch (forkError) {
          throw sessionCreateError(forkError, agent);
        }
      } else if (
        agent === 'antigravity'
        && resume !== undefined
        && /resumes it only there|session not found|not found/iu.test(error?.message ?? '')
      ) {
        // Antigravity IDE sessions on Windows report URI-encoded cwds that OAR's resume-cwd check
        // rejects, and IDE-owned sessions cannot be loaded by a separate ACP worker. Fall back to a
        // fresh Antigravity session in the same workspace while keeping the replayed history.
        try {
          session = await runtime.session(installation, {
            cwd: workspaceRoot,
            ...(model === undefined ? {} : { model }),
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
      session,
      unsubscribe: undefined,
      disposing: false,
    };
    this.#sessions.set(record.sessionId, record);
    this.#send(client, {
      type: 'session/created',
      sessionId: record.sessionId,
      nativeSessionId: record.nativeSessionId,
    });

    // events() replays existing records first, so subscribing after the create
    // response neither loses initial events nor reorders them before it.
    record.unsubscribe = session.events((event) => {
      this.#broadcast({ type: 'session/event', sessionId: record.sessionId, event });
    }, { coalesceText: { maxHoldMs: 50 } });
  }

  #session(sessionId) {
    const record = typeof sessionId === 'string' ? this.#sessions.get(sessionId) : undefined;
    if (record === undefined || record.disposing) {
      fail('invalid_session', 'Unknown or disposed session.');
    }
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
    const result = await readWorkspace(record.cwd, message.path);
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

    let result;
    try {
      result = await record.session.prompt(message.text, {
        ...(message.inputId === undefined ? {} : { inputId: message.inputId }),
      });
    } catch (error) {
      throw operationError(error, 'prompt_failed', 'The prompt could not be submitted.', record.agent);
    }

    this.#send(client, {
      type: 'session/prompt/result',
      sessionId: record.sessionId,
      inputId: result.request.body.inputId,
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
    this.#send(client, {
      type: 'session/abort/result',
      sessionId: record.sessionId,
      accepted: result.kind === 'accepted',
      status: result.kind,
      ...(result.kind === 'accepted' ? {} : { code: result.code, message: 'The abort was rejected.' }),
    });
  }

  async #dispose(client, message) {
    const record = this.#session(message.sessionId);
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
