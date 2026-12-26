import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './persistence.mjs';
import { ReviewAgents } from './review-agents.mjs';
import { requireNote, textOf, scopeOf, makeAnchor, packetFor, visualContextFor, evaluateProposal, isSubtreeFresh, auditProposalWithRust } from './annotation-scope.mjs';

const timestamp = () => new Date().toISOString();
const finished = (n) => ['resolved', 'accepted', 'discarded'].includes(n.status);
const message = (author, text) => ({ author, text: textOf(text, 12000), at: timestamp() });
const actions = new Set(['list', 'read', 'claim', 'propose', 'reply', 'resolve', 'await']);
export class StudioAnnotations {
  constructor(studio, agents = new ReviewAgents(studio.projectDir, () => studio.url)) {
    this.studio = studio;
    this.agents = agents;
    this.path = join(studio.projectDir, 'studio-annotations.json');
    this.sessionId = studio.sessionId;
    this.current = null;
    this.queue = [];
    this.pickable = new Set();
    this.reviewWaiters = [];
    this.version = 0;
  }
  get data() {
    if (this.saved) return this.saved;
    const documentId = this.studio.store.doc.documentId;
    const data = existsSync(this.path)
      ? JSON.parse(readFileSync(this.path, 'utf8'))
      : { schemaVersion: 1, documentId, notes: [], binding: {}, constraints: '' };
    requireNote(
      data.schemaVersion === 1 && data.documentId === documentId && Array.isArray(data.notes),
      '批注与当前工程不匹配',
    );
    for (const n of data.notes) {
      if (n.status === 'running' || n.status === 'queued') {
        n.status = 'pending';
        n.error = '上次处理已中断，可重新提交';
      }
      if (n.proposal && this.studio.store.idempotencyMap.has('note-' + n.proposal.id)) {
        n.status = 'accepted';
        delete n.proposal;
      }
    }
    return (this.saved = data);
  }
  save() {
    this.live();
    writeJsonAtomic(this.path, this.data);
    this.studio.broadcastSse({ type: 'annotations', sessionId: this.sessionId, version: ++this.version });
  }
  live() {
    requireNote(!this.closed && this.sessionId === this.studio.sessionId, '工程已切换或关闭', 'E_PROJECT_SWITCHED');
  }
  close() {
    this.closed = true;
    this.current?.controller.abort();
    for (const w of this.reviewWaiters) {
      clearTimeout(w.timer);
      try { w.resolve({ ok: true, event: 'closed', notes: [] }); } catch {}
    }
    this.reviewWaiters = [];
    this.agents.close();
  }
  find(id) {
    const n = this.data.notes.find((n) => n.id === id);
    requireNote(n, '找不到批注', 'E_ANNOTATION_NOT_FOUND');
    return n;
  }
  /** Whole-doc mismatch check (strict). */
  docChanged(n) {
    const store = this.studio.store;
    return store.appliedRevision !== n.baseRevision || store.doc.contentHash !== n.contentHash;
  }
  /**
   * Subtree-lock freshness: if another page/unrelated sibling moved, the annotation is still
   * logically fresh when its targetHash is byte-identical.
   */
  stale(n) {
    if (!this.docChanged(n)) return false;
    return !isSubtreeFresh(this.studio, n);
  }
  autoRebaseIfUnchanged(n) {
    if (!this.docChanged(n)) return false;
    if (!n.targetHash || !isSubtreeFresh(this.studio, n)) return false;
    const store = this.studio.store;
    n.baseRevision = store.appliedRevision;
    n.contentHash = store.doc.contentHash;
    if (n.proposal) {
      try {
        const res = evaluateProposal(this.studio, n, n.proposal.commands);
        n.proposal = { ...n.proposal, hash: res.hash, total: res.diff.total };
      } catch {
        return false;
      }
    }
    return true;
  }
  fresh(n) {
    this.live();
    if (this.docChanged(n)) {
      requireNote(false, '原稿版本已变化，请核对目标后以最新稿重新生成', 'E_STALE_REVISION');
    }
  }
  get hostSession() {
    this.data.hostSession ??= { provider: 'codex', threadId: null, cwd: null, title: null, mode: 'runner' };
    return this.data.hostSession;
  }
  setHostSession(info = {}) {
    if (!info || typeof info !== 'object') return this.hostSession;
    const hs = this.hostSession;
    const previous = hs.threadId;
    const previousMode = hs.mode;
    if (typeof info.provider === 'string' && info.provider === 'codex') hs.provider = info.provider;
    if (typeof info.threadId === 'string') {
      const id = info.threadId.trim();
      requireNote(!id || /^[a-zA-Z0-9_-]{6,120}$/.test(id), '无效的 Codex 会话 ID');
      hs.threadId = id || null;
      if (!id) { hs.title = null; hs.cwd = null; }
    }
    if (typeof info.cwd === 'string' && info.cwd.trim()) hs.cwd = info.cwd.trim();
    if (typeof info.title === 'string' && info.title.trim()) hs.title = info.title.trim().slice(0, 120);
    if (['runner','same-session','fork'].includes(info.mode)) hs.mode = info.mode;
    if (!hs.threadId) hs.mode = 'runner';
    const binding = this.data.binding ??= {};
    // A host is never a candidate-runner resume target.
    if (binding.threadId === previous || binding.threadId === hs.threadId ||
        ((previous !== hs.threadId || previousMode !== hs.mode) && hs.mode === 'fork')) {
      delete binding.threadId; delete binding.forkFrom; delete binding.isolated;
    }
    if (hs.mode === 'fork' && hs.threadId && !binding.threadId) binding.forkFrom = hs.threadId;
    else if (previousMode === 'fork' && hs.mode !== 'fork') delete binding.forkFrom;
    this.save();
    return hs;
  }
  hasLiveWaiter() {
    return this.reviewWaiters.length > 0;
  }
  summary(n) {
    const { proposal, messages, targetHash, ...rest } = n;
    const docChanged = !finished(n) && this.docChanged(n);
    const targetFresh = docChanged ? isSubtreeFresh(this.studio, n) : true;
    return {
      ...rest,
      stale: docChanged && !targetFresh,
      docMoved: docChanged,
      autoRebaseable: docChanged && targetFresh,
      replies: messages.length,
      ...(proposal ? { proposalId: proposal.id, changes: proposal.total } : {}),
    };
  }
  get provider(){ return this.data.provider || 'codex'; }
  // Older projects keep their original Codex binding. Session IDs never cross providers.
  get binding(){
    if(this.provider==='codex')return this.data.binding;
    this.agents.describe(this.provider);
    this.data.profiles??={};
    return this.data.profiles[this.provider]??={};
  }
  list() {
    return {
      ok: true,
      sessionId: this.sessionId,
      version: this.version,
      binding: this.binding,
      hostSession: this.hostSession,
      liveHostConnected: this.hasLiveWaiter(),
      liveHostAgent: this.reviewWaiters[0]?.agent || null,
      daemonConnected: this.agents.codex.hasDaemon(),
      provider: this.provider,
      providers: this.agents.list(),
      constraints: this.data.constraints,
      notes: this.data.notes.map((n) => this.summary(n)),
      running: this.current?.id,
      progress: this.current?.progress,
      runningTrace: this.current?.trace || [],
      queue: this.queue,
    };
  }
  add(body) {
    const { doc } = this.studio.store;
    requireNote(
      body.baseRevision === doc.revision && body.contentHash === doc.contentHash,
      '选中后原稿已变化，请重新选择',
      'E_STALE_REVISION',
    );
    const explicitScope = ['selection', 'page', 'project'].includes(body.scopeMode) ? body.scopeMode : null;
    const hasNodes = Array.isArray(body.nodeIds) && body.nodeIds.length > 0;
    const scopeMode = explicitScope || (body.kind === 'chat' || !hasNodes ? 'page' : 'selection');
    let nodeIds = hasNodes ? body.nodeIds : [];
    if (!nodeIds.length) {
      const sourcePage = doc.pages.find((p) => p.id === body.pageId);
      const scenePage = this.studio.scene.pages.find((p) => p.id === body.pageId);
      requireNote(sourcePage && scenePage, '找不到目标画板', 'E_ANNOTATION_TARGET');
      const rootInScene = scenePage.nodes.find((n) => n.id === sourcePage.root.id || n.scopedId === `${body.pageId}/${sourcePage.root.id}`);
      const fallbackNode = scenePage.nodes.find((n) => n.visible !== false && !n.locked);
      const anchorNode = rootInScene || fallbackNode;
      requireNote(anchorNode, '无法定位画板锚点', 'E_ANNOTATION_TARGET');
      nodeIds = [anchorNode.scopedId || `${body.pageId}/${anchorNode.id}`];
    }
    const scope = scopeOf(this.studio, { pageId: body.pageId, nodeIds });
    const n = {
      id: 'ann_' + randomUUID(),
      number: this.data.notes.length + 1,
      pageId: body.pageId,
      scopeMode,
      targetHash: scope.signature,
      nodeIds: scope.entries.map((e) => e.scopedId),
      names: scope.entries.map((e) => e.node.name || e.node.text || e.id),
      baseRevision: doc.revision,
      contentHash: doc.contentHash,
      anchor: makeAnchor(scope, { ...body, kind: body.kind || (hasNodes ? 'pin' : 'chat') }),
      text: textOf(body.text),
      messages: [],
      createdAt: timestamp(),
      status: 'pending',
    };
    this.data.notes.unshift(n);
    this.save();
    return n;
  }
  propose(n, commands, reply, author) {
    this.fresh(n);
    const result = evaluateProposal(this.studio, n, commands);
    if (reply) n.messages.push(message(author, reply));
    n.proposal = { id: randomUUID(), commands, hash: result.hash, total: result.diff.total };
    n.status = 'review';
    delete n.error;
    delete n.agent;
    this.save();
    return { ok: true, note: this.summary(n), diff: result.diff, shifted: result.shifted, diagnostics: result.diagnostics };
  }
  preview(n) {
    this.fresh(n);
    requireNote(n.proposal, '尚无候选方案');
    const result = evaluateProposal(this.studio, n, n.proposal.commands);
    requireNote(result.hash === n.proposal.hash, '候选结果已变化，请重新生成', 'E_PROPOSAL_CHANGED');
    return result;
  }
  accept(n, proposalId) {
    requireNote(
      n.status === 'review' && n.proposal?.id === proposalId,
      '该候选已更新或已处理，请重新查看',
      'E_PROPOSAL_CHANGED',
    );
    const studio = this.studio,
      { request } = this.preview(n);
    const result = studio.persistence.commit(studio.store, (beforeCommit) =>
      studio.store.applyTransaction(
        {
          ...request,
          idempotencyKey: 'note-' + proposalId,
          label: '采纳批注 #' + n.number,
          source: 'annotation',
          clientId: 'human-web',
        },
        {
          beforeCommit: (record) => {
            requireNote(record.contentHash === n.proposal.hash, '实际修改与审阅的候选不同', 'E_PROPOSAL_CHANGED');
            beforeCommit(record);
          },
        },
      ),
    );
    requireNote(result.ok, result.message, result.code);
    studio.scene = result.scene;
    studio.runtimeSession = null;
    n.status = 'accepted';
    n.txId = result.txId;
    n.acceptedRevision = result.appliedRevision;
    delete n.proposal;
    studio.broadcastSse({ type: 'revision', ...studio.buildContextPayload() });
    this.save();
    return { ok: true, note: this.summary(n), appliedRevision: result.appliedRevision, txId: result.txId };
  }
  async read(n, image) {
    this.fresh(n);
    const scope = scopeOf(this.studio, n);
    const packet = packetFor(this.studio, n, scope);
    const visual = image ? await visualContextFor(this.studio, n, scope) : null;
    this.fresh(n);
    const mcpImages = visual?.images?.map((data) => ({ mimeType: 'image/png', data })) || [];
    return {
      ok: true,
      packet: { ...packet, constraints: this.data.constraints },
      ...(mcpImages.length ? { mcpImages } : {}),
    };
  }
  async handle(body, { browser = false } = {}) {
    this.live();
    const { action, id } = body;
    requireNote(browser || actions.has(action), '仅画布用户可进行此操作');
    if (action === 'await' && !browser) {
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 60000, 500), 120000);
      const agentName = body.agent || this.hostSession.title || 'Agent';
      // Immediately return any already-queued/dispatched pending notes if requested.
      const waitingNotes = this.data.notes.filter((n) => n.status === 'awaiting_host' || (body.includePending && n.status === 'pending' && !this.stale(n)));
      if (waitingNotes.length > 0) {
        const packets = [];
        const mcpImages = [];
        for (const n of waitingNotes) {
          this.autoRebaseIfUnchanged(n);
          n.agent = agentName;
          n.status = 'claimed';
          const { packet, mcpImages: imgs } = await this.read(n, body.includeImage !== false);
          packets.push(packet);
          if (imgs?.length) mcpImages.push(...imgs);
        }
        this.save();
        return { ok: true, event: 'annotations_submitted', notes: packets, ...(mcpImages.length ? { mcpImages } : {}) };
      }
      return new Promise((resolveWait) => {
        const waiter = {
          agent: agentName,
          pageId: body.pageId || null,
          includeImage: body.includeImage !== false,
          resolve: resolveWait,
          timer: setTimeout(() => {
            this.reviewWaiters = this.reviewWaiters.filter((w) => w !== waiter);
            this.studio.broadcastSse({
              type: 'annotations',
              sessionId: this.sessionId,
              version: ++this.version,
              liveHostConnected: this.hasLiveWaiter(),
              liveHostAgent: this.reviewWaiters[0]?.agent || null,
            });
            resolveWait({
              ok: true,
              event: 'timeout',
              pendingCount: this.data.notes.filter((n) => !finished(n) && n.status === 'pending').length,
            });
          }, timeoutMs),
        };
        this.reviewWaiters.push(waiter);
        this.studio.broadcastSse({
          type: 'annotations',
          sessionId: this.sessionId,
          version: ++this.version,
          liveHostConnected: true,
          liveHostAgent: agentName,
        });
      });
    }
    if (action === 'autoBind' && browser) {
      requireNote(!this.current && !this.queue.length,'请等待处理完成后再切换对话');
      const targetCwd = body.cwd || this.hostSession.cwd || this.studio.projectDir;
      try {
        const found = await this.agents.codex.findWorkspaceThread(targetCwd);
        if (found) {
          this.setHostSession({ provider: 'codex', threadId: found.id, cwd: found.cwd, title: found.name, mode: this.hostSession.mode || 'runner' });
          return { ok: true, bound: true, hostSession: this.hostSession, thread: found };
        }
        return { ok: true, bound: false, hostSession: this.hostSession };
      } catch (err) {
        return { ok: true, bound: false, error: err.message, hostSession: this.hostSession };
      }
    }
    if (action === 'hostSession' && browser) {
      requireNote(!this.current && !this.queue.length,'请等待处理完成后再切换对话');
      const hs = this.setHostSession(body.hostSession || body);
      return { ok: true, hostSession: hs, ...this.list() };
    }
    if (action === 'list') {
      if (browser) return this.list();
      return {
        ok: true,
        documentId: this.data.documentId,
        hostSession: this.hostSession,
        notes: this.data.notes.filter((n) => !finished(n)).map((n) => this.summary(n)),
        nextAction:
          'studio_operations({action:"annotations",note:{action:"read",id}}) 获取选区与截图。note.action="propose" 传 id、baseRevision、commands 和 message。用户在画布采纳。也可用 note.action="await" 挂起等待用户在浏览器点击发送批注（真·同会话接力）。',
      };
    }
    if(action==='provider'){
      requireNote(!this.current && !this.queue.length,'请等待处理完成，或先停止批注任务');
      this.agents.describe(body.provider);
      this.data.provider=body.provider;
      this.pickable.clear();
      this.models=[];
      this.save();
      return this.list();
    }
    const provider=this.provider;
    if(['settings','connect','threads','submit'].includes(action))
      requireNote((body.provider??'codex')===provider,'当前工具已切换，请确认后重新操作','E_REVIEW_PROVIDER_CHANGED');
    if (action === 'connect' || action === 'threads') {
      const status = await this.agents.inspect(provider, action === 'threads', String(body.search || '').slice(0, 100));
      this.live();
      requireNote(this.provider===provider,'工具已切换','E_REVIEW_PROVIDER_CHANGED');
      if (status.threads) this.pickable = new Set(status.threads.filter((t) => !t.busy).map((t) => t.id));
      if (status.models) this.models = status.models;
      return { ok: true, provider, ...status };
    }
    if (action === 'settings') {
      requireNote(!this.current && !this.queue.length, '请等待处理完成后再切换对话');
      const { model, effort, forkFrom } = body,agent=this.agents.describe(provider);
      const chosen = this.models?.find((m) => m.model === model);
      requireNote(!model || chosen || (agent.models==='custom' && typeof model==='string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,149}$/.test(model)), '请选择可用模型');
      requireNote(!effort || (chosen?.efforts || agent.efforts || []).includes(effort), '推理强度不可用');
      requireNote(!forkFrom || (agent.fork && this.pickable.has(forkFrom)), '请重新选择可用对话');
      const constraints = body.constraints?.trim() ? textOf(body.constraints) : '';
      const binding = this.binding;
      if (body.newThread || forkFrom) {delete binding.threadId;delete binding.forkFrom;delete binding.isolated;}
      if (body.newThread && provider==='codex') Object.assign(this.hostSession,{threadId:null,title:null,cwd:null,mode:'runner'});
      Object.assign(binding,{model:model||null,effort:effort||null,...(forkFrom?{forkFrom}:{})});
      this.data.constraints=constraints;
      this.save();
      return this.list();
    }
    if (action === 'create') return { ok: true, note: this.summary(this.add(body)) };
    if (action === 'submit') {
      const items = Array.isArray(body.ids) ? [...new Set(body.ids)].map((key) => this.find(key)) : [this.find(id)];
      requireNote(items.length > 0 && items.length <= 30, '请选择 1–30 条批注');
      for (const n of items) {
        this.autoRebaseIfUnchanged(n);
        this.fresh(n);
        requireNote(['pending', 'review', 'answered', 'failed', 'awaiting_host'].includes(n.status), '批注已处理或已被认领');
      }
      // Tier 1: Live MCP Review Relay — deliver straight into the active waiting Codex/Agent session!
      const delivery = body.delivery || 'runner';
      requireNote(['runner','live-relay','same-session'].includes(delivery),'未知批注投递模式');
      requireNote(delivery !== 'live-relay' || this.hasLiveWaiter(),'实时会话已断开，请重新选择投递');
      requireNote(delivery !== 'same-session' || (browser && provider==='codex' && this.hostSession.threadId && this.hostSession.mode==='same-session' && body.useSameSession!==false),'请明确选择已绑定的同一会话');
      if (delivery === 'live-relay' && this.hasLiveWaiter()) {
        const waiter = this.reviewWaiters.shift();
        clearTimeout(waiter.timer);
        const packets = [];
        const mcpImages = [];
        for (const n of items) {
          n.agent = waiter.agent;
          n.status = 'claimed';
          n.delivery = 'live-relay';
          delete n.error;
          const { packet, mcpImages: imgs } = await this.read(n, waiter.includeImage);
          packets.push(packet);
          if (imgs?.length) mcpImages.push(...imgs);
        }
        this.save();
        waiter.resolve({
          ok: true,
          event: 'annotations_submitted',
          delivery: 'live-relay',
          notes: packets,
          ...(mcpImages.length ? { mcpImages } : {}),
        });
        return this.list();
      }
      // Tier 2: True same-session dispatch via official codex app-server daemon or `codex queue --thread <T> --resume`
      if (delivery === 'same-session' && this.hostSession.threadId && provider === 'codex' && body.useSameSession !== false) {
        const idsText = items.map((n) => n.id).join('、');
        const prompt = [
          `[zee-rp Studio 同会话批注] 用户在画布 ${this.studio.url} 提交了 ${items.length} 条批注：`,
          `请调用 studio_operations({url:"${this.studio.url}",action:"annotations",note:{action:"read",id}}) 逐条读取 (${idsText}) 的结构锚点与 Rust 高清局部截图，然后用 note.action="propose" 提交候选修改供用户在画布审阅采纳。`,
        ].join('\n');
        try {
          const dispatched = await this.agents.codex.sameSessionDispatch({
            threadId: this.hostSession.threadId,
            message: prompt,
            resume: body.resume !== false,
          });
          for (const n of items) {
            n.status = 'claimed';
            n.agent = this.hostSession.title || 'Codex';
            n.delivery = dispatched.method;
            delete n.error;
          }
          this.save();
          return { ...this.list(), dispatched };
        } catch (err) {
          if (err.code==='E_REVIEW_DISPATCH_UNKNOWN') {
            for (const n of items) {
              n.status='claimed'; n.delivery='same-session-unknown';
              n.agent=this.hostSession.title || 'Codex'; n.error='投递结果不确定，先在原对话核对或手动取消认领';
            }
            this.save();
          }
          throw err; // Never retry in a different provider after a delivery may have happened.
        }
      }
      this.agents.ready(provider);
      for (const n of items) {
        n.status = 'queued';
        n.provider = provider;
        n.delivery = 'runner';
        delete n.error;
        this.queue.push(n.id);
      }
      this.save();
      void this.drain();
      return this.list();
    }
    const n = this.find(id);
    if (action === 'read') return this.read(n, body.includeImage !== false);
    if (action === 'detail') {
      const result = { ok: true, note: this.summary(n), scopeMode: n.scopeMode || 'selection', messages: n.messages };
      if (n.proposal && !this.stale(n)) {
        const preview = this.preview(n);
        const affectedPages = (preview.affectedPages || []).map(({ pageId, name }) => ({ pageId, name }));
        const targetPreview = body.previewPageId
          ? (preview.affectedPages || []).find((p) => p.pageId === body.previewPageId)?.page
          : null;
        Object.assign(result, {
          page: targetPreview || preview.page,
          previewPageId: targetPreview ? body.previewPageId : preview.page?.id || n.pageId,
          affectedPages,
          diff: preview.diff,
          affected: preview.affected,
          shifted: preview.shifted,
          diagnostics: preview.diagnostics,
          visualAudit: n.proposal.visualAudit || null,
        });
      }
      return result;
    }
    if (action === 'cancel' && browser) {
      this.queue = this.queue.filter((key) => key !== id);
      if (this.current?.id === id) this.current.controller.abort();
      if (['queued', 'running', 'claimed'].includes(n.status)) {
        n.status = n.proposal ? 'review' : 'pending';
        delete n.agent;
        this.save();
      }
      return this.list();
    }
    requireNote(!finished(n) && !['queued', 'running'].includes(n.status), '批注已处理或正在执行', 'E_ANNOTATION_BUSY');
    if (action === 'accept') return this.accept(n, body.proposalId);
    if (n.agent && !browser) requireNote(body.agent === n.agent, '批注已被其他 Agent 认领', 'E_ANNOTATION_BUSY');
    if (action === 'rebase') {
      this.fresh(body);
      requireNote(
        n.status === 'review' &&
          n.proposal?.id === body.proposalId &&
          n.targetHash &&
          scopeOf(this.studio, n).signature === n.targetHash,
        '所选内容或候选已变化，请根据最新稿重新生成',
        'E_PROPOSAL_CHANGED',
      );
      // Evaluate without touching the old candidate. Re-review is required even if the target is unchanged.
      const next = { ...n, baseRevision: body.baseRevision, contentHash: body.contentHash };
      const result = evaluateProposal(this.studio, next, n.proposal.commands);
      Object.assign(n, {
        baseRevision: next.baseRevision,
        contentHash: next.contentHash,
        proposal: { ...n.proposal, id: randomUUID(), hash: result.hash, total: result.diff.total },
      });
      delete n.error;
      this.save();
      return { ok: true, note: this.summary(n) };
    }
    if (action === 'propose') {
      requireNote(body.baseRevision === n.baseRevision, '请先读取当前批注版本', 'E_STALE_REVISION');
      return this.propose(n, body.commands, body.message, body.agent || 'MCP');
    }
    if (!browser && action !== 'resolve') this.fresh(n);
    if (action === 'claim') {
      n.agent = textOf(body.agent, 80);
      n.status = 'claimed';
    } else if (action === 'reply') {
      n.messages.push(message(browser ? '我' : body.agent || 'MCP', body.message));
      n.status = browser ? 'pending' : n.proposal ? 'review' : 'answered';
      delete n.agent;
    } else if (action === 'refresh') {
      this.fresh(body);
      n.targetHash = scopeOf(this.studio, n).signature;
      n.baseRevision = body.baseRevision;
      n.contentHash = body.contentHash;
      delete n.agent;
      delete n.error;
      delete n.proposal;
      n.status = 'pending';
    } else if (action === 'discard' || action === 'resolve') {
      requireNote(browser || !n.proposal, '候选稿等待用户审批');
      n.status = action === 'discard' ? 'discarded' : 'resolved';
      delete n.agent;
      delete n.proposal;
    } else requireNote(false, '未知批注操作');
    this.save();
    return { ok: true, note: this.summary(n) };
  }
  async drain() {
    if (this.current || this.closed || !this.queue.length) return;
    const id = this.queue.shift(),
      n = this.find(id),
      controller = new AbortController();
    const agent=this.agents.describe(n.provider);
    const job = (this.current = { id, controller, progress: agent.image?'读取全局上下文与双视角截图':'读取全局上下文与布局', trace: [] });
    let lastStreamEmit = 0;
    const emitStream = (force = false) => {
      if (signal.aborted || this.closed) return;
      const now = Date.now();
      if (!force && now - lastStreamEmit < 120) return;
      lastStreamEmit = now;
      this.studio.broadcastSse({
        type: 'annotation_stream',
        sessionId: this.sessionId,
        noteId: id,
        progress: job.progress,
        trace: job.trace,
      });
    };
    const pushEvent = (ev) => {
      if (!ev || ev.kind!=='tool') return;
      const txt = String(ev.text || '').trim();
      if (!txt && ev.kind !== 'tool') return;
      const last = job.trace.at(-1);
      if (last && last.kind === ev.kind && (ev.kind === 'thinking' || ev.kind === 'text')) {
        last.text = (last.text + ev.text).slice(-400);
      } else {
        job.trace.push({
          kind: ev.kind,
          ...(ev.toolName ? { toolName: ev.toolName } : {}),
          text: String(ev.text || ev.toolName || '').slice(0, 400),
          at: Date.now(),
        });
        if (job.trace.length > 40) job.trace.shift();
      }
      emitStream(ev.kind === 'tool');
    };
    const { signal } = controller;
    try {
      n.status = 'running';
      this.save();
      const { packet, mcpImages } = await this.read(n, agent.image);
      const images = (mcpImages || []).map((m) => m.data);
      signal.throwIfAborted();
      const binding=this.binding;
      // Pre-isolation project bindings may reference a user-controlled host conversation.
      if (!binding.isolated || (this.provider==='codex' && binding.threadId===this.hostSession.threadId)) {
        delete binding.threadId; delete binding.isolated;
      }
      const result = await this.agents.run(agent.id,{
        binding,
        packet,
        image: images[0],
        images,
        studioUrl: this.studio.url,
        signal,
        onEvent: pushEvent,
        progress: (text) => {
          if (!signal.aborted) {
            job.progress = text;
            emitStream(true);
          }
        },
        onBound: (threadId) => {
          this.live();
          signal.throwIfAborted();
          requireNote(this.provider!=='codex' || threadId!==this.hostSession.threadId,'隔离会话不能复用原对话');
          binding.threadId=threadId;
          binding.isolated=true;
          delete binding.forkFrom;
          this.save();
        },
      });
      signal.throwIfAborted();
      this.fresh(n);
      if (result.commands.length) {
        // Rust visual self-check loop: audit candidate & do up to 1 automatic repair pass if errors exist.
        let finalReply = result.reply;
        let finalCmds = result.commands;
        let auditSummary = null;
        try {
          const ev = evaluateProposal(this.studio, n, finalCmds);
          auditSummary = await auditProposalWithRust(this.studio, ev.page, n.nodeIds);
          if (auditSummary && auditSummary.errorCount > 0 && !signal.aborted) {
            job.progress = `Rust 视觉自检发现 ${auditSummary.errorCount} 个问题，自动修正中`;
            pushEvent({ kind: 'tool', toolName: 'rust_visual_audit', text: job.progress });
            emitStream(true);
            const repairPacket = {
              ...packet,
              previousProposal: finalCmds,
              instruction: `${packet.instruction}\n\n[Rust 视觉自检反馈] 上一版候选触发以下严重问题，请修正：\n${auditSummary.issues.map((i) => `- ${i.code} (${i.nodeId}): ${i.message}`).join('\n')}`,
            };
            const retry = await this.agents.run(agent.id, {
              binding,
              packet: repairPacket,
              image: images[0],
              images,
              studioUrl: this.studio.url,
              signal,
              onEvent: pushEvent,
              progress: (text) => {
                if (!signal.aborted) {
                  job.progress = text;
                  emitStream(true);
                }
              },
              onBound: () => {},
            });
            if (retry.commands.length && !signal.aborted) {
              finalCmds = retry.commands;
              finalReply = retry.reply;
              const ev2 = evaluateProposal(this.studio, n, finalCmds);
              auditSummary = await auditProposalWithRust(this.studio, ev2.page, n.nodeIds);
            }
          }
        } catch {
          // Keep original validation behavior in propose() below.
        }
        this.propose(n, finalCmds, finalReply, agent.name);
        if (auditSummary && n.proposal) {
          n.proposal.visualAudit = auditSummary;
          this.save();
        }
      } else {
        n.messages.push(message(agent.name, result.reply));
        n.status = n.proposal ? 'review' : 'answered';
      }
    } catch (err) {
      if (!signal.aborted && !this.closed) {
        n.status = n.proposal ? 'review' : 'failed';
        n.error = String(err.message).slice(0, 600);
      }
    } finally {
      this.current = null;
      if (!this.closed) {
        this.save();
        void this.drain();
      }
    }
  }
}
