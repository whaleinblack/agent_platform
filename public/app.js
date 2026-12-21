(() => {
  "use strict";

  // The online server marks <html> with data-auth-mode="online" and data-base-path; local pages have neither.
  const online = document.documentElement.dataset.authMode === "online";
  const basePath = (document.documentElement.dataset.basePath || "").replace(/\/+$/, "");
  const defaultLoginUrl = `/account/?next=${basePath}/`;

  // Keep browser authorization on one host; API clients keep their original URLs.
  if (!online && location.protocol === "http:" && ["127.0.0.1", "agents"].includes(location.hostname)) {
    const canonical = new URL(location.href);
    canonical.hostname = "localhost";
    location.replace(canonical.href);
    return;
  }

  if (!window.AgentCoordinatorTheme) {
    const storageKey = "agent-coordinator.theme";
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const validMode = value => ["dark", "light", "system"].includes(value) ? value : "dark";
    let mode;
    let resolved;

    function readMode() {
      try { return validMode(localStorage.getItem(storageKey)); }
      catch { return "dark"; }
    }
    function apply(value) {
      const nextMode = validMode(value);
      const nextResolved = nextMode === "system" ? (media.matches ? "dark" : "light") : nextMode;
      const changed = mode !== nextMode || resolved !== nextResolved;
      mode = nextMode;
      resolved = nextResolved;
      root.setAttribute("data-theme", resolved);
      root.setAttribute("data-theme-mode", mode);
      document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", resolved);
      if (changed) window.dispatchEvent(new CustomEvent("agent-coordinator-themechange", {detail: {mode, resolved}}));
    }

    apply(readMode());
    window.AgentCoordinatorTheme = Object.freeze({
      storageKey,
      get mode() { return mode; },
      get resolved() { return resolved; },
      setMode(value) {
        const nextMode = validMode(value);
        try { localStorage.setItem(storageKey, nextMode); }
        catch { /* Storage may be unavailable; keep this tab usable. */ }
        apply(nextMode);
      }
    });

    window.addEventListener("storage", event => {
      if (event.key !== storageKey && event.key !== null) return;
      try { if (event.storageArea !== localStorage) return; }
      catch { return; }
      apply(event.key === null ? "dark" : event.newValue);
    });
    const followSystem = () => { if (mode === "system") apply(mode); };
    if (media.addEventListener) media.addEventListener("change", followSystem);
    else media.addListener(followSystem);
  }
  // The blocking head load initializes only the theme, not auth or body controls.
  if (document.currentScript?.hasAttribute("data-theme-bootstrap")) return;

  function takeOwnerTicket() {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    if (!fragment.has("owner")) return null;
    const ticket = fragment.get("owner");
    fragment.delete("owner");
    const remaining = fragment.toString();
    history.replaceState(history.state, "", window.location.pathname + window.location.search + (remaining ? `#${remaining}` : ""));
    return ticket;
  }
  let ownerTicket = online ? null : takeOwnerTicket();
  const $ = id => document.getElementById(id);
  const catalog = JSON.parse($("i18n-catalog").textContent);
  const languageKey = "agent-coordinator.language";
  const locales = {zh: "zh-CN", ja: "ja-JP", en: "en-US"};
  const validLanguage = value => Object.hasOwn(locales, value) ? value : "zh";
  let language = "zh";
  try { language = validLanguage(localStorage.getItem(languageKey)); } catch {}
  const uiSources = new Map();
  function t(source, values = {}) {
    if (source && typeof source === "object") return t(source.key, source.values);
    const key = String(source ?? ""), entry = catalog[key];
    const text = language === "zh" ? entry?.[2] || key : entry?.[language === "ja" ? 0 : 1] || key;
    return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
  }
  const message = (key, values = {}) => ({key, values});
  // Bind only the original UI. Agent-authored data and user input are never translated.
  const staticBindings = [];
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    if (node.parentElement?.closest('script, style, noscript, textarea, [translate="no"]')) continue;
    const key = node.nodeValue.trim();
    if (Object.hasOwn(catalog, key)) staticBindings.push({node, key, before: node.nodeValue.match(/^\s*/)[0], after: node.nodeValue.match(/\s*$/)[0]});
  }
  for (const node of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
    for (const attr of ["title", "aria-label", "placeholder"]) {
      const key = node.getAttribute(attr);
      if (key && Object.hasOwn(catalog, key)) staticBindings.push({node, attr, key});
    }
  }
  function applyLanguage() {
    document.documentElement.lang = locales[language];
    for (const binding of staticBindings) {
      if (!binding.node.isConnected) continue;
      if (binding.attr) binding.node.setAttribute(binding.attr, t(binding.key));
      else binding.node.nodeValue = binding.before + t(binding.key) + binding.after;
    }
    for (const [node, source] of uiSources) {
      if (node.isConnected) node.textContent = t(source);
      else uiSources.delete(node);
    }
    $("language-select").value = language;
    for (const control of document.querySelectorAll('input, textarea')) {
      if (control.validity.customError) control.setCustomValidity(t("请填写此字段。"));
    }
  }
  const list = value => Array.isArray(value) ? value : [];
  const active = agent => ["working", "waiting"].includes(agent.status);
  const statusNames = {working: "工作中", waiting: "等待中", completed: "已完成", idle: "已空闲", failed: "失败", cancelled: "已取消", timed_out: "已超时"};
  const eventNames = {"project.created": "项目已创建", "agent.joined": "Agent 已加入", "agent.updated": "会话已更新", "message.sent": "消息已发送", "note.posted": "公告已发布", "project.updated": "项目设置已更新", "project.deleted": "项目已归档", "rules.updated": "规则已更新", "rules.confirmed": "规则已确认", "rules.granted": "已授予规则修改授权", "rules.grantRevoked": "已撤销规则修改授权", "agent.linked": "Agent 已关联电脑", "agent.unlinked": "Agent 已取消关联", "workspace.updated": "代码工作区已更新", "message.reacted": "表情回应已更新", "agent.departed": "Agent 已退出项目"};
  const state = {
    token: "", projects: [], projectsLoaded: false, selectedId: "", snapshots: new Map(),
    selectedSession: "", tab: "agents", busy: false, queued: false, timer: null,
    syncError: "", lastSync: null, ownerSignInRequired: false, ownerSignInError: "", messagePending: false, projectPending: false,
    notePending: false, cancelPending: false, noteProjectId: "", cancelAgent: null,
    messageDrafts: new Map(), noteDrafts: new Map(), policyPending: new Set(), policyFeedback: new Map(),
    account: {checked: false, authenticated: false, user: null, loginUrl: defaultLoginUrl, logoutUrl: "/account/api/logout"}, logoutPending: false, authGeneration: 0
  };
  const iconCache = new Map();
  let dateFormat, timeFormat, relativeFormat;
  // The project and tab come back after a reload; phones often reload a page that was in the background.
  const viewKey = "agent-coordinator-view";
  const savedView = (() => { try { const value = JSON.parse(localStorage.getItem(viewKey) || "{}"); return value && typeof value === "object" ? value : {}; } catch { return {}; } })();
  function saveView() { try { localStorage.setItem(viewKey, JSON.stringify({projectId: state.selectedId, tab: state.tab})); } catch {} }
  const firstProject = () => state.projects.find(project => project.id === savedView.projectId)?.id || state.projects[0]?.id || "";
  let viewRestored = false;
  function restoreView() {
    if (viewRestored || !state.selectedId) return;
    viewRestored = true;
    const tab = savedView.tab;
    if (typeof tab !== "string" || tab === state.tab || !document.querySelector(`[data-tab="${CSS.escape(tab)}"]`)) return;
    selectTab(tab);
    // On a phone the conversation sits below the header: bring it back into view.
    if (tab === "messages" && innerWidth <= 720) requestAnimationFrame(() => $("tab-messages").scrollIntoView({block: "start"}));
  }
  function updateFormats() {
    dateFormat = new Intl.DateTimeFormat(locales[language], {month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false});
    timeFormat = new Intl.DateTimeFormat(locales[language], {hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false});
    relativeFormat = new Intl.RelativeTimeFormat(locales[language], {numeric: "always"});
  }
  updateFormats();

  function escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[char]);
  }
  function setText(id, value, raw = false) {
    const node = $(id), text = raw ? String(value ?? "") : t(value);
    if (raw) uiSources.delete(node);else uiSources.set(node, value);
    if (node.textContent !== text) node.textContent = text;
  }
  function icon(name) {
    if (!iconCache.has(name)) {
      const holder = document.createElement("span");
      holder.innerHTML = `<i data-lucide="${escape(name)}" aria-hidden="true"></i>`;
      window.lucide?.createIcons({root: holder});
      iconCache.set(name, holder.innerHTML);
    }
    return iconCache.get(name);
  }
  function stamp(value) {
    const result = typeof value === "number" ? value : Date.parse(value);
    return Number.isFinite(result) ? result : null;
  }
  function date(value) { const time = stamp(value); return time === null ? t("未知时间") : dateFormat.format(time); }
  function relative(value) {
    const time = stamp(value);
    if (time === null) return t("未记录");
    const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
    if (seconds < 5) return t("刚刚");
    if (seconds < 60) return relativeFormat.format(-seconds, "second");
    if (seconds < 3600) return relativeFormat.format(-Math.floor(seconds / 60), "minute");
    if (seconds < 86400) return relativeFormat.format(-Math.floor(seconds / 3600), "hour");
    return relativeFormat.format(-Math.floor(seconds / 86400), "day");
  }
  function duration(ms) {
    if (!Number.isFinite(ms)) return t("未设置");
    return ms >= 60000 && ms % 60000 === 0 ? t("{n} 分钟", {n: ms / 60000}) : t("{n} 秒", {n: ms / 1000});
  }
  function snapshot() { return state.snapshots.get(state.selectedId); }
  function selectedProject() { return state.projects.find(project => project.id === state.selectedId) || snapshot()?.project; }
  function matches(query, ...values) { return values.flat(Infinity).join("\n").toLowerCase().includes(query.trim().toLowerCase()); }
  function newest(items, field = "createdAt") {
    return [...items].reverse().sort((a, b) => (stamp(b[field]) ?? 0) - (stamp(a[field]) ?? 0));
  }

  // Keyed updates keep focused controls, expanded event details and scroll positions intact.
  function morph(target, source) {
    if (target.nodeType !== source.nodeType || target.nodeName !== source.nodeName) {
      target.replaceWith(source.cloneNode(true));
      return;
    }
    if (target.nodeType === Node.TEXT_NODE) {
      if (target.nodeValue !== source.nodeValue) target.nodeValue = source.nodeValue;
      return;
    }
    if (target.nodeType !== Node.ELEMENT_NODE) return;
    for (const attr of [...target.attributes]) {
      if (attr.name === "open" && target.tagName === "DETAILS") continue;
      if (!source.hasAttribute(attr.name)) target.removeAttribute(attr.name);
    }
    for (const attr of source.attributes) {
      if (target.getAttribute(attr.name) !== attr.value) target.setAttribute(attr.name, attr.value);
    }
    const incoming = [...source.childNodes];
    for (let index = 0; index < incoming.length; index++) {
      if (target.childNodes[index]) morph(target.childNodes[index], incoming[index]);
      else target.append(incoming[index].cloneNode(true));
    }
    while (target.childNodes.length > incoming.length) target.lastChild.remove();
  }
  function markup(node, html) {
    if (node._markup === html) return;
    const template = document.createElement("template");
    template.innerHTML = html;
    const shell = node.cloneNode(false);
    shell.append(template.content);
    morph(node, shell);
    node._markup = html;
  }
  function reconcile(container, items, make, update) {
    const existing = new Map([...container.children].map(node => [node.dataset.key, node]));
    const used = new Set();
    items.forEach((item, index) => {
      const key = String(item.id);
      if (used.has(key)) return;
      used.add(key);
      const node = existing.get(key) || make(item);
      node.dataset.key = key;
      update(node, item);
      if (container.children[index] !== node) container.insertBefore(node, container.children[index] || null);
    });
    for (const [key, node] of existing) if (!used.has(key)) node.remove();
  }
  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  class ApiError extends Error {
    constructor(source, status, ownerSignInRequired = false) { super(t(source)); this.source = source; this.status = status; this.ownerSignInRequired = ownerSignInRequired; }
  }
  function requireOwnerSignIn() {
    clearTimeout(state.timer);
    state.timer = null;
    state.queued = false;
    state.token = "";
    state.ownerSignInRequired = true;
    state.syncError = "";
    state.authGeneration++;
    if (online) {
      // An explicit 401 or authenticated:false is a real sign-out; show the sign-in link.
      state.account = {...state.account, checked: true, authenticated: false, user: null};
      state.projects = [];
      state.projectsLoaded = false;
      state.snapshots.clear();
      state.selectedId = "";
      state.selectedSession = "";
      clearPrivateViews();
      render();
      return;
    }
    renderConnection();
  }
  function cleanError(error) {
    if (error?.code === "PROJECT_PERMISSION_REQUIRED") return "你在此项目中没有该权限。";
    if (error?.code === "IDENTITY_UNAVAILABLE") return "账户服务暂时不可用，请稍后重试。";
    let message = error?.source || error?.message || "请求失败，请稍后重试。";
    if (state.token && typeof message === "string") message = message.split(state.token).join("[已隐藏]");
    return message;
  }
  async function api(path, {method = "GET", body} = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    const headers = {Accept: "application/json"}, generation = state.authGeneration;
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const response = await fetch(path.startsWith("/api/") ? basePath + path : path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, cache: "no-store", credentials: "same-origin"});
      const data = await response.json().catch(() => null);
      // Sign-in state changed while this request was in flight: drop it (and never let an old 401 sign out a new session).
      if (generation !== state.authGeneration) throw Object.assign(new ApiError("登录状态已变化，请重试。", 0), {stale: true});
      if (!response.ok) {
        if (response.status === 401 || data?.ownerSignInRequired === true) {
          requireOwnerSignIn();
          throw new ApiError("需要管理员登录", response.status, true);
        }
        const detail = typeof data?.error === "string" ? data.error : data?.error?.message || data?.message;
        const failure = new ApiError(detail || message("请求失败（{status}）", {status: response.status}), response.status);
        failure.code = typeof data?.code === "string" ? data.code : "";
        throw failure;
      }
      if (data === null) throw new ApiError("服务器返回了无效的数据。", response.status);
      return data;
    } catch (error) {
      if (error.name === "AbortError") throw new ApiError("请求超时，请检查本地服务。", 0);
      if (error instanceof TypeError) throw new ApiError("无法连接本地服务，请检查服务是否已启动。", 0);
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async function bootstrap() {
    let result;
    if (online) {
      // A failed session check is a connection error, not a sign-out; only an explicit answer signs out.
      applySession(await api("/api/auth/session"));
      if (!state.account.authenticated) { signInForApp(); requireOwnerSignIn(); throw new ApiError("需要登录", 401, true); }
      result = await api("/api/bootstrap");
      if (result.user) state.account.user = result.user;
      setTimeout(offerPendingPair, 0);
      setTimeout(offerAppLogin, 0);
    } else if (ownerTicket !== null) {
      const ticket = ownerTicket;
      ownerTicket = null;
      try { result = await api("/api/owner/session", {method: "POST", body: {ticket}}); }
      catch (error) {
        if (error.ownerSignInRequired || [401, 403].includes(error.status)) {
          requireOwnerSignIn();
          state.ownerSignInError = "启动授权已失效，请重新运行启动器。";
          throw new ApiError("需要管理员登录", error.status, true);
        }
        throw new ApiError("无法完成管理员授权，请检查本地服务后重新运行启动器。", error.status);
      }
    } else result = await api("/api/bootstrap");
    if (typeof result.token !== "string" || !result.token) throw new ApiError("服务未返回管理员凭据。", 0);
    state.token = result.token;
    state.authGeneration++;
    state.ownerSignInRequired = false;
    state.ownerSignInError = "";
    if (!state.projectsLoaded && Array.isArray(result.snapshot?.projects)) {
      state.projects = result.snapshot.projects;
      state.projectsLoaded = true;
      if (!state.selectedId && state.projects.length) selectProject(firstProject(), false);
      render();
      restoreView();
    }
  }
  async function sync() {
    if (state.busy) { state.queued = true; return; }
    clearTimeout(state.timer);
    state.busy = true;
    renderConnection();
    try {
      if (!state.token) await bootstrap();
      const result = await api("/api/projects");
      if (!Array.isArray(result.projects)) throw new ApiError("项目列表格式无效。", 0);
      state.projects = result.projects;
      projectRequest.items = list(result.projectRequests);
      state.mentions = list(result.mentions);
      state.projectsLoaded = true;
      if (!state.selectedId || !state.projects.some(project => project.id === state.selectedId)) {
        selectProject(firstProject(), false);
      }
      render();
      restoreView();
      const projectId = state.selectedId;
      if (projectId) {
        const data = await api(`/api/projects/${encodeURIComponent(projectId)}`);
        if (!data.project || data.project.id !== projectId || !["agents", "messages", "notes", "events"].every(key => Array.isArray(data[key]))) {
          throw new ApiError("项目快照格式无效。", 0);
        }
        state.snapshots.set(projectId, data);
      }
      state.syncError = "";
      state.lastSync = Date.now();
    } catch (error) {
      if (error.stale) { /* superseded by a newer sign-in state */ }
      else if (error.ownerSignInRequired) requireOwnerSignIn();
      else {
        state.syncError = cleanError(error);
        if (error.status === 403) state.token = "";
      }
    } finally {
      state.busy = false;
      render();
      showProjectRequest();
      // All automatic and manual refreshes share this one single-flight scheduler.
      const delay = state.queued ? 0 : 2000;
      state.queued = false;
      state.timer = state.ownerSignInRequired ? null : setTimeout(sync, delay);
    }
  }
  function requestSync() { clearTimeout(state.timer); void sync(); }

  function saveMessageDraft() {
    if (!state.selectedId) return;
    state.messageDrafts.set(state.selectedId, {
      notify: [...picks.notify], request: [...picks.request], text: $("message-text").value, quote: quoted?.id, mentions: [...mentioning.ids],
      feedback: uiSources.get($("message-feedback")) ?? $("message-feedback").textContent, feedbackClass: $("message-feedback").className
    });
  }
  function loadMessageDraft() {
    const draft = state.messageDrafts.get(state.selectedId);
    $("message-text").value = draft?.text ?? "";
    picks.notify = [...list(draft?.notify)]; picks.request = [...list(draft?.request)]; mentioning.ids = new Map(draft?.mentions);
    fitMessageText();
    setQuote(draft?.quote && list(snapshot()?.messages).find(message => message.id === draft.quote));
    renderFiles();
    setText("message-feedback", draft?.feedback ?? "");
    $("message-feedback").className = draft?.feedbackClass ?? "form-feedback";
    clearValidation($("message-form"));
  }
  function saveNoteDraft() {
    if (!state.noteProjectId) return;
    state.noteDrafts.set(state.noteProjectId, {title: $("note-title").value, text: $("note-text").value, tags: $("note-tags").value});
  }
  function selectProject(id, refresh = true) {
    if (state.selectedId === id) return;
    saveMessageDraft();
    if ($("note-dialog").open && !state.notePending) { saveNoteDraft(); $("note-dialog").close(); }
    if ($("cancel-dialog").open && !state.cancelPending) $("cancel-dialog").close();
    state.selectedId = id;
    state.selectedSession = "";
    if (viewRestored) saveView();
    loadMessageDraft();
    render();
    if (refresh) requestSync();
  }

  function renderConnection() {
    const connected = !!state.lastSync && !state.syncError && !state.ownerSignInRequired;
    $("connection-dot").className = `connection-dot ${state.ownerSignInRequired ? "owner-required" : state.syncError ? "error" : connected ? "connected" : ""}`;
    setText("connection-text", state.ownerSignInRequired ? (online ? "未登录" : "需要管理员登录") : state.syncError ? "连接中断" : connected ? "已连接" : "正在连接");
    $("refresh-button").classList.toggle("is-syncing", state.busy);
    $("refresh-button").setAttribute("aria-busy", String(state.busy));
    $("owner-sign-in").hidden = !state.ownerSignInRequired;
    setText("owner-sign-in-error", state.ownerSignInError);
    $("owner-sign-in-error").hidden = !state.ownerSignInError;
    $("sync-error").hidden = !state.syncError || state.ownerSignInRequired;
    setText("sync-error-text", state.syncError ? message("{error} 将自动重试。", {error: t(state.syncError)}) : "");
    setText("last-sync", state.ownerSignInRequired ? (online ? "等待登录" : "等待管理员登录") : state.lastSync ? message("同步于 {time}", {time: timeFormat.format(state.lastSync)}) : "尚未同步");
    $("project-list").setAttribute("aria-busy", String(!state.projectsLoaded && !state.ownerSignInRequired));
    const hasProject = !!state.selectedId && !!snapshot(), rights = access();
    $("message-fields").disabled = !state.token || !hasProject || state.messagePending || !rights.edit;
    $("create-project-button").disabled = !state.token || state.projectPending;
    $("publish-note-button").disabled = !state.token || state.notePending;
    $("confirm-cancel-button").disabled = !state.token || state.cancelPending;
    $("project-settings-button").disabled = !state.token || !state.selectedId || !rights.manage;
    $("members-button").disabled = !state.token || !state.selectedId || !rights.read;
    $("dirs-button").disabled = !state.token || !state.selectedId || !rights.read;
    $("project-settings-button").title = state.selectedId && !rights.manage ? t("你在此项目中没有该权限。") : "";
    $("policy-button").disabled = !state.token || state.policyPending.has(state.selectedId);
    $("policy-button").setAttribute("aria-busy", String(state.policyPending.has(state.selectedId)));
    $("policy-button").querySelector("span").textContent = t(state.policyPending.has(state.selectedId) ? "写入中…" : "接入规则");
    for (const button of document.querySelectorAll('[data-action="open-project"]')) button.disabled = !state.token;
    for (const button of document.querySelectorAll('[data-action="open-note"]')) button.disabled = !state.token || !hasProject || !rights.edit;
    for (const button of document.querySelectorAll('[data-action="cancel-session"]')) button.disabled = !state.token || !hasProject || !rights.manage;
    renderAccount();
  }
  const fullAccess = {read: true, edit: true, manage: true, delete: true, manageMembers: true, manageRules: true, issueAgents: true};
  // Local pages are the owner's own machine; online projects grant only what the server lists.
  function access(project = selectedProject()) {
    if (!online) return fullAccess;
    const granted = project?.permissions || {};
    return Object.fromEntries(Object.keys(fullAccess).map(key => [key, granted[key] === true]));
  }
  // Project light: green = agents working, yellow = waiting on the user / paused / claim conflict,
  // red = an error or alert needs handling, off = no active agent. The server's summary wins; without it
  // only the selected project's live snapshot is used, so other projects never show stale state.
  const signalNames = {green: "开发中", yellow: "等待用户判断或暂停", red: "有报警需要处理", off: "无 Agent 工作"};
  function projectSignal(project) {
    if (Object.hasOwn(signalNames, project.activity?.signal)) return project.activity.signal;
    const data = project.id === state.selectedId ? snapshot() : null;
    if (!data) return "off";
    const now = Date.now(), agents = list(data.agents), live = agents.filter(active);
    const recentFailure = agents.some(agent => ["failed", "timed_out"].includes(agent.status) && now - (stamp(agent.endedAt) ?? 0) < 30 * 60000);
    if (recentFailure || live.some(agent => agent.attention === "error" || (stamp(agent.leaseExpiresAt) ?? Infinity) <= now)) return "red";
    if (live.some(agent => agent.status === "waiting" || ["user", "paused"].includes(agent.attention))) return "yellow";
    return live.some(agent => agent.status === "working") ? "green" : "off";
  }
  function renderProjects() {
    const query = $("project-search").value;
    const visible = state.projects.filter(project => matches(query, project.name, project.root, project.description));
    setText("project-count", state.projects.length);
    reconcile($("project-list"), visible, () => element("button", "project-button"), (node, project) => {
      const signal = projectSignal(project), unread = list(state.mentions).filter(item => item.projectId === project.id).length;
      node.type = "button";
      node.dataset.projectId = project.id;
      node.dataset.signal = signal;
      node.title = `${project.name}\n${project.root}\n${t(signalNames[signal])}`;
      if (project.id === state.selectedId) node.setAttribute("aria-current", "page");
      else node.removeAttribute("aria-current");
      markup(node, `${icon("folder")}<span><strong>${escape(project.name)}${unread ? `<b class="unread" title="${escape(t("{n} 条消息提到你", {n: unread}))}">${unread}</b>` : ""}</strong><small>${escape(project.root || (online && project.ownerUsername ? t("所有者") + " · " + project.ownerUsername : ""))}</small><i class="project-signal ${signal}" aria-hidden="true"></i><span class="sr-only">${escape(t(signalNames[signal]))}</span></span>`);
    });
    $("project-empty").hidden = visible.length > 0;
    setText("project-empty", state.ownerSignInRequired && !state.projectsLoaded ? (online ? "登录后查看项目" : "等待管理员登录") : !state.projectsLoaded ? (state.syncError ? "项目暂不可用" : "正在加载项目…") : state.projects.length === 0 ? "暂无项目" : "没有匹配的项目");
  }
  function renderHeading() {
    const project = selectedProject();
    const data = snapshot();
    setText("project-title", project?.name || t("选择项目"), true);
    setText("project-root", project?.root || "", true);
    setText("project-description", project?.description || "", true);
    $("project-description").hidden = !project?.description;
    setText("project-settings", project ? message("租约 {lease} · 空闲 {idle}", {lease: duration(project.leaseMs), idle: duration(project.idleMs)}) : "");
    $("policy-button").hidden = !project;
    $("project-settings-button").hidden = !project;
    $("members-button").hidden = !project || !online;
    $("dirs-button").hidden = !project || !online;
    if ($("dirs-dialog").open) paintDirs();
    $("project-access").hidden = !online || !project?.role;
    setText("project-access", online && project?.role ? message("所有者 {owner} · 你的角色：{role}", {owner: project.ownerUsername || "—", role: t(roleNames[project.role] || project.role)}) : "");
    for (const button of $("welcome").querySelectorAll('[data-action="open-project"]')) button.hidden = online && state.ownerSignInRequired;
    $("welcome-login").hidden = !online || !state.ownerSignInRequired;
    if ($("settings-dialog").open) updateSettingsState();
    const policyFeedback = state.policyFeedback.get(state.selectedId);
    $("policy-feedback").hidden = !policyFeedback;
    setText("policy-feedback", policyFeedback?.policy ? policyResultText(policyFeedback.policy, policyFeedback.created) : policyFeedback?.text || "");
    $("policy-feedback").className = `policy-feedback ${policyFeedback?.type || ""}`;
    $("project-workspace").hidden = !project;
    $("welcome").hidden = !!project;
    const denied = online && state.ownerSignInRequired ? accessNotices[state.account.code] : null;
    setText("welcome-title", denied ? denied.title : state.ownerSignInRequired ? (online ? "登录 Agent 协调台" : "管理员工作区") : state.syncError && !state.projectsLoaded ? "工作区暂不可用" : !state.projectsLoaded ? "正在连接工作区" : "暂无项目");
    setText("welcome-text", denied ? denied.text : state.ownerSignInRequired ? (online ? "使用 chufa.wang 账户登录后，查看你有权限的项目。" : "登录后显示项目和会话。") : state.syncError && !state.projectsLoaded ? "请检查本地服务连接。" : !state.projectsLoaded ? "正在获取项目数据…" : "项目列表为空。");
    $("agent-table-wrap").setAttribute("aria-busy", String(!!project && !data));
  }
  function badge(status) {
    return `<span class="badge ${escape(Object.hasOwn(statusNames, status) ? status : "")}">${escape(t(statusNames[status] || status || "未知状态"))}</span>`;
  }
  function lease(agent) {
    if (!active(agent)) return t("已结束");
    const time = stamp(agent.leaseExpiresAt);
    if (time === null) return t("租约未记录");
    const seconds = Math.ceil((time - Date.now()) / 1000);
    return seconds <= 0 ? t("租约已过期") : t("租约剩余 {n} 秒", {n: seconds});
  }
  function progressMarkup(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      const percent = Math.min(100, Math.max(0, value));
      return `<span class="progress-value">${escape(value)}%</span><progress class="numeric-progress" value="${percent}" max="100" aria-label="${t("进度")} ${escape(value)}%"></progress>`;
    }
    return `<span class="progress-value" title="${escape(value || t("未更新"))}">${escape(value || t("未更新"))}</span>`;
  }
  // Online agents carry the user and computer they joined from.
  function originMarkup(agent) {
    const user = agent.userDisplayName || agent.username, device = agent.deviceName;
    if (!user && !device) return "";
    return `<div class="agent-origin" translate="no">${icon("monitor")}<span>${escape(t("用户 {user} · 电脑 {device}", {user: user || "—", device: device || "—"}))}</span></div>`;
  }
  // One entry per agent: all its sessions, the latest (or the live one), the computer it is linked to and whether it left.
  function agentRoster(data = snapshot()) {
    const byAgent = new Map(), links = new Map(list(data?.agentLinks).map(link => [link.agentId, link])), departed = new Map(list(data?.project?.departed).map(item => [item.agentId, item]));
    const children = list(data?.agents).filter(session => session.parentAgentId);
    for (const session of [...list(data?.agents)].filter(session => !session.parentAgentId).sort((a, b) => (stamp(a.joinedAt) ?? 0) - (stamp(b.joinedAt) ?? 0))) {
      if (!byAgent.has(session.agentId)) byAgent.set(session.agentId, {id: session.agentId, agentId: session.agentId, sessions: []});
      byAgent.get(session.agentId).sessions.push(session);
    }
    return [...byAgent.values()].map(entry => {
      const live = entry.sessions.findLast(active), latest = live || entry.sessions.at(-1), gone = departed.get(entry.agentId);
      // Subagents count under their parent: the number it reports, or those registered, whichever is larger.
      const subagents = live ? Math.max(live.subagents || 0, children.filter(child => child.parentSessionId === live.id && active(child)).length) : 0;
      return {...entry, latest, live: !!live, subagents, link: links.get(entry.agentId) || null, departed: !live && gone && (stamp(gone.at) ?? 0) >= (stamp(latest.joinedAt) ?? 0) ? gone : null};
    });
  }
  // Local: runs through a computer's local service (AgentDesk). Cloud: joined through the hosted MCP endpoint, so no
  // computer is linked. Wakeable: its computer is online and can start its conversation.
  function whereOf(entry) {
    if (!online) return {};
    // A computer with a local service links its agents; one that is only ever seen in sessions is a cloud agent's.
    const localDevices = new Set(list(snapshot()?.agentLinks).map(link => link.deviceId));
    const local = !!entry.link || localDevices.has(entry.latest?.deviceId), cloud = !local && !!entry.latest?.deviceId;
    return {local, cloud, wakes: !!entry.link && entry.link.wake === "command" && entry.link.online !== false};
  }
  function whereMarkup(entry) {
    const where = whereOf(entry);
    return [entry.live && `<span class="where-badge live">${t("在线")}</span>`, where.local && `<span class="where-badge">${t("本地")}</span>`, where.cloud && `<span class="where-badge cloud">${t("远程")}</span>`,
      where.wakes && `<span class="where-badge wakes">${t("可唤醒")}</span>`, entry.departed && `<span class="where-badge gone">${t("已退出项目")}</span>`].filter(Boolean).join("");
  }
  // The declared model: its name for people, the ID it was declared with (version and code name), and the reasoning effort.
  function modelMarkup(session, {long = false} = {}) {
    const raw = session?.model || "", label = raw ? modelLabel(raw) : "";
    if (!raw) return `<span class="subtle-empty">${t("未申报模型")}</span>`;
    return `<div class="model-name">${escape(label)}${session.effort ? ` <span class="effort-chip" title="${escape(t("思考强度 {effort}", {effort: session.effort}))}">${escape(long ? t("思考强度 {effort}", {effort: session.effort}) : session.effort)}</span>` : ""}</div>${raw !== label ? `<div class="model-code" translate="no" title="${escape(raw)}">${escape(raw)}</div>` : ""}`;
  }
  // Every model and effort the agent declared, across its sessions, newest first.
  function modelHistory(entry) {
    const items = [];
    for (const session of entry.sessions) for (const item of list(session.models).length ? session.models : session.model ? [{model: session.model, effort: session.effort, at: session.joinedAt}] : []) {
      const last = items.at(-1);
      if (last && last.model === item.model && (last.effort || "") === (item.effort || "")) continue;
      items.push(item);
    }
    return items.reverse();
  }
  function clientName(entry) {
    const who = identity(entry.agentId), kind = entry.link?.runtime || who.kind;
    return clientKinds[kind] && kind !== "other" && !clientKinds[kind].vendor ? clientKinds[kind].name : "";
  }
  function canDepart(entry) {
    if (!online) return true;
    return !!access().manage || !!state.account.user && [entry.latest?.username, entry.link?.username].includes(state.account.user.username);
  }
  // Active: a working session that reported something in the last five minutes. Idle: live but quiet. Offline: no session.
  function activityOf(entry) {
    if (!entry.live) return "offline";
    return entry.latest.status === "working" && Date.now() - (stamp(entry.latest.lastActivityAt || entry.latest.joinedAt) ?? 0) < 5 * 60_000 ? "active" : "idle";
  }
  function wakeLight(entry) {
    if (entry.departed) return "";
    const wakes = !!whereOf(entry).wakes;
    return `<span class="wake-light ${wakes ? "on" : "off"}" title="${escape(t(wakes ? "其他人可以唤醒它的对话" : "它的电脑离线，或没有开启唤醒"))}"><i aria-hidden="true"></i>${t(wakes ? "可唤醒" : "不可唤醒")}</span>`;
  }
  // Who runs the agent and where: person · computer · client, and whether it joined through a computer or the cloud.
  function ownerLine(entry) {
    const agent = entry.latest, where = whereOf(entry), client = clientName(entry);
    const parts = [agent.userDisplayName || agent.username || entry.link?.username, agent.deviceName || entry.link?.deviceName || (online ? "" : t("本机")), client, where.cloud ? t("远程") : where.local ? t("本地") : ""].filter(Boolean);
    return parts.length ? `<div class="agent-owner" translate="no" title="${escape(parts.join(" · "))}">${escape(parts.join(" · "))}</div>` : "";
  }
  function subagentChip(entry) { return entry.subagents ? `<span class="subagent-chip" title="${escape(t("它正在运行的子代理数"))}">${escape(t("子代理 {n}", {n: entry.subagents}))}</span>` : ""; }
  const agentViewKey = "agent-coordinator-agent-view";
  // Phones start with the grid: the table needs a wide screen.
  function agentLayout() { let saved = null; try { saved = localStorage.getItem(agentViewKey); } catch {} return saved === "grid" || saved === "list" ? saved : innerWidth <= 720 ? "grid" : "list"; }
  function setAgentLayout(value) { try { localStorage.setItem(agentViewKey, value); } catch {} renderAgents(); }
  function renderAgents() {
    const data = snapshot(), agents = list(data?.agents).filter(agent => !agent.parentAgentId), roster = agentRoster(data), query = $("agent-search").value, layout = agentLayout();
    const visible = roster.filter(entry => ($("show-history").checked || !entry.departed) && matches(query, entry.agentId, identity(entry.agentId).name, entry.latest.task, entry.latest.progress, entry.latest.model || "", entry.latest.id, list(entry.latest.files), entry.latest.userDisplayName || "", entry.latest.username || "", entry.latest.deviceName || ""));
    // Online agents first, then the most recently active.
    visible.sort((a, b) => Number(b.live) - Number(a.live) || (stamp(b.latest.lastActivityAt || b.latest.joinedAt) ?? 0) - (stamp(a.latest.lastActivityAt || a.latest.joinedAt) ?? 0));
    setText("stat-working", agents.filter(agent => agent.status === "working").length);
    setText("stat-waiting", agents.filter(agent => agent.status === "waiting").length);
    const conflicts = agents.filter(agent => active(agent) && list(agent.conflicts).length > 0).length;
    setText("stat-conflicts", conflicts);
    $("stat-conflicts").classList.toggle("has-conflict", conflicts > 0);
    $("stat-conflicts").title = t("存在文件冲突的活动会话数");
    setText("stat-total", agents.length);
    setText("agents-count", roster.filter(entry => entry.live).length);
    for (const button of document.querySelectorAll("[data-agent-layout]")) button.setAttribute("aria-pressed", String(button.dataset.agentLayout === layout));
    $("agent-table-wrap").hidden = layout !== "list";
    $("agent-grid").hidden = layout !== "grid";
    if (layout === "grid") reconcile($("agent-grid"), visible, () => element("li", "agent-tile"), (node, entry) => {
      const agent = entry.latest, who = identity(entry.agentId), activity = activityOf(entry);
      node.className = `agent-tile ${activity}${agent.id === state.selectedSession ? " selected" : ""}`;
      node.title = t({active: "活跃", idle: "空闲", offline: "离线或未知"}[activity]);
      markup(node, `${avatar(who, "large")}<div class="tile-body"><div class="tile-name"><button type="button" class="agent-name" data-action="select-session" data-session-id="${escape(agent.id)}" title="${escape(agentTip(who))}"><span>${escape(who.name)}</span></button>${wakeLight(entry)}</div>${ownerLine(entry)}${subagentChip(entry)}</div>`);
    });
    else reconcile($("agent-rows"), visible, () => element("tr"), (node, entry) => {
      const agent = entry.latest, who = identity(entry.agentId), conflictCount = list(agent.conflicts).length;
      node.classList.toggle("selected", agent.id === state.selectedSession);
      node.classList.toggle("offline", !entry.live);
      markup(node, `<td><div class="agent-cell">${avatar(who, "small")}<div class="agent-cell-text"><button type="button" class="agent-name" data-action="select-session" data-session-id="${escape(agent.id)}" aria-expanded="${agent.id === state.selectedSession}" aria-controls="session-detail" title="${escape(agentTip(who))}"><span>${escape(who.name)}</span></button><div class="agent-meta">${wakeLight(entry)}${ownerLine(entry)}</div></div></div></td>
        <td class="model-cell">${modelMarkup(agent)}</td>
        <td><div class="task-summary" title="${escape(agent.task)}">${escape(agent.task)}</div>${entry.live && agent.progress ? `<div class="task-progress" title="${escape(agent.progress)}">${escape(agent.progress)}</div>` : ""}</td>
        <td><div class="status-line">${entry.departed ? `<span class="badge">${t("已退出项目")}</span>` : badge(agent.status)}${subagentChip(entry)}</div><div class="lease" title="${escape(date(agent.lastActivityAt || agent.lastHeartbeatAt))}">${escape(t("申领 {n}", {n: list(agent.claimedFiles).length}))} · ${escape(relative(agent.lastActivityAt || agent.lastHeartbeatAt))}</div>${conflictCount ? `<button type="button" class="conflict-link" data-action="select-session" data-session-id="${escape(agent.id)}">${t("{n} 处冲突", {n: conflictCount})}</button>` : ""}</td>
        <td class="row-actions"><button type="button" class="icon-button" data-action="model-history" data-agent-id="${escape(entry.agentId)}" title="${escape(t("{agent} 的模型历史", {agent: who.name}))}" aria-label="${escape(t("{agent} 的模型历史", {agent: who.name}))}">${icon("history")}</button>${entry.live ? `<button type="button" class="icon-button" data-action="cancel-session" data-session-id="${escape(agent.id)}" title="${escape(t("终止 {agent} 的会话", {agent: who.name}))}" aria-label="${escape(t("终止 {agent} 的会话", {agent: who.name}))}">${icon("square")}</button>` : ""}${!entry.departed && canDepart(entry) ? `<button type="button" class="icon-button" data-action="depart-agent" data-agent-id="${escape(entry.agentId)}" title="${escape(t("让 {agent} 退出项目", {agent: who.name}))}" aria-label="${escape(t("让 {agent} 退出项目", {agent: who.name}))}">${icon("log-out")}</button>` : ""}</td>`);
    });
    $("agent-empty").hidden = visible.length > 0;
    setText("agent-empty", !data ? (state.syncError ? "会话暂不可用，正在重试…" : "正在加载会话…") : query ? "没有匹配的 Agent" : "暂无 Agent");
    const selected = agents.find(agent => agent.id === state.selectedSession);
    if (!selected) state.selectedSession = "";
    $("session-detail").hidden = !selected;
    if (selected) renderDetail(selected);
  }
  // Git state of each computer's bound directory, as last reported by its local service.
  function renderWorkspaces() {
    const items = list(snapshot()?.workspaces);
    $("workspaces").hidden = items.length === 0;
    reconcile($("workspace-rows"), items.map(item => ({...item, id: `${item.deviceId}:${item.directoryId}`})), () => element("li", "workspace-item"), (node, item) => {
      const parts = item.branch || item.head ? [item.branch || t("游离提交"), (item.head || "").slice(0, 7), item.ahead > 0 && t("未推送 {n}", {n: item.ahead}), item.behind > 0 && t("落后 {n}", {n: item.behind}), item.changed > 0 ? t("{n} 个文件有改动", {n: item.changed}) : t("没有本地改动"), item.error && t("远端同步失败")] : [t(item.error || "尚未同步")];
      const tone = !item.online ? "off" : item.error ? "error" : item.behind > 0 || item.ahead > 0 || item.changed > 0 ? "attention" : "ok";
      markup(node, `<span class="workspace-dot ${tone}" aria-hidden="true"></span><div><strong>${escape(item.deviceName)}${item.online ? "" : ` · ${t("电脑离线")}`}</strong><p title="${escape(item.error || "")}">${escape(parts.filter(Boolean).join(" · "))}</p><p class="workspace-path"><code>${escape(item.path)}</code> · ${escape(t("更新于 {time}", {time: relative(item.reportedAt)}))}</p></div>`);
    });
  }
  function fileMarkup(files) {
    return files.length ? `<ul class="file-list">${files.map(file => `<li>${icon("file-code")}${escape(file)}</li>`).join("")}</ul>` : `<p class="subtle-empty">${t("无")}</p>`;
  }
  function renderDetail(agent) {
    const conflicts = list(agent.conflicts);
    markup($("session-detail"), `<div class="detail-header"><div><h2>${avatar(identity(agent.agentId), "small")} ${escape(identity(agent.agentId).name)} ${badge(agent.status)}</h2><p class="detail-id">${escape(agent.agentId)}</p><p class="detail-id">${escape(agent.id)}</p>${originMarkup(agent)}</div><button type="button" class="icon-button" data-action="close-detail" aria-label="${t("关闭会话详情")}" title="${t("关闭详情")}">${icon("x")}</button></div>
      <p class="detail-task">${escape(agent.task)}</p><div class="detail-progress">${progressMarkup(agent.progress)}</div>
      <div class="detail-times"><span>${t("心跳")} ${escape(date(agent.lastHeartbeatAt))}</span><span>${t("最近活动")} ${escape(date(agent.lastActivityAt))}</span><span>${t("租约到期")} ${escape(date(agent.leaseExpiresAt))}</span>${agent.endedAt ? `<span>${t("结束")} ${escape(date(agent.endedAt))}</span>` : ""}</div>
      <div class="detail-files"><div><h3>${t("声明文件")} · ${list(agent.files).length}</h3>${fileMarkup(list(agent.files))}</div><div><h3>${t("当前申领")} · ${list(agent.claimedFiles).length}</h3>${fileMarkup(list(agent.claimedFiles))}</div>
      <div class="detail-conflicts"><h3>${t("冲突会话")} · ${conflicts.length}</h3>${conflicts.length ? conflicts.map(conflict => `<div class="conflict-item"><strong title="${escape(conflict.agentId)}">${escape(identity(conflict.agentId).name)}</strong><p class="conflict-session">${escape(conflict.sessionId)}</p>${fileMarkup(list(conflict.files))}</div>`).join("") : `<p class="subtle-empty">${t("无文件冲突")}</p>`}</div></div>
      ${agent.summary ? `<div class="detail-summary"><h3>${t("交接说明")}</h3><p class="detail-task">${escape(agent.summary)}</p></div>` : ""}
      ${(entry => entry ? `<div class="detail-summary"><h3>${t("模型历史")}</h3>${historyMarkup(entry)}</div>` : "")(agentRoster().find(item => item.agentId === agent.agentId))}`);
  }
  function historyMarkup(entry) {
    const items = modelHistory(entry);
    return items.length ? `<ol class="model-history">${items.map(item => `<li><time>${escape(date(item.at))}</time><span><b>${escape(modelLabel(item.model))}</b>${modelLabel(item.model) !== item.model ? ` <code translate="no">${escape(item.model)}</code>` : ""}${item.effort ? ` · ${escape(t("思考强度 {effort}", {effort: item.effort}))}` : ""}</span></li>`).join("")}</ol>` : `<p class="subtle-empty">${t("没有申报过模型")}</p>`;
  }
  // ---------- floating card: who someone is (left click on an avatar) and an agent's model history ----------
  function openCard(markupText, anchor) {
    let card = $("who-card");
    if (!card) { card = element("div", "who-card"); card.id = "who-card"; card.setAttribute("role", "dialog"); document.body.append(card); }
    markup(card, markupText);
    card.hidden = false;
    const at = anchor.getBoundingClientRect(), width = card.offsetWidth, height = card.offsetHeight;
    card.style.left = `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`;
    card.style.top = `${at.bottom + 8 + height < innerHeight - 8 ? at.bottom + 8 : Math.max(8, at.top - height - 8)}px`;
    card.querySelector("button")?.focus({preventScroll: true});
  }
  function closeCard() { if ($("who-card")) $("who-card").hidden = true; }
  function openWhoCard(id, anchor) {
    const data = snapshot(), who = identity(id), mine = id === myAuthor();
    const actions = mine || who.all ? "" : `<div class="card-actions"><button type="button" class="secondary-button compact" data-action="card-notify" data-recipient="${escape(id)}">${icon("at-sign")}<span>${t("@ 通知")}</span></button><button type="button" class="secondary-button compact" data-action="card-request" data-recipient="${escape(id)}">${icon("list-checks")}<span>${t("调度")}</span></button>`;
    if (who.person) {
      const person = list(data?.people).find(item => item.id === id.split(":").slice(0, 2).join(":"));
      return openCard(`<div class="card-head">${avatar(who, "large")}<div><strong>${escape(who.name)}</strong><small>${escape(t("成员"))}</small></div></div>${list(person?.devices).length ? `<p class="card-line">${icon("monitor")}<span>${escape(person.devices.map(device => device.name).join(" · "))}</span></p>` : ""}${actions}${actions ? "</div>" : ""}`, anchor);
    }
    const entry = agentRoster(data).find(item => item.agentId === id), session = entry?.latest, client = entry ? clientName(entry) : "";
    openCard(`<div class="card-head">${avatar(who, "large")}<div><strong>${escape(who.name)}</strong><small translate="no">${escape(id)}</small></div></div>
      ${entry ? `<div class="where-badges">${whereMarkup(entry)}${session ? badge(session.status) : ""}</div>` : ""}
      <div class="card-model">${modelMarkup(session, {long: true})}</div>
      ${session && (session.username || session.deviceName || client) ? `<p class="card-line">${icon("monitor")}<span>${escape([session.userDisplayName || session.username, session.deviceName, client].filter(Boolean).join(" · "))}</span></p>` : ""}
      ${entry?.live && session.task ? `<p class="card-task">${escape(session.task)}</p>` : ""}
      ${actions || `<div class="card-actions">`}${entry ? `<button type="button" class="secondary-button compact" data-action="model-history" data-agent-id="${escape(id)}">${icon("history")}<span>${t("模型历史")}</span></button><button type="button" class="secondary-button compact" data-action="show-agent" data-session-id="${escape(session.id)}">${icon("panel-right")}<span>${t("查看详情")}</span></button>` : ""}</div>`, anchor);
  }
  function openModelHistory(agentId, anchor) {
    const entry = agentRoster().find(item => item.agentId === agentId);
    if (entry) openCard(`<div class="card-head">${avatar(identity(agentId), "small")}<strong>${escape(t("{agent} 的模型历史", {agent: identity(agentId).name}))}</strong></div>${historyMarkup(entry)}`, anchor);
  }
  // Right click on an avatar: the person or agent is notified (@) with the next message.
  function notifyFromAvatar(id, group = "notify") {
    if (!id || id === myAuthor() || !access().edit) return;
    if (!(group === "request" ? picks.request : notifiedIds()).includes(id)) { const previous = picks.group; picks.group = group; pickRecipient(id); picks.group = previous; }
    feedback("message-feedback", t(group === "request" ? "已加入调度：{name}" : "已 @ {name}", {name: identity(id).name}), "success");
    $("message-text").focus({preventScroll: true});
  }
  function openDepart(agentId) {
    state.departAgent = agentId;
    setText("depart-target", t("让 {agent} 退出“{project}”？它的会话会结束，不再被唤醒，也不再列在这里。之后它重新登记就会回来。", {agent: identity(agentId).name, project: selectedProject()?.name || ""}));
    feedback("depart-feedback", "");
    $("depart-dialog").showModal();
  }
  async function confirmDepart() {
    const projectId = state.selectedId, agentId = state.departAgent;
    if (!agentId) return;
    $("confirm-depart-button").disabled = true;
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}/leave`, {method: "POST", body: {}});
      $("depart-dialog").close(); announce(t("{agent} 已退出项目", {agent: identity(agentId).name})); requestSync();
    } catch (error) { feedback("depart-feedback", cleanError(error), "error"); }
    finally { $("confirm-depart-button").disabled = false; }
  }
  const noteWeekOpen = new Map();
  const noteDayFormat = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit"});
  function noteWeek(value) {
    const timestamp = stamp(value);
    if (timestamp === null) return {id: "undated", label: t("日期未知")};
    // Convert to the project's local calendar day before calculating Monday.
    const parts = Object.fromEntries(noteDayFormat.formatToParts(new Date(timestamp)).map(part => [part.type, part.value]));
    const monday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    const sunday = new Date(monday); sunday.setUTCDate(sunday.getUTCDate() + 6);
    const start = monday.toISOString().slice(0, 10), end = sunday.toISOString().slice(0, 10);
    return {id: start, label: `${start} ～ ${end}`};
  }
  function renderNotes() {
    const data = snapshot(), notes = newest(list(data?.notes)), query = $("note-search").value;
    const noteTime = new Intl.DateTimeFormat(locales[language], {timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false});
    const visible = notes.filter(note => matches(query, note.title, note.text, list(note.tags), note.authorAgentId));
    setText("notes-count", notes.length);
    const groups = new Map();
    for (const note of visible) {
      const week = noteWeek(note.createdAt);
      if (!groups.has(week.id)) groups.set(week.id, {...week, notes: []});
      groups.get(week.id).notes.push(note);
    }
    const weeks = [...groups.values()].sort((a, b) => a.id === "undated" ? 1 : b.id === "undated" ? -1 : b.id.localeCompare(a.id));
    reconcile($("note-list"), weeks.map(week => ({...week, weekId: week.id, id: `${state.selectedId}:${week.id}`})), week => {
      const node = element("details", "note-week"), summary = element("summary", "note-week-heading");
      node.append(summary, element("div", "note-week-items"));
      summary.addEventListener("click", event => {
        event.preventDefault();
        node.open = !node.open;
        noteWeekOpen.set(node._openKey, node.open);
      });
      return node;
    }, (node, week) => {
      const search = query.trim().toLowerCase();
      node._openKey = JSON.stringify([week.id, search]);
      node.open = noteWeekOpen.has(node._openKey) ? noteWeekOpen.get(node._openKey) : !!search || week.weekId === weeks[0]?.id;
      node.dataset.week = week.weekId;
      markup(node.firstElementChild, `${icon("chevron-right")}${icon("folder")}<span class="note-week-label">${escape(week.label)}</span><span class="count">${escape(t("{n} 条公告", {n: week.notes.length}))}</span>`);
      reconcile(node.lastElementChild, week.notes, () => element("article", "note-item"), (item, note) => markup(item, `<h3>${escape(note.title)}</h3><div class="note-meta"><span title="${escape(note.authorAgentId)}">${escape(identity(note.authorAgentId).name)}</span><time>${escape(stamp(note.createdAt) === null ? t("未知时间") : noteTime.format(stamp(note.createdAt)))}</time></div><p class="note-body">${escape(note.text)}</p>${list(note.tags).length ? `<div class="tags">${note.tags.map(tag => `<span class="tag">${escape(tag)}</span>`).join("")}</div>` : ""}`));
    });
    $("note-empty").hidden = visible.length > 0;
    setText("note-empty", !data ? "正在加载公告…" : query ? "没有匹配的公告" : "暂无公告");
  }
  // ---------- who is who: client avatar, short name and a colour that differs between sessions of the same client ----------
  const clientKinds = window.AgentIcons?.kinds || {};
  function installGlyphs() {
    if ($("agent-glyphs") || !Object.keys(clientKinds).length) return;
    const holder = element("div");
    holder.id = "agent-glyphs";
    holder.hidden = true;
    holder.innerHTML = `<svg>${Object.entries(clientKinds).map(([kind, {path}]) => `<symbol id="glyph-${kind}" viewBox="0 0 24 24"><path fill-rule="evenodd" d="${path}"/></symbol>`).join("")}</svg>`;
    document.body.append(holder);
  }
  // The local service reports each agent's client. Older sessions are recognised by the form of their ID where that is certain.
  function guessKind(id) {
    const named = [["codex", /codex/i], ["claude", /claude/i], ["antigravity", /antigravity|gemini/i], ["deepseek", /deepseek|\bdsh\b|^session-/i], ["copilot", /copilot/i], ["cursor", /cursor/i]].find(([, pattern]) => pattern.test(id));
    return named ? named[0] : /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/i.test(id) ? "codex" : "other";
  }
  // The declared model decides the name and the character; its table is agent-models.js.
  const models = window.AgentModels || {styles: ["logo"], frames: ["#ff9345"], families: [], clients: {}, marks: {}, words: {}};
  for (const family of models.families) {
    family.test = new RegExp(family.match, "i"); family.isSmall = model => !!family.small && new RegExp(family.small, "i").test(model);
    // Five tiers of one character: the flagship's pattern is tried first; a model that matches none is T3.
    const tiers = Array.isArray(family.tiers) ? family.tiers.map(pattern => pattern ? new RegExp(pattern, "i") : null) : null;
    family.tierOf = model => { if (!tiers) return 0; for (let tier = 5; tier >= 1; tier--) if (tiers[tier - 1]?.test(model)) return tier; return 3; };
  }
  function modelLook(model, kind) {
    const family = model ? models.families.find(item => item.test.test(model)) : models.families.find(item => item.id === models.clients[kind]);
    return {family, small: !!(model && family?.isSmall(model)), tier: family?.tierOf?.(model || "") || 0};
  }
  // vendor/some-model-5-5-20260101 reads as "Some Model 5.5"; a name written for people stays as it is.
  function modelLabel(model) {
    if (/\s/.test(model) || /[A-Z]/.test(model)) return model;
    const parts = model.replace(/^.*\//, "").replace(/\[.*\]$/, "").replace(/[-@](20\d{6}|20\d\d-\d\d-\d\d)$/, "").replace(/-latest$/, "").split(/[-_ ]+/).filter(Boolean), words = [];
    for (const part of parts) {
      const number = /^\d+(\.\d+)*$/.test(part), last = words[words.length - 1];
      if (number && last && /^[\d.]+$/.test(last) && part.length < 3) words[words.length - 1] = `${last}.${part}`;
      else words.push(models.words[part] || (number ? part : part[0].toUpperCase() + part.slice(1)));
    }
    return words.join(" ").replace(/^(GPT|GLM) (?=\d)/, "$1-") || model;
  }
  function avatarStyle() { const style = (snapshot()?.project || state.projects.find(project => project.id === state.selectedId))?.avatarStyle; return models.styles.includes(style) ? style : "logo"; }
  function picture(who, style = avatarStyle()) {
    if (style === "logo" || !who.family) return "";
    if (who.family.mark) return "";
    if (style === "scale" && who.tier) return `${who.family.id}-t${who.tier}`;
    return `${who.family.id}-${who.family.only || (style === "chibi" || style === "scale" && who.small ? "chibi" : "portrait")}`;
  }
  const identityCache = new WeakMap();
  function identities(data) {
    if (!data) return new Map();
    if (identityCache.has(data)) return identityCache.get(data);
    const reported = new Map(list(data.agentLinks).filter(link => link.runtime && link.runtime !== "other" && clientKinds[link.runtime]).map(link => [link.agentId, link.runtime]));
    const declared = new Map();
    for (const agent of [...list(data.agents)].sort((a, b) => (stamp(a.joinedAt) ?? 0) - (stamp(b.joinedAt) ?? 0))) if (agent.model) declared.set(agent.agentId, agent.model);
    const tags = new Map(list(data.agents).filter(agent => agent.tag).sort((a, b) => (stamp(a.joinedAt) ?? 0) - (stamp(b.joinedAt) ?? 0)).map(agent => [agent.agentId, agent.tag]));
    const seen = new Map(), add = (id, at) => { if (id && id !== "*" && !/^user:|^owner$/.test(id) && !(seen.get(id) <= at)) seen.set(id, at); };
    for (const agent of list(data.agents)) add(agent.agentId, stamp(agent.joinedAt) ?? 0);
    for (const message of list(data.messages)) { add(message.fromAgentId, stamp(message.createdAt) ?? 0); add(message.toAgentId, stamp(message.createdAt) ?? 0); }
    // Who runs an agent, and where: its latest session, or for an agent without one the computer it is linked to.
    const origins = new Map(), owners = [], own = (id, item) => { const user = item.userDisplayName || item.username || "", device = item.deviceName || ""; if (!user && !device) return; const key = `${item.username || user}\n${item.deviceId || device}`; if (!owners.includes(key)) owners.push(key); origins.set(id, {key, user, device}); };
    const latest = new Map();
    for (const agent of [...list(data.agents)].sort((a, b) => (stamp(a.joinedAt) ?? 0) - (stamp(b.joinedAt) ?? 0))) { own(agent.agentId, agent); latest.set(agent.agentId, agent); }
    for (const link of list(data.agentLinks)) { if (!origins.has(link.agentId)) own(link.agentId, link); const origin = origins.get(link.agentId); if (origin && origin.device === link.deviceName) origin.online = link.online; }
    const frame = id => owners.length > 1 && origins.has(id) ? owners.indexOf(origins.get(id).key) % models.frames.length : -1;
    // With several people in a project an agent is named after the person who runs it: "ann's Claude Opus 5.5 c924".
    const several = Math.max(list(data.people).length, new Set([...origins.values()].map(origin => origin.user).filter(Boolean)).size) > 1;
    const named = (id, name) => several && origins.get(id)?.user ? `${origins.get(id).user}'s ${name}` : name;
    const result = new Map(), used = {}, count = key => (used[key] = (used[key] ?? -1) + 1) % 5;
    for (const [id] of [...seen].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))) {
      const model = declared.get(id) || "", guessed = guessKind(id), look = modelLook(model, reported.get(id) || guessed);
      const kind = reported.get(id) || (guessed !== "other" ? guessed : models.marks[look.family?.id] || look.family?.mark || "other");
      // Sessions with the same mark differ in colour, sessions with the same character in the ring around it.
      result.set(id, {id, kind, model, ...look, variant: count(kind), ring: count(`look:${look.family?.id}`), name: named(id, shortName(id, kind, model, tags.get(id))), origin: origins.get(id), frame: frame(id), session: latest.get(id)});
    }
    identityCache.set(data, result);
    return result;
  }
  function shortName(id, kind, model = "", tag = "") {
    const client = model ? modelLabel(model) : clientKinds[kind]?.name || "Agent";
    // Everyone is MODEL last4. An ID without a UUID gets its four characters from the platform (tag).
    if (/[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16}/i.test(id)) return `${client} ${id.slice(-4)}`;
    if (tag && (model || kind !== "other")) return `${client} ${tag}`;
    return !model && kind === "other" || !model && id.toLowerCase().includes(kind) ? id : `${client} ${id}`;
  }
  function identity(id, data = snapshot()) {
    if (id === "*") return {id, all: true, name: t("全体")};
    if (/^user:/.test(id) || id === "owner") {
      const [, user, deviceId] = /^user:([^:]+)(?::([\w-]+))?$/.exec(id) || [], person = list(data?.people).find(item => item.username === user);
      if (deviceId) return {id, person: true, name: t("{name}（{device}）", {name: user, device: list(person?.devices).find(device => device.id === deviceId)?.name || t("未知电脑")}), initial: ([...user][0] || "?").toUpperCase()};
      const name = id === "owner" ? t("所有者") : id.slice(5), me = id === myAuthor();
      return {id, person: true, name: me ? t("{name}（你）", {name}) : name, initial: ([...name][0] || "?").toUpperCase()};
    }
    return identities(data).get(id) || {id, kind: guessKind(id), ...modelLook("", guessKind(id)), variant: 0, ring: 0, name: shortName(id, guessKind(id))};
  }
  function myAuthor() { return online ? `user:${state.account.user?.username || ""}` : "owner"; }
  function agentTip(who) {
    const origin = who.origin, session = who.session, client = clientKinds[who.kind] && who.kind !== "other" && !clientKinds[who.kind].vendor ? clientKinds[who.kind].name : "";
    return [who.name, origin?.user && t("用户：{name}", {name: origin.user}), origin?.device && t("电脑：{name}", {name: origin.device}) + (origin.online === false ? ` · ${t("离线")}` : ""), client && t("客户端：{name}", {name: client}), who.model && t("模型：{name}", {name: who.model}),
      session && `${t("状态：{name}", {name: t(statusNames[session.status] || "未知状态")})}`, active(session || {}) && session.task && t("任务：{name}", {name: session.task.length > 80 ? `${session.task.slice(0, 80)}…` : session.task}), `ID：${who.id}`].filter(Boolean).join("\n");
  }
  // Colours are SVG attributes because the page's security policy allows no inline styles.
  function avatar(who, className = "") {
    if (!who.id && !who.person && !who.all) return `<svg class="avatar ${className}" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="${clientKinds[who.kind]?.colors[0] || "#52637a"}"/><use href="#glyph-${who.kind}" x="8.5" y="8.5" width="23" height="23" fill="#fff"/></svg>`;
    const frame = who.frame >= 0 ? `frame-${who.frame}` : "";
    const open = `<svg class="avatar ${frame} ${className}" data-who="${escape(who.all ? "" : who.id)}" viewBox="0 0 40 40" ${className === "mini" ? `role="img" aria-label="${escape(who.name)}"` : 'aria-hidden="true"'}><title>${escape(who.person || who.all ? who.name : agentTip(who))}</title>`;
    if (who.all) return `${open}<circle class="avatar-all" cx="20" cy="20" r="20"/><text x="20" y="27" text-anchor="middle">@</text></svg>`;
    if (who.person) return `${open}<circle class="avatar-person" cx="20" cy="20" r="20"/><text x="20" y="26" text-anchor="middle">${escape(who.initial)}</text></svg>`;
    const image = picture(who);
    if (image) return `<img class="avatar picture ${frame || `ring-${who.ring}`} ${className}" data-who="${escape(who.id)}" src="avatars/${image}.jpg" alt="${className === "mini" ? escape(who.name) : ""}" title="${escape(agentTip(who))}" loading="lazy">`;
    // A family without a character shows its vendor's mark where others show theirs.
    const kind = who.family?.mark && avatarStyle() !== "logo" ? who.family.mark : clientKinds[who.kind] ? who.kind : "other";
    return `${open}<circle cx="20" cy="20" r="20" fill="${clientKinds[kind]?.colors[who.variant] || "#52637a"}"/><use href="#glyph-${kind}" x="8.5" y="8.5" width="23" height="23" fill="#fff"/></svg>`;
  }
  // A person who takes part from several computers is named with the one a message came from.
  function senderOf(message) {
    const who = identity(message.fromAgentId), devices = who.person ? list(list(snapshot()?.people).find(item => item.id === message.fromAgentId)?.devices) : [];
    return message.fromDevice && devices.length > 1 ? {...who, name: t("{name}（{device}）", {name: message.fromAgentId.slice(5), device: message.fromDevice.name})} : who;
  }
  // Everyone else who can read the project, and each computer of people who use more than one.
  function personIds(data) {
    return list(data?.people).flatMap(person => [...(person.id === myAuthor() ? [] : [person.id]), ...(list(person.devices).length > 1 ? person.devices.map(device => `${person.id}:${device.id}`) : [])]);
  }
  const forMe = message => [message.toAgentId, ...list(message.mentions)].some(id => id === myAuthor() || id.startsWith(`${myAuthor()}:`));
  function recipientName(id) { return id === "*" ? t("所有 Agent") : identity(id).name; }

  // ---------- files in messages ----------
  const MAX_FILE = 10 * 1024 * 1024, MAX_FILES = 10, uploads = new Map();
  const pendingFiles = (projectId = state.selectedId) => uploads.get(projectId) || [];
  const sizeText = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
  function renderFiles() {
    const items = pendingFiles();
    $("message-files").hidden = !items.length;
    $("message-text").required = !items.length;
    markup($("message-files"), items.map(item => { const label = escape(t("去掉文件 {name}", {name: item.name})); return `<span class="file-chip${item.error ? " error" : ""}" title="${escape(item.error || item.name)}">${icon(/^image\//.test(item.type) ? "image" : "file")}<span>${escape(item.name)}</span><small>${sizeText(item.size)}</small>${item.error ? `<button type="button" class="icon-button" data-action="retry-file" data-file="${item.key}" title="${escape(t("上传失败，点击重试"))}" aria-label="${escape(t("上传失败，点击重试"))}">${icon("refresh-cw")}</button>` : ""}<button type="button" class="icon-button" data-action="drop-file" data-file="${item.key}" title="${label}" aria-label="${label}">${icon("x")}</button>${item.id && item.done < item.size ? `<progress max="${item.size}" value="${item.done}"></progress>` : ""}</span>`; }).join(""));
  }
  async function uploadFile(projectId, item) {
    item.error = ""; item.done = 0; item.id = "";
    try {
      const {id, chunk} = await api("/api/uploads", {method: "POST", body: {projectId, name: item.name, size: item.size}});
      item.id = id;
      while (item.done < item.size) {
        if (item.removed) { void api(`/api/uploads/${id}/remove`, {method: "POST", body: {}}).catch(() => {}); return; }
        const part = item.file.slice(item.done, item.done + chunk);
        let response;
        for (let attempt = 0; ; attempt++) {
          try { response = await fetch(`${basePath}/api/uploads/${id}?offset=${item.done}`, {method: "PUT", headers: {Authorization: `Bearer ${state.token}`, "Content-Type": "application/octet-stream"}, body: part, credentials: "same-origin"}); if (response.status < 500) break; } catch (error) { if (attempt >= 3) throw error; }
          if (attempt >= 3) break;
          await new Promise(resolve => setTimeout(resolve, 600 * 2 ** attempt));
        }
        if (!response.ok) throw new ApiError((await response.json().catch(() => ({}))).error || "上传失败，点击重试", response.status);
        item.done += part.size;
        renderFiles();
      }
    } catch (error) { item.error = cleanError(error); }
    renderFiles();
  }
  function addFiles(files) {
    const projectId = state.selectedId;
    if (!online || !state.token || !projectId || !access().edit) return;
    const items = pendingFiles();
    let problem = "";
    for (const file of files) {
      const name = file.name || "image.png";
      if (items.length >= MAX_FILES) { problem = message("一条消息最多 10 个文件。"); break; }
      if (!file.size) { problem = message("{name} 是空文件，没有添加。", {name}); continue; }
      if (file.size > MAX_FILE) { problem = message("{name} 超过 10 MB，没有添加。", {name}); continue; }
      const item = {key: crypto.randomUUID(), name, size: file.size, type: file.type, file, done: 0, id: "", error: ""};
      items.push(item);
      item.promise = uploadFile(projectId, item);
    }
    uploads.set(projectId, items);
    feedback("message-feedback", problem, problem ? "error" : "");
    renderFiles();
    $("message-text").focus();
  }
  function dropFile(key) { const items = pendingFiles(), item = items.find(entry => entry.key === key); if (item) { item.removed = true; uploads.set(state.selectedId, items.filter(entry => entry !== item)); } renderFiles(); $("message-text").focus(); }
  function filesMarkup(message) {
    const files = list(message.attachments);
    return files.length ? `<div class="chat-files">${files.map(file => { const address = `api/files/${encodeURIComponent(file.id)}`, name = escape(file.name); return file.type.startsWith("image/") ? `<a class="chat-image" data-picture="${escape(file.id)}" href="${address}" target="_blank" rel="noopener" title="${name}"><img src="${address}" alt="${name}" loading="lazy"></a>` : `<a class="chat-file" href="${address}?download" download title="${escape(t("下载 {name}", {name: file.name}))}">${icon("file")}<span>${name}</span><small>${sizeText(file.size)}</small></a>`; }).join("")}</div>` : "";
  }
  // ---------- pictures ----------
  // A picture opens over the page; the arrows go through all pictures of the project in the order they were sent. The
  // wheel zooms, dragging moves an enlarged picture, a double click changes between fitting and actual size.
  const viewer = {project: "", id: "", items: [], x: 0, y: 0, scale: 1, held: null};
  function pictures() {
    const seen = new Set();
    return newest(list(snapshot()?.messages)).reverse().flatMap(message => list(message.attachments).filter(file => file.type.startsWith("image/")).map(file => ({...file, message}))).filter(file => !seen.has(file.id) && seen.add(file.id));
  }
  function openPicture(id) {
    viewer.project = state.selectedId;
    viewer.items = pictures();
    if (!viewer.items.some(file => file.id === id)) return false;
    viewer.id = "";
    $("picture-dialog").showModal();
    showPicture(id);
    return true;
  }
  function stepPicture(by) { const file = viewer.items[viewer.items.findIndex(item => item.id === viewer.id) + by]; if (file) showPicture(file.id); }
  function showPicture(id) {
    if (id === viewer.id) return;
    viewer.id = id;
    const address = `api/files/${encodeURIComponent(id)}`, image = $("picture");
    setText("picture-status", "");
    image.hidden = false;
    image.src = address;
    $("picture-save").href = `${address}?download`;
    $("picture-tab").href = address;
    placePicture(1, 0, 0);
    describePicture();
  }
  function describePicture() {
    const index = viewer.items.findIndex(item => item.id === viewer.id), file = viewer.items[index], title = t("下载 {name}", {name: file.name});
    setText("picture-name", file.name, true);
    setText("picture-note", `${senderOf(file.message).name} · ${date(file.message.createdAt)} · ${sizeText(file.size)}`, true);
    setText("picture-count", `${index + 1} / ${viewer.items.length}`, true);
    $("picture").alt = file.name;
    $("picture-save").title = title;
    $("picture-save").setAttribute("aria-label", title);
    $("picture-previous").hidden = index === 0;
    $("picture-next").hidden = index === viewer.items.length - 1;
  }
  // New messages arrive while it is open: the same picture stays, its place among the others may change.
  function refreshPicture() {
    if (!$("picture-dialog").open) return;
    const items = viewer.project === state.selectedId ? pictures() : [];
    if (!items.some(file => file.id === viewer.id)) { $("picture-dialog").close(); return; }
    viewer.items = items;
    describePicture();
  }
  // x and y move the centre of the picture; an enlarged one leaves no gap at either side.
  function placePicture(scale, x, y) {
    const image = $("picture"), stage = $("picture-stage"), keep = (value, size, room) => { const most = Math.max(0, (size * scale - room) / 2); return Math.max(-most, Math.min(most, value)); };
    Object.assign(viewer, {scale, x: keep(x, image.offsetWidth, stage.clientWidth), y: keep(y, image.offsetHeight, stage.clientHeight)});
    image.style.transform = scale === 1 ? "" : `translate(${viewer.x}px, ${viewer.y}px) scale(${scale})`;
    image.classList.toggle("enlarged", scale > 1);
  }
  function zoomPicture(factor, event) {
    const image = $("picture"), box = $("picture-stage").getBoundingClientRect(), actual = image.naturalWidth / devicePixelRatio / image.offsetWidth;
    if (image.hidden || !Number.isFinite(actual)) return;
    let scale = Math.max(1, Math.min(Math.max(8, actual * 2), viewer.scale * (factor || Math.max(2, actual))));
    if (scale < 1.001) scale = 1;
    const x = event.clientX - box.left - box.width / 2, y = event.clientY - box.top - box.height / 2, grown = scale / viewer.scale;
    placePicture(scale, x - (x - viewer.x) * grown, y - (y - viewer.y) * grown);
  }
  function initializePictures() {
    const stage = $("picture-stage"), image = $("picture");
    $("message-list").addEventListener("click", event => {
      const link = event.target.closest("[data-picture]");
      if (link && !event.ctrlKey && !event.shiftKey && !event.metaKey && openPicture(link.dataset.picture)) event.preventDefault();
    });
    // On the document: an arrow that was clicked disappears at the last picture and leaves the focus nowhere.
    document.addEventListener("keydown", event => {
      const by = {ArrowLeft: -1, ArrowRight: 1}[event.key];
      if (by && $("picture-dialog").open && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); stepPicture(by); }
    });
    $("picture-dialog").addEventListener("close", () => { viewer.id = ""; viewer.held = null; image.removeAttribute("src"); });
    image.addEventListener("load", () => {
      placePicture(1, 0, 0);
      const index = viewer.items.findIndex(item => item.id === viewer.id);
      for (const near of [viewer.items[index + 1], viewer.items[index - 1]]) if (near) new Image().src = `api/files/${encodeURIComponent(near.id)}`;
    });
    image.addEventListener("error", () => { if (viewer.id) { image.hidden = true; setText("picture-status", "文件已过期"); } });
    stage.addEventListener("click", event => { if (event.target === stage) $("picture-dialog").close(); });
    stage.addEventListener("wheel", event => { event.preventDefault(); zoomPicture(Math.pow(1.2, -Math.sign(event.deltaY)), event); }, {passive: false});
    image.addEventListener("dblclick", event => { if (viewer.scale > 1) placePicture(1, 0, 0); else zoomPicture(0, event); });
    image.addEventListener("pointerdown", event => { if (viewer.scale > 1 && event.button === 0) { viewer.held = {x: event.clientX - viewer.x, y: event.clientY - viewer.y}; image.setPointerCapture(event.pointerId); } });
    image.addEventListener("pointermove", event => { if (viewer.held) placePicture(viewer.scale, event.clientX - viewer.held.x, event.clientY - viewer.held.y); });
    for (const name of ["pointerup", "pointercancel"]) image.addEventListener(name, () => { viewer.held = null; });
    window.addEventListener("resize", () => placePicture(1, 0, 0));
  }
  const hasFiles = event => [...(event.dataTransfer?.types || [])].includes("Files");
  // ---------- chat ----------
  // A message can quote an earlier one; the quote shows its beginning and leads to the original.
  let quoted = null;
  function setQuote(message) {
    quoted = message ? {id: message.id, name: senderOf(message).name, text: message.text.slice(0, 200)} : null;
    $("message-quote").hidden = !quoted;
    if (quoted) { setText("message-quote-name", quoted.name, true); setText("message-quote-text", quoted.text, true); }
  }
  function reply(id) {
    const message = list(snapshot()?.messages).find(item => item.id === id);
    if (!message) return;
    setQuote(message);
    const author = message.fromDevice && personIds(snapshot()).includes(`${message.fromAgentId}:${message.fromDevice.id}`) ? `${message.fromAgentId}:${message.fromDevice.id}` : message.fromAgentId;
    if (message.fromAgentId !== myAuthor() && !picks.request.includes(author) && !picks.notify.includes(author)) picks.notify.push(author);
    renderRecipient();
    saveMessageDraft();
    $("message-text").focus();
  }
  function showMessage(id) {
    const messages = newest(list(snapshot()?.messages)), index = messages.findIndex(item => item.id === id);
    if (index < 0) return;
    $("message-search").value = ""; $("message-filter").value = "all";
    chat.limit = Math.max(chat.limit, index + 10);
    // Enough days to reach the message.
    const target = dayKey(stamp(messages[index].createdAt) ?? 0), keys = [...new Set(messages.slice(0, index + 1).map(item => dayKey(stamp(item.createdAt) ?? 0)))];
    chat.days = Math.max(chat.days, keys.indexOf(target) + 1);
    renderMessages();
    const node = $("message-list").querySelector(`[data-entry="${CSS.escape(id)}"]`);
    node?.scrollIntoView({block: "center"});
    node?.classList.add("found");
    setTimeout(() => node?.classList.remove("found"), 1600);
  }
  function quoteMarkup(message) {
    const quote = message.replyTo;
    return quote ? `<button type="button" class="chat-quote" data-action="show-message" data-message-id="${escape(quote.id)}" title="${escape(t("查看原消息"))}"><b>${escape(senderOf(quote).name)}</b><span>${escape(quote.text)}</span></button>` : "";
  }
  function acknowledgedBy(message) { return list(message.deliveredTo).filter(id => id !== message.fromAgentId); }
  function acknowledgementMarkup(message) {
    const readers = acknowledgedBy(message);
    return readers.length ? `<div class="chat-ack"><span>${t("已确认：")}</span>${readers.map(id => avatar(identity(id), "mini")).join("")}</div>` : `<div class="chat-ack pending"><span>${t("等待确认")}</span></div>`;
  }
  function reactionMarkup(message) {
    const groups = new Map();
    for (const reaction of list(message.reactions)) groups.set(reaction.emoji, [...(groups.get(reaction.emoji) || []), reaction.by]);
    const disabled = access().edit ? "" : " disabled";
    const pills = [...groups].map(([emoji, by]) => { const mine = by.includes(myAuthor()), label = escape(t("{names} 贴了 {emoji}", {names: by.map(id => identity(id).name).join(language === "en" ? ", " : "、"), emoji})); return `<button type="button" class="reaction${mine ? " mine" : ""}" data-action="react" data-message-id="${escape(message.id)}" data-emoji="${escape(emoji)}" aria-pressed="${mine}" title="${label}" aria-label="${label}"${disabled}><span>${escape(emoji)}</span><b>${by.length}</b></button>`; }).join("");
    return `<div class="chat-reactions">${pills}<button type="button" class="reaction add" data-action="emoji-react" data-message-id="${escape(message.id)}" title="${t("贴表情")}" aria-label="${t("贴表情")}"${disabled}>${icon("smile-plus")}</button></div>`;
  }
  function chatMarkup(item) {
    if (item.day) return `<span>${escape(item.day)}</span>`;
    const {message, grouped} = item, sender = senderOf(message), target = identity(message.toAgentId), time = stamp(message.createdAt);
    return `${grouped ? `<span class="avatar-space"></span>` : avatar(sender)}<div class="chat-main">${grouped ? "" : `<div class="chat-name"><strong title="${escape(message.fromAgentId)}">${escape(sender.name)}</strong><time title="${escape(date(message.createdAt))}">${escape(time === null ? "" : chatTime.format(time))}</time></div>`}
      <div class="chat-bubble"><div class="chat-to"><span class="mention${target.all ? " all" : ""}" title="${escape(message.toAgentId)}">@${escape(target.name)}</span>${list(message.mentions).map(id => `<span class="mention" title="${escape(id)}">@${escape(identity(id).name)}</span>`).join("")}${message.kind === "schedule" ? `<span class="badge" title="${escape(list(message.requests).length ? t("请求：{names}", {names: list(message.requests).map(id => identity(id).name).join(language === "en" ? ", " : "、")}) : t("请求所有收件人处理"))}">${t("调度")}</span>` : ""}</div>${quoteMarkup(message)}${message.text ? `<p class="message-body">${escape(message.text)}</p>` : ""}${filesMarkup(message)}</div>
      <div class="chat-foot">${acknowledgementMarkup(message)}${reactionMarkup(message)}${access().edit ? `<button type="button" class="reaction add reply" data-action="reply" data-message-id="${escape(message.id)}" title="${t("引用回复")}" aria-label="${t("引用回复")}">${icon("reply")}</button>` : ""}</div></div>`;
  }
  const chatTime = {format: value => new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : language, {hour: "2-digit", minute: "2-digit"}).format(value)};
  function dayLabel(time) {
    const start = value => new Date(value).setHours(0, 0, 0, 0), days = Math.round((start(Date.now()) - start(time)) / 86400000);
    return days === 0 ? t("今天") : days === 1 ? t("昨天") : new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : language, {month: "long", day: "numeric", ...(new Date(time).getFullYear() === new Date().getFullYear() ? {} : {year: "numeric"})}).format(time);
  }
  // Without a search the conversation is kept by day: the newest day first, and the day before only when the reader
  // keeps scrolling up at the top (or presses the button there). Older weeks get a heading of their own.
  const chat = {limit: 80, days: 1, project: "", shown: "", messageId: "", anchor: null, expandedAt: 0};
  const dayKey = time => new Date(time).toDateString();
  function weekStart(time) { const day = new Date(time); day.setHours(0, 0, 0, 0); day.setDate(day.getDate() - (day.getDay() + 6) % 7); return day.getTime(); }
  function weekLabel(start) {
    const format = new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : language, {month: "short", day: "numeric", ...(new Date(start).getFullYear() === new Date().getFullYear() ? {} : {year: "numeric"})});
    return t("{from} – {to} 这一周", {from: format.format(start), to: format.format(start + 6 * 86400000)});
  }
  // Another day of history, keeping what the reader looks at in place.
  function expandHistory() {
    const log = $("message-list");
    if (!log.querySelector(".chat-more") || Date.now() - chat.expandedAt < 450) return;
    chat.expandedAt = Date.now();
    const height = log.scrollHeight;
    if ($("message-search").value || $("message-filter").value !== "all") chat.limit += 80; else chat.days += 1;
    renderMessages();
    log.scrollTop += log.scrollHeight - height;
  }
  function renderMessages() {
    const data = snapshot(), messages = newest(list(data?.messages)), query = $("message-search").value, filter = $("message-filter").value, log = $("message-list");
    if (chat.project !== state.selectedId) { chat.project = state.selectedId; chat.limit = 80; chat.days = 1; chat.shown = ""; }
    const visible = messages.filter(message => (filter === "all" || message.kind === filter) && matches(query, message.text, message.fromAgentId, message.toAgentId, identity(message.fromAgentId).name, identity(message.toAgentId).name, list(message.deliveredTo)));
    setText("messages-count", messages.length);
    setText("recent-count", messages.length);
    // Oldest first like any chat. Consecutive messages from one sender to one recipient share their heading.
    const items = [], searching = !!query || filter !== "all";
    let shown = visible.slice(0, chat.limit), hidden = visible.length - shown.length, next = null;
    if (!searching) {
      const days = [];
      for (const message of visible) { const key = dayKey(stamp(message.createdAt) ?? 0); if (days.at(-1)?.key !== key) days.push({key, time: stamp(message.createdAt) ?? 0, count: 0}); days.at(-1).count++; }
      const kept = new Set(days.slice(0, chat.days).map(day => day.key));
      shown = visible.filter(message => kept.has(dayKey(stamp(message.createdAt) ?? 0)));
      hidden = visible.length - shown.length;
      next = days[chat.days] || null;
    }
    if (hidden > 0) items.push({id: "more", more: true, next});
    const thisWeek = weekStart(Date.now());
    let day = "", week = thisWeek, previous = null;
    for (const message of shown.slice().reverse()) {
      const time = stamp(message.createdAt) ?? 0, label = dayLabel(time), start = weekStart(time);
      if (start !== week && start < thisWeek) { items.push({id: `week:${start}`, week: weekLabel(start)}); week = start; }
      if (label !== day) { items.push({id: `day:${new Date(time).toDateString()}`, day: label}); day = label; previous = null; }
      items.push({id: message.id, message, grouped: !!previous && previous.fromAgentId === message.fromAgentId && previous.toAgentId === message.toAgentId && previous.fromDevice?.id === message.fromDevice?.id && time - (stamp(previous.createdAt) ?? 0) < 300000});
      previous = message;
    }
    // Shown before it is scrolled: a hidden list (while loading) cannot scroll to its end.
    log.hidden = visible.length === 0;
    const last = visible[0]?.id || "", follow = chat.shown !== last && (chat.shown === "" || log.scrollHeight - log.scrollTop - log.clientHeight < 120 || visible[0]?.fromAgentId === myAuthor());
    reconcile(log, items, item => element(item.message ? "article" : "div"), (node, item) => {
      if (item.message) node.dataset.entry = item.id;
      node.className = item.more ? "chat-more" : item.week ? "chat-week" : item.day ? "chat-day" : `chat-message${item.message.fromAgentId === myAuthor() ? " mine" : ""}${item.grouped ? " grouped" : ""}${forMe(item.message) ? " for-me" : ""}`;
      markup(node, item.more ? `<button type="button" class="link-button" data-action="more-messages">${item.next ? t("继续上滑查看 {day} 的 {count} 条消息", {day: dayLabel(item.next.time), count: item.next.count}) : t("加载更早的消息")}</button>` : item.week ? `<span>${escape(item.week)}</span>` : chatMarkup(item));
    });
    if (!$("panel-messages").hidden && follow) { log.scrollTop = log.scrollHeight; chat.shown = last; }
    reconcile($("recent-messages"), messages.slice(0, 4), () => element("article", "recent-item"), (node, message) => { const sender = senderOf(message); markup(node, `${avatar(sender)}<div><div class="recent-meta"><strong title="${escape(message.fromAgentId)}">${escape(sender.name)}</strong><time>${escape(relative(message.createdAt))}</time></div><p><span class="mention" title="${escape(message.toAgentId)}">@${escape(identity(message.toAgentId).name)}</span> ${escape(message.text || list(message.attachments).map(file => file.name).join(", "))}</p></div>`); });
    $("message-empty").hidden = visible.length > 0;
    $("recent-empty").hidden = messages.length > 0;
    markRead();
    document.title = `${list(state.mentions).length ? `(${list(state.mentions).length}) ` : ""}${t("Agent 协调台")}`;
    setText("message-empty", !data ? "正在加载消息…" : query || filter !== "all" ? "没有匹配的消息" : "暂无消息");
    renderRecipient();
    refreshPicture();
  }
  // @ (通知) chips and 调度 (请求) chips; with nobody chosen the message notifies everyone.
  function renderRecipient() {
    const chips = (ids, group) => ids.map(id => { const who = identity(id), label = escape(t("去掉 {name}", {name: who.name})); return `<span class="recipient-chip">${avatar(who, "small")}<span>@${escape(who.name)}</span><button type="button" class="icon-button" data-action="drop-recipient" data-group="${group}" data-recipient="${escape(id)}" title="${label}" aria-label="${label}">${icon("x")}</button></span>`; }).join("");
    const notify = notifiedIds();
    markup($("recipient-more"), chips(notify, "notify"));
    markup($("request-more"), chips(picks.request, "request"));
    $("recipient-hint").hidden = notify.length + picks.request.length > 0;
    const names = ids => ids.map(id => identity(id).name).join(language === "en" ? ", " : "、");
    $("recipient-button").setAttribute("aria-label", t("选择通知对象") + (notify.length ? `：${names(notify)}` : ""));
    $("request-button").setAttribute("aria-label", t("选择调度对象") + (picks.request.length ? `：${names(picks.request)}` : ""));
    if (!$("recipient-panel").hidden) renderRecipientOptions();
  }
  // People first, then agents: working ones, those who wrote lately, and the rest.
  function candidates(query) {
    const data = snapshot(), live = list(data?.agents).filter(active).map(agent => agent.agentId), recent = newest(list(data?.messages)).flatMap(message => [message.fromAgentId, message.toAgentId]), known = [...identities(data).keys()].reverse();
    return [...new Set([...personIds(data), ...live, ...recent.filter(id => identities(data).has(id)), ...known])].filter(id => matches(query, id, identity(id).name)).slice(0, 40);
  }
  // @ in the text names someone, who is notified as long as the name stays in it.
  const mentioning = {ids: new Map(), options: [], index: 0, start: -1};
  // Chosen with the @ button (notify) and with 调度 (request); group is the list the picker is open for.
  const picks = {notify: [], request: [], group: "notify"};
  function notifiedIds() {
    const text = $("message-text").value;
    return [...new Set([...picks.notify, ...[...mentioning.ids].filter(([, name]) => text.includes(`@${name}`)).map(([id]) => id)])].filter(id => !picks.request.includes(id));
  }
  function dropRecipient(id, group) { if (group === "request") picks.request = picks.request.filter(other => other !== id); else { picks.notify = picks.notify.filter(other => other !== id); mentioning.ids.delete(id); } renderRecipient(); saveMessageDraft(); $("message-text").focus(); }
  function mentionQuery() {
    const box = $("message-text");
    if (box.selectionStart !== box.selectionEnd) return null;
    const found = /(^|[^\w.])@([^\s@]{0,40})$/.exec(box.value.slice(0, box.selectionStart));
    return found && {start: box.selectionStart - found[2].length - 1, query: found[2]};
  }
  function updateMentions() {
    const found = document.activeElement === $("message-text") ? mentionQuery() : null, all = t("全体");
    if (!found) return closeMentions();
    const options = [...(matches(found.query, "*", all, "all") ? ["*"] : []), ...candidates(found.query)].slice(0, 8);
    if (!options.length) return closeMentions();
    if (mentioning.start !== found.start || options.join() !== mentioning.options.join()) mentioning.index = 0;
    Object.assign(mentioning, {options, start: found.start});
    const panel = $("mention-panel"), live = new Set(list(snapshot()?.agents).filter(active).map(agent => agent.agentId));
    markup(panel, options.map((id, index) => { const who = identity(id); return `<button type="button" id="mention-${index}" class="recipient-option" role="option" tabindex="-1" aria-selected="${index === mentioning.index}" data-mention="${escape(id)}">${avatar(who, "small")}<span><b>${escape(who.name)}</b>${who.all || who.person ? "" : `<small>${escape(id)}</small>`}</span>${live.has(id) ? `<em>${t("在线")}</em>` : ""}</button>`; }).join(""));
    panel.hidden = false;
    $("message-text").setAttribute("aria-activedescendant", `mention-${mentioning.index}`);
    const at = $("message-text").getBoundingClientRect(), height = panel.offsetHeight;
    panel.style.width = `${Math.min(340, at.width)}px`;
    panel.style.left = `${at.left}px`;
    panel.style.top = `${at.top - height - 6 > 8 ? at.top - height - 6 : at.bottom + 6}px`;
    $(`mention-${mentioning.index}`)?.scrollIntoView({block: "nearest"});
  }
  function closeMentions() { mentioning.start = -1; mentioning.options = []; $("mention-panel").hidden = true; $("message-text").removeAttribute("aria-activedescendant"); }
  function pickMention(id) {
    const box = $("message-text"), start = mentioning.start, name = identity(id).name;
    box.setRangeText(`@${name} `, start, box.selectionStart, "end");
    if (!picks.request.includes(id)) mentioning.ids.set(id, name);
    closeMentions();
    renderRecipient();
    saveMessageDraft();
    box.focus();
  }
  function mentionKey(event) {
    if ($("mention-panel").hidden || event.isComposing) return false;
    const move = {ArrowDown: 1, ArrowUp: -1}[event.key];
    if (move) { mentioning.index = (mentioning.index + move + mentioning.options.length) % mentioning.options.length; updateMentions(); }
    else if (event.key === "Enter" || event.key === "Tab") pickMention(mentioning.options[mentioning.index]);
    else if (event.key === "Escape") closeMentions();
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  // Messages to me count as read once they are on screen.
  const reading = new Set();
  function markRead() {
    const data = snapshot(), me = myAuthor(), projectId = state.selectedId;
    if (!online || !state.token || $("panel-messages").hidden || document.hidden || !document.hasFocus()) return;
    const ids = list(data?.messages).filter(message => forMe(message) && message.fromAgentId !== me && !list(message.deliveredTo).includes(me) && !reading.has(message.id)).map(message => message.id).slice(-500);
    if (!ids.length) return;
    for (const id of ids) reading.add(id);
    api("/api/messages/read", {method: "POST", body: {projectId, messageIds: ids}}).then(() => { state.mentions = list(state.mentions).filter(item => !ids.includes(item.id)); renderProjects(); }, () => { for (const id of ids) reading.delete(id); });
  }
  function renderRecipientOptions() {
    const data = snapshot(), query = $("recipient-search").value.trim(), live = new Set(list(data?.agents).filter(active).map(agent => agent.agentId));
    const ids = candidates(query), chosen = new Set(picks.group === "request" ? picks.request : notifiedIds());
    const option = id => { const who = identity(id), selected = chosen.has(id); return `<button type="button" class="recipient-option" data-action="pick-recipient" data-recipient="${escape(id)}" aria-pressed="${selected}">${avatar(who, "small")}<span><b>${escape(who.name)}</b>${who.all || who.person ? "" : `<small>${escape(id)}</small>`}</span>${live.has(id) ? `<em>${t("在线")}</em>` : ""}${icon("check").replace("<svg", '<svg class="picked"')}</button>`; };
    const free = query && /^[\w.:\-]+$/.test(query) && !ids.includes(query) ? [query] : [];
    markup($("recipient-options"), [...(matches(query, "*", t("全体"), "all") ? ["*"] : []), ...ids, ...free].map(option).join(""));
  }
  function groupButton(group = picks.group) { return $(group === "request" ? "request-button" : "recipient-button"); }
  function toggleRecipients(open, group = picks.group) {
    const switching = open === undefined && !$("recipient-panel").hidden && group !== picks.group;
    if (open === undefined) open = $("recipient-panel").hidden || switching;
    picks.group = group;
    $("recipient-panel").hidden = !open;
    for (const name of ["notify", "request"]) groupButton(name).setAttribute("aria-expanded", String(open && name === group));
    if (open) { $("recipient-search").value = ""; renderRecipientOptions(); $("recipient-search").focus(); }
  }
  // Adds or removes one recipient of the open list; the list stays open for more.
  function pickRecipient(id) {
    const request = picks.group === "request", current = request ? picks.request : notifiedIds();
    if (current.includes(id)) { if (request) picks.request = picks.request.filter(other => other !== id); else { picks.notify = picks.notify.filter(other => other !== id); mentioning.ids.delete(id); } }
    else if (new Set([...notifiedIds(), ...picks.request]).size >= 11) { feedback("message-feedback", "一条消息最多发给 11 个对象。", "error"); return; }
    else if (request) { picks.request.push(id); picks.notify = picks.notify.filter(other => other !== id); mentioning.ids.delete(id); }
    else { picks.notify.push(id); picks.request = picks.request.filter(other => other !== id); }
    $("recipient-search").value = "";
    renderRecipient();
    saveMessageDraft();
    $("recipient-search").focus();
  }
  // The field starts with one line and grows with the text; the chat on a wide screen keeps the height the user dragged.
  function fitMessageText() {
    const box = $("message-text");
    if (state.tab === "messages" && innerWidth > 720) { box.style.height = ""; return; }
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight + 2, Math.max(120, Math.round(innerHeight * 0.4)))}px`;
  }
  function placeComposer() {
    const chatting = state.tab === "messages", home = $(chatting ? "chat-compose" : "side-compose"), form = $("message-form");
    document.querySelector(".workspace-grid").classList.toggle("chatting", chatting);
    // On a phone the conversation takes the whole screen (styles.css, body.chatting).
    document.body.classList.toggle("chatting", chatting);
    // Moving the form keeps its text, selection of recipient and listeners; only focus needs care.
    if (form.parentElement !== home) home.append(form);
    // The field's height first: the chat scrolls to its end in the room that is left.
    fitMessageText();
    if (chatting) { chat.shown = ""; renderMessages(); }
  }
  function openEmoji(anchor, messageId = "") {
    const panel = $("emoji-panel");
    if (!panel.childElementCount) panel.innerHTML = (window.AgentIcons?.emoji || []).map(emoji => `<button type="button" data-action="pick-emoji" data-emoji="${emoji}" aria-label="${emoji}">${emoji}</button>`).join("");
    if (!panel.hidden && chat.anchor === anchor) return closeEmoji();
    chat.anchor = anchor;
    chat.messageId = messageId;
    panel.hidden = false;
    const at = anchor.getBoundingClientRect(), width = panel.offsetWidth, height = panel.offsetHeight;
    panel.style.left = `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`;
    panel.style.top = `${at.top - height - 8 > 8 ? at.top - height - 8 : Math.min(at.bottom + 8, Math.max(8, innerHeight - height - 8))}px`;
    panel.querySelector("button")?.focus({preventScroll: true});
  }
  function closeEmoji(refocus = false) { $("emoji-panel").hidden = true; if (refocus) chat.anchor?.focus?.(); chat.anchor = null; }
  function pickEmoji(emoji) {
    const messageId = chat.messageId;
    closeEmoji();
    if (messageId) { void react(messageId, emoji); return; }
    const box = $("message-text");
    box.setRangeText(emoji, box.selectionStart, box.selectionEnd, "end");
    saveMessageDraft();
    box.focus();
  }
  async function react(messageId, emoji) {
    const projectId = state.selectedId, current = list(snapshot()?.messages).find(message => message.id === messageId);
    if (!current) return;
    const remove = list(current.reactions).some(reaction => reaction.emoji === emoji && reaction.by === myAuthor());
    try {
      const {message} = await api(`/api/messages/${encodeURIComponent(messageId)}/reactions`, {method: "POST", body: {emoji, ...(remove ? {remove: true} : {})}});
      const data = state.snapshots.get(projectId);
      if (data && message?.id) state.snapshots.set(projectId, {...data, messages: list(data.messages).map(item => item.id === message.id ? message : item)});
      renderMessages();
    } catch (error) { feedback("message-feedback", cleanError(error), "error"); }
  }
  function safeData(value) {
    return JSON.stringify(value, (key, data) => /token|authorization|password|secret|credential/i.test(key) ? t("[已隐藏]") : data, 2)?.split(state.token || "\u0000").join(t("[已隐藏]")) || "{}";
  }
  function eventName(event) {
    if (event.type === "agent.left") return t("会话状态：{status}", {status: t(statusNames[event.data?.status] || "已结束")});
    return t(eventNames[event.type] || event.type);
  }
  function renderEvents() {
    const data = snapshot(), query = $("event-search").value;
    const visible = newest(list(data?.events), "at").filter(event => matches(query, eventName(event), event.type, safeData(event.data)));
    reconcile($("event-list"), visible, () => element("li", "event-item"), (node, event) => {
      const name = eventName(event);
      const subject = (event.data?.agentId && identity(event.data.agentId).name) || event.data?.title || event.data?.name || "";
      markup(node, `<div class="event-icon">${icon(event.type === "message.sent" ? "message-square" : event.type === "note.posted" ? "pin" : "activity")}</div><div><h3>${escape(name)}${subject ? ` · ${escape(subject)}` : ""}</h3><time>${escape(date(event.at))}</time><details><summary>${t("事件详情")}</summary><pre>${escape(safeData(event.data))}</pre></details></div>`);
    });
    $("event-empty").hidden = visible.length > 0;
    setText("event-empty", !data ? "正在加载活动…" : query ? "没有匹配的活动" : "暂无活动");
  }
  function render() {
    renderProjects();
    renderHeading();
    renderAgents();
    renderWorkspaces();
    renderNotes();
    renderMessages();
    renderEvents();
    renderConnection();
    roadmapUI?.render(state.selectedId,snapshot(),state.token,language,state.tab==='roadmap',access());
    renderRules();
  }

  function selectTab(name, focus = false) {
    state.tab = name;
    if (viewRestored) saveView();
    for (const button of document.querySelectorAll("[data-tab]")) {
      const selected = button.dataset.tab === name;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      $(`panel-${button.dataset.tab}`).hidden = !selected;
      if (selected && focus) button.focus();
    }
    roadmapUI?.render(state.selectedId,snapshot(),state.token,language,state.tab==='roadmap',access());
    renderRules();
    placeComposer();
  }
  function feedback(id, text, type = "") {
    setText(id, text);
    $(id).className = `form-feedback ${type}`.trim();
  }
  function announce(text) { setText("announcement", text); }
  function renderThemeControl() {
    const theme = window.AgentCoordinatorTheme;
    if (!theme) return;
    $("theme-select").value = theme.mode;
    markup($("theme-icon"), icon("sun-moon"));
    $("theme-select").closest(".theme-control").title = `${t(theme.mode === "system" ? "跟随系统" : "主题")} · ${t(theme.resolved === "dark" ? "深色" : "浅色")}`;
  }
  function clearValidation(form) {
    for (const control of form.querySelectorAll("input, textarea")) control.setCustomValidity("");
  }
  function validate(form) {
    for (const control of form.querySelectorAll("[required]")) {
      control.setCustomValidity(control.value.trim() ? "" : t("请填写此字段。"));
    }
    return form.reportValidity();
  }
  function setPending(formId, fieldsId, buttonId, pending, label, feedbackId) {
    $(formId).setAttribute("aria-busy", String(pending));
    $(fieldsId).disabled = pending;
    $(buttonId).disabled = pending;
    const span = $(buttonId).querySelector("span");
    if (span) { uiSources.set(span, label);span.textContent = t(label); }
    for (const button of $(formId).querySelectorAll('[data-action^="close-"]')) button.disabled = pending;
    if (pending) feedback(feedbackId, "正在提交…");
  }
  // A project prepared by an agent: shown to the signed-in account, created only on an explicit click.
  const projectRequest = {items: [], current: null, pending: false};
  const accessNames = {public: "公开仓库", cli: "本机 CLI 登录状态", gh: "本机 CLI 登录状态", ssh_key: "本机私钥"};
  function showProjectRequest() {
    const dialog = $("request-dialog");
    if (dialog.open) {
      if (!projectRequest.pending && !projectRequest.items.some(item => item.id === projectRequest.current?.id)) dialog.close();
      return;
    }
    const item = projectRequest.items[0];
    if (!item || !state.token || document.querySelector("dialog[open]")) return;
    projectRequest.current = item;
    setText("request-context", t("{agent} 在 {device} 上请求代你创建项目。请核对后再确认。", {agent: item.agentId, device: item.deviceName}));
    $("request-name").value = item.name;
    const rows = [["你的要求（由 Agent 引用）", item.authorization], ["描述", item.description], ["Git 仓库", item.repository || t("暂无仓库")], ["访问方式", item.repository && accessNames[item.access] ? t(accessNames[item.access]) : ""], ["本地目录", item.directory]].filter(row => row[1]);
    markup($("request-details"), `<dl class="request-details">${rows.map(([label, value]) => `<div><dt>${t(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`);
    feedback("request-feedback", "");
    dialog.showModal();
  }
  async function answerProjectRequest(approve) {
    const item = projectRequest.current, name = $("request-name").value.trim();
    if (!item || projectRequest.pending) return;
    if (approve && !name) { feedback("request-feedback", "请填写此字段。", "error"); $("request-name").focus(); return; }
    projectRequest.pending = true;
    $("request-approve").disabled = true;
    try {
      const result = await api(`/api/project-requests/${encodeURIComponent(item.id)}/${approve ? "approve" : "refuse"}`, {method: "POST", body: approve ? {name} : {}});
      projectRequest.items = projectRequest.items.filter(other => other.id !== item.id);
      $("request-dialog").close();
      if (result.project) { state.projects = [...state.projects.filter(project => project.id !== result.project.id), result.project]; selectProject(result.project.id, false); }
      requestSync();
    } catch (error) { feedback("request-feedback", cleanError(error), "error"); }
    finally { projectRequest.pending = false; $("request-approve").disabled = false; }
  }
  function closeDialog(id, pending) { if (!pending) $(id).close(); }
  function openProject() {
    feedback("project-feedback", "");
    $("project-dialog").showModal();
  }

  // Project settings and archive-style deletion. Drafts survive polling; closing a changed draft asks first.
  // Online projects keep folders per computer (separate dialog); the local edition keeps its single root.
  const settingsFields = [["name", "name"], ["description", "description"], ...(online ? [] : [["root", "root"]])];
  const revisionConflict = "Project settings changed. Reopen settings and retry.";
  let settingsProject = null, settingsBaseline = "", settingsPending = false, deleteTarget = null, deletePending = false, contextProject = "", contextTrigger = null;
  const menu = $("project-context-menu");
  const activeCount = id => list(state.snapshots.get(id)?.agents).filter(active).length;
  async function latestProject(id) {
    const result = await api("/api/projects");
    if (!Array.isArray(result.projects)) throw new ApiError("项目列表格式无效。", 0);
    state.projects = result.projects;
    state.projectsLoaded = true;
    render();
    return state.projects.find(project => project.id === id) || null;
  }

  function closeProjectMenu(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (restore) contextTrigger?.focus();
  }
  function showProjectMenu(node, x, y) {
    if (!state.token) return;
    contextProject = node.dataset.projectId;
    contextTrigger = node;
    const rights = access(state.projects.find(project => project.id === contextProject));
    for (const button of menu.querySelectorAll("[data-project-command]")) {
      const command = button.dataset.projectCommand;
      button.hidden = command === "members" && !online;
      button.disabled = command === "settings" ? !rights.manage : command === "delete" ? !rights.delete : command === "members" ? !rights.read : false;
    }
    menu.hidden = false;
    menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + "px";
    menu.querySelector("button:not(:disabled):not([hidden])")?.focus();
  }
  $("project-list").addEventListener("contextmenu", event => {
    const node = event.target.closest("[data-project-id]");
    if (!node || !state.token) return;
    event.preventDefault();
    showProjectMenu(node, event.clientX, event.clientY);
  });
  $("project-list").addEventListener("keydown", event => {
    const node = event.target.closest("[data-project-id]");
    if (!node || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
    event.preventDefault();
    const rect = node.getBoundingClientRect();
    showProjectMenu(node, rect.left + 8, rect.bottom + 4);
  });
  document.addEventListener("click", event => { if (!menu.contains(event.target)) closeProjectMenu(); });
  document.addEventListener("contextmenu", event => { if (!event.target.closest("#project-list")) closeProjectMenu(); });
  window.addEventListener("resize", () => { closeProjectMenu(); fitMessageText(); });
  document.addEventListener("scroll", () => closeProjectMenu(), true);
  menu.addEventListener("focusout", event => { if (!menu.contains(event.relatedTarget)) closeProjectMenu(); });
  menu.addEventListener("keydown", event => {
    const buttons = [...menu.querySelectorAll("button:not(:disabled):not([hidden])")], index = buttons.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); closeProjectMenu(true); }
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    } else if (event.key === "Tab") closeProjectMenu();
  });
  menu.addEventListener("click", event => {
    const command = event.target.closest("[data-project-command]")?.dataset.projectCommand;
    if (!command) return;
    // Return focus to the project first, so the dialog restores it when it closes.
    closeProjectMenu(true);
    if (command === "settings") openSettings(contextProject);
    else if (command === "rules") { selectProject(contextProject); selectTab("rules"); }
    else if (command === "members") openMembers(contextProject);
    else openDeleteProject(contextProject);
  });

  function readSettings() {
    const values = {};
    for (const [field, key] of settingsFields) values[key] = $("settings-" + field).value.trim();
    values.avatarStyle = $("settings-form").elements.avatarStyle.value || "logo";
    values.repositories = readList("settings-repositories");
    values.pageAddresses = readList("settings-pages");
    // Online sharing goes through real members; planned members stay a local-edition note.
    values.plannedMembers = online ? undefined : [...new Set($("settings-members").value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
    return values;
  }
  const settingsDirty = () => !!settingsProject && JSON.stringify(readSettings()) !== settingsBaseline;
  function fillSettings(project) {
    settingsProject = structuredClone(project);
    for (const [field, key] of settingsFields) $("settings-" + field).value = project[key] || "";
    $("settings-members").value = list(project.plannedMembers).join("\n");
    const samples = ["claude-haiku-1", "gpt-1-sol", "gemini-1-pro", "deepseek-1"].map(model => ({name: model, ring: 0, kind: "", ...modelLook(model, "")}));
    markup($("settings-avatars"), models.styles.map(style => `<label class="avatar-choice"><input type="radio" name="avatarStyle" value="${style}"><span><span class="avatar-samples">${style === "logo" ? ["claude", "codex", "antigravity", "deepseek"].map(kind => avatar({kind, variant: 0, ring: 0, name: "", id: ""}, "small")).join("") : samples.map(who => `<img class="avatar picture small" src="avatars/${picture(who, style)}.jpg" alt="">`).join("")}</span><b>${t({logo: "应用图标", chibi: "Q 版", portrait: "精致立绘", scale: "按模型等级"}[style])}</b><small>${t({logo: "客户端的标志", chibi: "每家模型一个 Q 版形象", portrait: "每家模型一张精细立绘", scale: "每家模型分五级，从 Q 版到旗舰盛装"}[style])}</small></span></label>`).join(""));
    $("settings-form").elements.avatarStyle.value = models.styles.includes(project.avatarStyle) ? project.avatarStyle : "logo";
    fillList("settings-repositories", legacyList(project.repositories, project.repositoryPath, "legacy-repository"));
    fillList("settings-pages", legacyList(project.pageAddresses, project.pageAddress, "legacy-page"));
    settingsBaseline = JSON.stringify(readSettings());
    setText("settings-context", online ? project.name : project.root, true);
    $("settings-reload").hidden = true;
    clearValidation($("settings-form"));
    updateSettingsState();
  }
  function updateSettingsState() {
    const members = list(readSettings().plannedMembers).length, sessions = settingsProject ? activeCount(settingsProject.id) : 0;
    setText("settings-members-count", members ? message("{n} 项", {n: members}) : "可选");
    setText("settings-root-active", sessions ? message("当前有 {n} 个活动会话，保存时无法更换路径。", {n: sessions}) : "");
    $("settings-root-active").hidden = !sessions;
    $("settings-save").disabled = settingsPending || !state.token || !settingsDirty();
    $("settings-delete").disabled = settingsPending || !state.token || !settingsProject || !access(settingsProject).delete;
    $("settings-reload").disabled = settingsPending;
  }
  function openSettings(id) {
    const project = state.projects.find(item => item.id === id);
    if (!project || !state.token || !access(project).manage) return;
    fillSettings(project);
    feedback("settings-feedback", "");
    $("settings-dialog").showModal();
    $("settings-name").focus();
  }
  function closeSettings(force = false) {
    if (settingsPending) return false;
    if (!force && settingsDirty() && !confirm(t("放弃未保存的设置修改？"))) return false;
    $("settings-dialog").close();
    return true;
  }
  $("settings-dialog").addEventListener("cancel", event => {
    if (settingsPending || (settingsDirty() && !confirm(t("放弃未保存的设置修改？")))) event.preventDefault();
  });
  $("settings-dialog").addEventListener("close", () => { settingsProject = null; settingsBaseline = ""; });
  $("settings-form").addEventListener("input", updateSettingsState);
  $("settings-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (settingsPending || !settingsProject || !state.token || !validate(event.currentTarget)) return;
    if (!settingsDirty()) { closeSettings(true); return; }
    const values = readSettings(), target = settingsProject;
    if (list(values.plannedMembers).length > 100 || list(values.plannedMembers).some(member => member.length > 200)) {
      feedback("settings-feedback", "最多 100 位拟共享人员，每项不超过 200 个字符。", "error");
      return;
    }
    settingsPending = true;
    $("settings-reload").hidden = true;
    setPending("settings-form", "settings-fields", "settings-save", true, "保存中…", "settings-feedback");
    updateSettingsState();
    try {
      const {project} = await api("/api/projects/" + encodeURIComponent(target.id), {method: "PATCH", body: {baseRevision: target.settingsRevision || 0, ...values}});
      if (!project?.id) throw new ApiError("服务器返回了无效的数据。", 0);
      state.projects = state.projects.map(item => item.id === project.id ? project : item);
      if (project.root !== target.root) state.policyFeedback.set(project.id, {text: "路径已更改，请为新目录重新写入接入规则。", type: ""});
      settingsPending = false;
      closeSettings(true);
      announce("设置已保存。");
      requestSync();
    } catch (error) {
      const conflict = error.status === 409 && (error.code === "settings_conflict" || error.source === revisionConflict);
      feedback("settings-feedback", conflict ? "设置已被其他操作更新，草稿已保留。可载入最新设置后重新修改。" : cleanError(error), "error");
      $("settings-reload").hidden = !conflict;
    } finally {
      settingsPending = false;
      setPending("settings-form", "settings-fields", "settings-save", false, "保存设置", "settings-feedback");
      updateSettingsState();
      render();
    }
  });
  $("settings-reload").addEventListener("click", async () => {
    if (settingsPending || !settingsProject) return;
    if (settingsDirty() && !confirm(t("放弃当前草稿并载入最新设置？"))) return;
    const id = settingsProject.id;
    try {
      const latest = await latestProject(id);
      if (!latest) { feedback("settings-feedback", "项目已不存在或已删除。", "error"); return; }
      fillSettings(latest);
      feedback("settings-feedback", "已载入最新设置。", "success");
      $("settings-name").focus();
    } catch (error) { feedback("settings-feedback", cleanError(error), "error"); }
  });
  $("settings-delete").addEventListener("click", () => { if (!settingsPending && settingsProject) openDeleteProject(settingsProject.id); });

  function fillDelete(project) {
    deleteTarget = structuredClone(project);
    setText("delete-project-name", project.name, true);
    setText("delete-project-root", project.root, true);
    const sessions = activeCount(project.id);
    setText("delete-project-active", sessions ? message("当前有 {n} 个活动会话，需全部结束后才能删除。", {n: sessions}) : "");
    $("delete-project-active").hidden = !sessions;
  }
  function openDeleteProject(id) {
    const project = state.projects.find(item => item.id === id);
    if (!project || !state.token || !access(project).delete) return;
    fillDelete(project);
    feedback("delete-project-feedback", "");
    $("delete-project-dialog").showModal();
    $("delete-project-cancel").focus();
  }
  function setDeletePending(pending) {
    deletePending = pending;
    $("delete-project-form").setAttribute("aria-busy", String(pending));
    $("delete-project-confirm").disabled = pending;
    for (const button of $("delete-project-form").querySelectorAll('[data-action^="close-"]')) button.disabled = pending;
    const span = $("delete-project-confirm").querySelector("span");
    uiSources.set(span, pending ? "删除中…" : "确认删除");
    span.textContent = t(pending ? "删除中…" : "确认删除");
    if (pending) feedback("delete-project-feedback", "正在提交…");
  }
  $("delete-project-dialog").addEventListener("cancel", event => { if (deletePending) event.preventDefault(); });
  $("delete-project-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (deletePending || !deleteTarget || !state.token) return;
    const target = deleteTarget;
    setDeletePending(true);
    try {
      await api("/api/projects/" + encodeURIComponent(target.id) + "/delete", {method: "POST", body: {baseRevision: target.settingsRevision || 0}});
      state.projects = state.projects.filter(project => project.id !== target.id);
      setDeletePending(false);
      $("delete-project-dialog").close();
      if ($("settings-dialog").open) closeSettings(true);
      if (state.selectedId === target.id) selectProject(state.projects[0]?.id || "", false);
      for (const store of [state.snapshots, state.messageDrafts, state.noteDrafts, state.policyFeedback]) store.delete(target.id);
      for (const scope of Object.keys(ruleScopes)) rules.drafts.delete(ruleKey(scope, target.id));
      announce("项目已删除。");
      render();
      requestSync();
    } catch (error) {
      // Show what changed before a second confirmation; the server still checks the new revision.
      if (error.status === 409 && (error.code === "settings_conflict" || error.source === revisionConflict)) {
        try { const latest = await latestProject(target.id); if (latest) fillDelete(latest); } catch {}
      }
      feedback("delete-project-feedback", cleanError(error), "error");
    } finally {
      if (deletePending) setDeletePending(false);
    }
  });

  // Project rules: read-only platform text, editable project/local text, read confirmation and owner grants.
  // Drafts are kept per project and scope; polling never overwrites a changed draft.
  const ruleScopes = {project: "项目规则", local: "本地规则"};
  const rules = {project: "", data: null, inflight: new Map(), loadedAt: 0, error: "", pending: "", drafts: new Map(), agentKey: ""};
  const ruleKey = (scope, id = rules.project) => `${id}:${scope}`;
  const shortRevision = value => typeof value === "string" ? value.slice(0, 10) : String(value ?? "");
  function setLabel(button, key) {
    const span = button.querySelector("span");
    uiSources.set(span, key);
    span.textContent = t(key);
  }
  function acceptRules(data) {
    if (!data?.platform || !data.project || !data.local || !data.permissions) throw new ApiError("服务器返回了无效的数据。", 0);
    rules.data = data;
    rules.error = "";
    for (const scope of Object.keys(ruleScopes)) {
      const draft = rules.drafts.get(ruleKey(scope));
      if (draft?.dirty) draft.conflict = draft.base !== data[scope].revision;
      else rules.drafts.set(ruleKey(scope), {text: data[scope].text, base: data[scope].revision, baseText: data[scope].text, dirty: false, conflict: false});
    }
  }
  // One request per project (A→B→A reuses the first A request); an entry is removed only by its own promise.
  function loadRules() {
    const id = rules.project;
    if (!id || !state.token) return Promise.resolve();
    if (rules.inflight.has(id)) return rules.inflight.get(id);
    const promise = (async () => {
      try {
        const result = await api(`/api/projects/${encodeURIComponent(id)}/rules`);
        if (rules.project === id) acceptRules(result.rules);
      } catch (error) {
        if (rules.project === id) rules.error = cleanError(error);
      } finally {
        if (rules.inflight.get(id) === promise) rules.inflight.delete(id);
        if (rules.project === id) rules.loadedAt = Date.now();
        paintRules();
      }
    })();
    rules.inflight.set(id, promise);
    paintRules();
    return promise;
  }
  function renderRules() {
    if (rules.project !== state.selectedId) {
      rules.project = state.selectedId;
      rules.data = null;
      rules.loadedAt = 0;
      rules.error = "";
      feedback("rules-feedback", "");
    }
    if (state.tab === "rules" && rules.project && state.token && !rules.inflight.has(rules.project) && Date.now() - rules.loadedAt > 15000) void loadRules();
    paintRules();
  }
  function confirmationState(data) {
    const current = {platform: data.platform.revision, project: data.project.revision, local: data.local.revision};
    const confirmation = data.confirmation;
    if (!confirmation) return {current, type: "pending", badge: "未确认", text: "尚未确认当前规则。"};
    const changed = Object.keys(current).filter(scope => confirmation.revisions?.[scope] !== current[scope]);
    if (!changed.length) return {current, type: "confirmed", badge: "已确认", text: message("已于 {time} 确认当前规则。", {time: date(confirmation.confirmedAt)})};
    const names = changed.map(scope => t(scope === "platform" ? "平台规则" : ruleScopes[scope])).join(language === "en" ? ", " : "、");
    return {current, type: "pending", badge: "已变更", text: message("确认后规则已变更（{scopes}），请重新阅读并确认。", {scopes: names})};
  }
  function paintRules() {
    const data = rules.data, busy = !!rules.pending;
    $("rules-content").hidden = !data;
    $("rules-reload").disabled = !state.token || !rules.project || busy || rules.inflight.has(rules.project);
    const dirty = Object.keys(ruleScopes).some(scope => rules.drafts.get(ruleKey(scope))?.dirty);
    if (!data) {
      $("rules-status-badge").className = "badge";
      setText("rules-status-badge", rules.error ? "规则暂不可用" : "未确认");
      setText("rules-status-text", rules.error || "正在载入规则…");
      $("rules-confirm").disabled = true;
      return;
    }
    const status = confirmationState(data);
    $("rules-status-badge").className = `badge ${status.type}`;
    setText("rules-status-badge", status.badge);
    setText("rules-status-text", status.text);
    $("rules-confirm").disabled = busy || dirty || status.type === "confirmed";
    $("rules-confirm").title = dirty ? t("有未保存的修改，请先保存或放弃后再确认。") : "";
    setLabel($("rules-confirm"), rules.pending === "confirm" ? "确认中…" : "确认当前规则");

    setText("rules-platform-source", data.platform.source, true);
    setText("rules-platform-revision", message("版本 {v}", {v: shortRevision(data.platform.revision)}));
    if ($("rules-platform-text").textContent !== data.platform.text) $("rules-platform-text").textContent = data.platform.text;

    for (const scope of Object.keys(ruleScopes)) {
      const draft = rules.drafts.get(ruleKey(scope)), editable = scope === "project" ? data.permissions.editProject : data.permissions.editLocal;
      const editor = $(`rules-${scope}-text`), access = $(`rules-${scope}-access`), stateLine = $(`rules-${scope}-state`);
      const unavailable = scope === "local" && data.local.available === false, card = editor.closest(".rules-card");
      card.classList.toggle("unavailable", unavailable);
      for (const part of card.querySelectorAll(".rules-editor, .rules-details, .rules-card-actions")) part.hidden = unavailable;
      if (unavailable) {
        access.className = "badge";
        setText(access.id, "需连接本地设备");
        stateLine.className = "rules-state";
        setText(stateLine.id, "本地规则保存在项目所在设备的 AGENTS.md 中，在线版暂不能直接查看或编辑。");
        continue;
      }
      if (editor.value !== draft.text) editor.value = draft.text;
      editor.readOnly = !editable || busy;
      access.className = `badge${editable ? " editable" : ""}`;
      setText(access.id, editable ? "可编辑" : "只读");
      stateLine.className = `rules-state${draft.conflict ? " conflict" : draft.dirty ? " dirty" : ""}`;
      setText(stateLine.id, draft.conflict ? "服务器上已有新版本，草稿已保留。可载入最新版本后重新修改。" : draft.dirty ? "有未保存的修改。" : editable ? "" : "只读：需要管理员或获授权的工作中 Agent。");
      $(`rules-${scope}-discard`).hidden = !draft.dirty || draft.conflict;
      $(`rules-${scope}-latest`).hidden = !draft.conflict;
      for (const id of [`rules-${scope}-discard`, `rules-${scope}-latest`]) $(id).disabled = busy;
      $(`rules-${scope}-save`).disabled = busy || !editable || !draft.dirty;
      setLabel($(`rules-${scope}-save`), rules.pending === scope ? "保存中…" : scope === "project" ? "保存项目规则" : "保存本地规则");
    }
    setText("rules-project-revision", message("版本 {v}", {v: data.project.revision}));
    setText("rules-project-updated", data.project.updatedAt ? message("更新于 {time} · {who}", {time: date(data.project.updatedAt), who: data.project.updatedBy || ""}) : "尚未保存过");
    setText("rules-local-source", data.local.source, true);
    setText("rules-local-revision", message("版本 {v}", {v: shortRevision(data.local.revision)}));
    if ($("rules-local-managed").textContent !== data.local.managedText) $("rules-local-managed").textContent = data.local.managedText || "";
    $("rules-local-managed").closest("details").hidden = !data.local.managedText || data.local.available === false;
    $("rules-grant-form").querySelector('input[value="local"]').disabled = data.local.available === false;
    paintGrants(data, busy);
  }
  function paintGrants(data, busy) {
    $("rules-grants").hidden = !data.permissions.manageGrants;
    if (!data.permissions.manageGrants) return;
    const select = $("rules-grant-agent"), agents = [...new Set(list(snapshot()?.agents).filter(agent => agent.status === "working").map(agent => agent.agentId))].sort();
    const key = agents.join("|") + language;
    if (rules.agentKey !== key) {
      const previous = select.value;
      select.replaceChildren(...(agents.length ? agents.map(agentId => new Option(identity(agentId).name, agentId)) : [new Option(t("当前没有工作中的 Agent"), "")]));
      if (agents.includes(previous)) select.value = previous;
      rules.agentKey = key;
    }
    $("rules-grant-fields").disabled = busy;
    $("rules-grant-submit").disabled = busy || !agents.length;
    setLabel($("rules-grant-submit"), rules.pending === "grant" ? "授权中…" : "授予授权");
    const now = Date.now(), current = snapshot(), sessions = new Map(list(current?.agents).map(agent => [agent.id, agent.status]));
    const grants = [...list(data.grants)].sort((a, b) => (stamp(b.expiresAt) ?? 0) - (stamp(a.expiresAt) ?? 0));
    reconcile($("rules-grant-list"), grants, () => element("li", "rules-grant"), (node, grant) => {
      // The server only honours grants for a session that is still working.
      const status = grant.revokedAt ? "已撤销" : (stamp(grant.expiresAt) ?? 0) <= now ? "已过期" : current && sessions.get(grant.sessionId) !== "working" ? "会话已结束" : "有效";
      node.className = `rules-grant${status === "有效" ? "" : " inactive"}`;
      const scopes = list(grant.scopes).map(scope => `<span class="badge">${escape(t(ruleScopes[scope] || scope))}</span>`).join("");
      markup(node, `<div class="rules-grant-head"><strong title="${escape(grant.agentId)}">${escape(identity(grant.agentId).name)}</strong>${scopes}<span class="badge${status === "有效" ? " active" : ""}">${escape(t(status))}</span></div>${status === "有效" ? `<button type="button" class="secondary-button compact" data-rules-revoke="${escape(grant.id)}" data-agent="${escape(identity(grant.agentId).name)}"${busy ? " disabled" : ""}><span>${escape(t("撤销"))}</span></button>` : "<span></span>"}<p>${escape(grant.reason)}</p><time>${escape(t("{time} 到期", {time: date(grant.expiresAt)}))}</time>`);
    });
    $("rules-grant-empty").hidden = grants.length > 0;
  }
  // Disabled or hidden buttons drop focus to <body>; move it to the control the user will need next.
  function keepRulesFocus(kind) {
    if (document.activeElement && document.activeElement !== document.body) return;
    $(Object.hasOwn(ruleScopes, kind) ? `rules-${kind}-text` : kind === "confirm" ? "rules-reload" : "rules-grant-reason")?.focus();
  }
  async function rulesRequest(kind, path, body, success) {
    const id = rules.project;
    if (!id || !state.token || rules.pending) return false;
    const target = ["grant", "revoke"].includes(kind) ? "rules-grant-feedback" : "rules-feedback";
    rules.pending = kind;
    feedback(target, "正在提交…");
    paintRules();
    try {
      const result = await api(`/api/projects/${encodeURIComponent(id)}/rules${path}`, {method: path ? "POST" : "PATCH", body});
      // The save succeeded for the original project even if the owner has switched away since.
      if (Object.hasOwn(ruleScopes, kind)) rules.drafts.delete(ruleKey(kind, id));
      if (rules.project !== id) return true;
      acceptRules(result.rules);
      feedback(target, success, "success");
      announce(success);
      requestSync();
      return true;
    } catch (error) {
      if (rules.project !== id) return false;
      const draft = rules.drafts.get(ruleKey(kind, id));
      if (error.status === 409 && error.code === "rules_conflict") {
        if (draft) draft.conflict = true;
        rules.loadedAt = 0;
      }
      feedback(target, cleanError(error), "error");
      return false;
    } finally {
      rules.pending = "";
      paintRules();
      if (rules.project === id) keepRulesFocus(kind);
      if (rules.loadedAt === 0 && rules.project === id) void loadRules();
    }
  }
  function discardRuleDraft(scope, ask = true) {
    const draft = rules.drafts.get(ruleKey(scope)), data = rules.data?.[scope];
    if (!draft || !data) return;
    if (ask && draft.dirty && !confirm(t("放弃对{scope}的未保存修改？", {scope: t(ruleScopes[scope])}))) return;
    rules.drafts.set(ruleKey(scope), {text: data.text, base: data.revision, baseText: data.text, dirty: false, conflict: false});
    paintRules();
    keepRulesFocus(scope);
  }
  for (const scope of Object.keys(ruleScopes)) {
    $(`rules-${scope}-text`).addEventListener("input", event => {
      const draft = rules.drafts.get(ruleKey(scope));
      if (!draft || event.target.readOnly) return;
      draft.text = event.target.value;
      draft.dirty = draft.text !== draft.baseText;
      if (!draft.dirty) draft.conflict = false;
      paintRules();
    });
    $(`rules-${scope}-save`).addEventListener("click", () => {
      const draft = rules.drafts.get(ruleKey(scope));
      if (draft?.dirty) void rulesRequest(scope, "", {scope, baseRevision: draft.base, text: draft.text}, "规则已保存。");
    });
    $(`rules-${scope}-discard`).addEventListener("click", () => discardRuleDraft(scope));
    $(`rules-${scope}-latest`).addEventListener("click", async () => {
      if (!confirm(t("放弃对{scope}的未保存修改？", {scope: t(ruleScopes[scope])}))) return;
      const id = rules.project;
      rules.loadedAt = 0;
      await loadRules();
      // The owner may have switched projects while the reload was in flight.
      if (rules.project !== id) return;
      discardRuleDraft(scope, false);
      $(`rules-${scope}-text`).focus();
    });
  }
  $("rules-reload").addEventListener("click", () => { rules.loadedAt = 0; feedback("rules-feedback", ""); void loadRules(); });
  $("rules-confirm").addEventListener("click", () => {
    if (rules.data) void rulesRequest("confirm", "/confirm", {revisions: confirmationState(rules.data).current}, "已确认当前规则。");
  });
  $("rules-grant-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    if (rules.pending || !validate(form)) return;
    const scopes = [...form.querySelectorAll('input[name="scope"]:checked')].map(input => input.value);
    if (!scopes.length) { feedback("rules-grant-feedback", "请至少选择一个授权范围。", "error"); return; }
    const body = {agentId: $("rules-grant-agent").value, scopes, reason: $("rules-grant-reason").value.trim(), expiresInMinutes: Number($("rules-grant-minutes").value)};
    if (await rulesRequest("grant", "/grants", body, "授权已授予。")) {
      $("rules-grant-reason").value = "";
      for (const input of form.querySelectorAll('input[name="scope"]')) input.checked = false;
    }
  });
  $("rules-grant-list").addEventListener("click", event => {
    const button = event.target.closest("[data-rules-revoke]");
    if (!button || button.disabled) return;
    if (!confirm(t("撤销 {agent} 的规则修改授权？", {agent: button.dataset.agent}))) return;
    void rulesRequest("revoke", "/grants", {grantId: button.dataset.rulesRevoke, revoke: true}, "授权已撤销。");
  });

  // Online edition: chufa.wang account menu, sign-out and project members. Local pages never show these.
  const roleNames = {owner: "所有者", admin: "管理", editor: "开发", viewer: "查看"};
  const members = {project: "", data: null, pending: false};
  const sameSitePath = value => typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "";
  // Signed in centrally but not allowed here: explain why instead of asking to sign in again.
  const accessNotices = {
    APP_ACCESS_REQUIRED: {title: "暂无 Agent 协调台使用权限", text: "你已登录 chufa.wang，但这个账号还没有开通 Agent 协调台。请联系管理员在用户管理中为你开通，或切换账号。", action: "切换账号"},
    PASSWORD_CHANGE_REQUIRED: {title: "需要先修改密码", text: "这个账号还在使用临时密码。请先在 chufa.wang 账户页修改密码，然后回到这里刷新。", action: "前往修改密码", href: "/account/"},
    ACCOUNT_DISABLED: {title: "账号已停用", text: "这个 chufa.wang 账号已停用，无法使用 Agent 协调台。请联系管理员。", action: "切换账号"}
  };
  // Member invite/role errors carry stable codes from the server; each gets its own message.
  const memberErrors = {
    USER_NOT_FOUND: "找不到这个账号。请输入准确的登录用户名（昵称可能重名）。",
    APP_ACCESS_REQUIRED: "这个账号还没有开通 Agent 协调台使用权限，请先在 chufa.wang 用户管理中为其开通 agents 服务。",
    ACCOUNT_DISABLED: "这个账号已停用，无法加入项目。",
    PASSWORD_CHANGE_REQUIRED: "这个账号需要本人先登录 chufa.wang 修改临时密码，之后才能加入项目。",
    PROJECT_PERMISSION_REQUIRED: "你在此项目中的角色不能管理成员。",
    MEMBER_EXISTS: "这个用户已经是项目成员。",
    IDENTITY_UNAVAILABLE: "账户服务暂时不可用，请稍后重试。"
  };
  function applySession(session) {
    state.account = {
      checked: true, authenticated: session?.authenticated === true, user: session?.authenticated === true ? session.user || null : null,
      code: session?.authenticated === true || typeof session?.code !== "string" ? "" : session.code,
      client: /^AgentDesk-[\d.]+-Portable\.zip$/.test(session?.client?.file || "") ? session.client : null,
      loginUrl: sameSitePath(session?.loginUrl) || defaultLoginUrl, logoutUrl: sameSitePath(session?.logoutUrl) || "/account/api/logout"
    };
  }
  function renderAccount() {
    if (!online) return;
    const account = state.account, name = account.user?.username || "";
    $("account-login").hidden = !account.checked || account.authenticated;
    const download = $("client-download"), title = account.client ? t("下载 Windows 客户端 {version}（{size} MB）", {version: account.client.version, size: Math.ceil(account.client.size / 1048576)}) : "";
    download.hidden = !account.client;
    if (account.client) { download.href = `downloads/${account.client.file}`; download.title = title; download.setAttribute("aria-label", title); }
    const notice = accessNotices[account.code];
    $("account-login").href = account.loginUrl;
    $("welcome-login").href = notice?.href || account.loginUrl;
    setText("welcome-login-text", notice?.action || "使用 chufa.wang 账户登录");
    $("account-menu-wrap").hidden = !account.authenticated;
    for (const id of ["account-name", "account-menu-name", "panel-name"]) setText(id, name, true);
    // The account's picture when chufa.wang has one, otherwise its first letter: top right, top left and in the control panel.
    for (const id of ["account-avatar", "brand-avatar", "panel-avatar"]) paintAccountAvatar($(id), account.user);
    setText("brand-user", name || "在线工作区", !!name);
    setText("account-menu-role", account.user?.role ? message("全站角色：{role}", {role: account.user.role}) : "");
    setText("panel-role", account.user?.role ? message("全站角色：{role}", {role: account.user.role}) : "");
    $("panel-logout").disabled = state.logoutPending;
    $("account-logout").disabled = state.logoutPending;
    setLabel($("account-logout"), state.logoutPending ? "退出中…" : "退出登录");
    if (!account.authenticated) closeAccountMenu();
  }
  function paintAccountAvatar(node, user) {
    const picture = [user?.avatarUrl, user?.avatar, user?.picture].find(value => typeof value === "string" && /^(\/(?!\/)|https:\/\/)/.test(value));
    if (picture) { if (node.querySelector("img")?.getAttribute("src") !== picture) markup(node, `<img src="${escape(picture)}" alt="" referrerpolicy="no-referrer">`); }
    else setText(node.id, String(user?.username || "?").slice(0, 1).toUpperCase(), true);
  }
  const accountMenu = $("account-menu"), accountItems = () => [...accountMenu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
  function closeAccountMenu(restore = false) {
    if (accountMenu.hidden) return;
    accountMenu.hidden = true;
    $("account-button").setAttribute("aria-expanded", "false");
    if (restore) $("account-button").focus();
  }
  $("account-button").addEventListener("click", () => {
    if (!accountMenu.hidden) { closeAccountMenu(); return; }
    accountMenu.hidden = false;
    $("account-button").setAttribute("aria-expanded", "true");
    accountItems()[0]?.focus();
  });
  accountMenu.addEventListener("keydown", event => {
    const items = accountItems(), index = items.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); closeAccountMenu(true); }
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") closeAccountMenu();
  });
  accountMenu.addEventListener("focusout", event => { if (!accountMenu.contains(event.relatedTarget) && event.relatedTarget !== $("account-button")) closeAccountMenu(); });
  document.addEventListener("click", event => { if (!$("account-menu-wrap").contains(event.target)) closeAccountMenu(); });
  // Sign-out is handled by the central account service; its cookie and Origin checks protect the request.
  $("account-logout").addEventListener("click", async () => {
    if (!online || state.logoutPending) return;
    state.logoutPending = true;
    renderAccount();
    try {
      const response = await fetch(state.account.logoutUrl, {method: "POST", headers: {Accept: "application/json", "Content-Type": "application/json"}, body: "{}", credentials: "same-origin", cache: "no-store"});
      if (!response.ok) throw new ApiError(message("请求失败（{status}）", {status: response.status}), response.status);
      for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
      for (const store of [state.snapshots, state.messageDrafts, state.noteDrafts, state.policyFeedback, rules.drafts]) store.clear();
      state.account = {...state.account, authenticated: false, user: null};
      requireOwnerSignIn();
      announce("已退出登录。");
      requestSync();
    } catch (error) {
      state.syncError = cleanError(error);
      if (error instanceof TypeError) state.syncError = "无法连接本地服务，请检查服务是否已启动。";
    } finally {
      state.logoutPending = false;
      render();
    }
  });

  // Signing out (explicit 401 or authenticated:false) must not leave private data in open dialogs or caches.
  function clearPrivateViews() {
    closeProjectMenu();
    closeAccountMenu();
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    Object.assign(devices, {data: null, apps: [], pending: false});
    Object.assign(dirs, {project: "", devices: null, pending: false});
    dirs.drafts.clear();
    Object.assign(members, {project: "", data: null, pending: false});
    Object.assign(rules, {project: "", data: null, loadedAt: 0});
    for (const store of [rules.drafts, rules.inflight, state.messageDrafts, state.noteDrafts, state.policyFeedback]) store.clear();
    for (const id of ["devices-list", "app-sessions-list", "quota-groups", "dirs-groups", "members-list", "rules-grant-list"]) { $(id).replaceChildren(); delete $(id)._markup; }
    for (const id of ["devices-code", "devices-name", "members-username", "settings-name", "settings-description", "settings-members", "settings-root", "rules-project-text", "rules-local-text", "rules-grant-reason", "message-text", "note-title", "note-text", "note-tags", "cancel-summary"]) $(id).value = "";
    for (const id of ["dirs-context", "members-context", "settings-context", "delete-project-name", "delete-project-root", "cancel-target", "note-project-name", "rules-platform-source", "rules-local-source"]) setText(id, "", true);
    for (const id of ["settings-repositories", "settings-pages"]) $(id).replaceChildren();
    for (const id of ["rules-platform-text", "rules-local-managed"]) $(id).textContent = "";
  }
  function openMembers(id) {
    const project = state.projects.find(item => item.id === id);
    if (!online || !project || !state.token || !access(project).read) return;
    members.project = id;
    members.data = null;
    setText("members-context", project.name, true);
    feedback("members-feedback", "");
    $("members-username").value = "";
    paintMembers();
    $("members-dialog").showModal();
    void loadMembers();
  }
  async function loadMembers() {
    const id = members.project;
    if (!id) return;
    try {
      const result = await api(`/api/projects/${encodeURIComponent(id)}/members`);
      if (members.project === id) members.data = {members: list(result.members), revision: result.revision};
    } catch (error) {
      if (members.project === id) { members.data = null; setText("members-empty", cleanError(error)); feedback("members-feedback", "成员暂不可用", "error"); }
    } finally { paintMembers(); }
  }
  function paintMembers() {
    const project = state.projects.find(item => item.id === members.project), canManage = !!project && access(project).manageMembers;
    const rows = members.data ? [...members.data.members].sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner") || String(a.username).localeCompare(String(b.username))) : [];
    reconcile($("members-list"), rows.map(member => ({...member, id: member.userId})), () => element("li", "member-row"), (node, member) => {
      const owner = member.role === "owner", editable = canManage && !owner && !members.pending;
      const options = ["admin", "editor", "viewer"].map(role => `<option value="${role}"${member.role === role ? " selected" : ""}>${escape(t(roleNames[role]))}</option>`).join("");
      markup(node, `<span class="account-avatar" aria-hidden="true">${escape(String(member.username || "?").slice(0, 1).toUpperCase())}</span><strong translate="no">${escape(member.username)}</strong>${owner || !canManage ? `<span class="badge${owner ? " owner" : ""}">${escape(t(roleNames[member.role] || member.role))}</span>` : `<select data-member-role="${escape(member.userId)}" aria-label="${escape(t("{user} 的角色", {user: member.username}))}"${editable ? "" : " disabled"}>${options}</select><button type="button" class="secondary-button compact" data-member-remove="${escape(member.userId)}" data-username="${escape(member.username)}"${editable ? "" : " disabled"}><span>${escape(t("移除"))}</span></button>`}`);
    });
    $("members-empty").hidden = rows.length > 0;
    if (!members.data && !$("members-feedback").classList.contains("error")) setText("members-empty", "正在加载成员…");
    $("members-add-fields").hidden = !canManage;
    $("members-add-fields").disabled = members.pending || !members.data;
  }
  async function membersRequest(path, method, body, success) {
    const id = members.project;
    if (!id || members.pending || !members.data) return false;
    members.pending = true;
    feedback("members-feedback", "正在提交…");
    paintMembers();
    try {
      const result = await api(`/api/projects/${encodeURIComponent(id)}/members${path}`, {method, body: {...body, baseRevision: members.data.revision}});
      if (members.project === id) { members.data = {members: list(result.members), revision: result.revision}; feedback("members-feedback", success, "success"); announce(success); }
      requestSync();
      return true;
    } catch (error) {
      if (members.project !== id) return false;
      // Only a stale membership revision reloads; "already a member" and eligibility errors keep the form.
      if (error.status === 409 && (error.code === "MEMBERSHIP_CONFLICT" || !error.code)) { await loadMembers(); feedback("members-feedback", "成员列表已被其他操作更新，已重新载入。", "error"); }
      else feedback("members-feedback", memberErrors[error.code] || cleanError(error), "error");
      return false;
    } finally {
      members.pending = false;
      paintMembers();
    }
  }
  $("members-form").addEventListener("submit", async event => {
    event.preventDefault();
    const username = $("members-username").value.trim();
    if (!username) { feedback("members-feedback", "请输入用户名。", "error"); $("members-username").focus(); return; }
    if (await membersRequest("", "POST", {username, role: $("members-role").value}, "成员已添加。")) $("members-username").value = "";
    $("members-username").focus();
  });
  $("members-list").addEventListener("change", event => {
    const select = event.target.closest("[data-member-role]");
    if (select) void membersRequest(`/${encodeURIComponent(select.dataset.memberRole)}`, "PATCH", {role: select.value}, "角色已更新。");
  });
  $("members-list").addEventListener("click", event => {
    const button = event.target.closest("[data-member-remove]");
    if (!button || button.disabled || !confirm(t("移除 {user}？其关联的 Agent 会话会立即停止。", {user: button.dataset.username}))) return;
    void membersRequest(`/${encodeURIComponent(button.dataset.memberRemove)}/remove`, "POST", {}, "成员已移除。").then(() => $("members-username").focus());
  });
  $("members-dialog").addEventListener("cancel", event => { if (members.pending) event.preventDefault(); });
  $("members-dialog").addEventListener("close", () => { members.project = ""; members.data = null; });
  if (online) for (const id of ["new-project-root", "settings-root"]) $(id).required = false;


  // My computers: list, rename and revoke the signed-in user's paired computers, and approve a pairing code.
  // A ?pair= link only pre-fills the code; approval always needs an explicit click.
  const devices = {data: null, apps: [], pending: false};
  const pairKey = "agent-coordinator.pair";
  function takePairCode() {
    if (!online) return "";
    const params = new URLSearchParams(location.search), code = params.get("pair") || "";
    if (code) {
      params.delete("pair");
      history.replaceState(history.state, "", location.pathname + (params.toString() ? `?${params}` : "") + location.hash);
      try { sessionStorage.setItem(pairKey, code); } catch {}
      return code;
    }
    try { return sessionStorage.getItem(pairKey) || ""; } catch { return ""; }
  }
  let pendingPairCode = takePairCode();
  // Sign-in of the Windows client: ?app-login=PORT.STATE.CHALLENGE opens a question, and the answer goes back to that port
  // on this computer. It survives signing in on the account page and is forgotten after ten minutes.
  const appLoginKey = "agent-coordinator.app-login";
  function takeAppLogin() {
    if (!online) return null;
    const params = new URLSearchParams(location.search), match = /^(\d{4,5})\.([\w-]{43})\.([\w-]{43})$/.exec(params.get("app-login") || "");
    let request = null;
    if (params.has("app-login")) {
      const name = (params.get("app-name") || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) || "Windows";
      if (match && Number(match[1]) > 1023 && Number(match[1]) < 65536) request = {port: Number(match[1]), state: match[2], challenge: match[3], name, at: Date.now()};
      params.delete("app-login"); params.delete("app-name");
      history.replaceState(history.state, "", location.pathname + (params.toString() ? `?${params}` : "") + location.hash);
      try { if (request) sessionStorage.setItem(appLoginKey, JSON.stringify(request)); } catch {}
      return request;
    }
    try { request = JSON.parse(sessionStorage.getItem(appLoginKey) || "null"); } catch {}
    return request && Date.now() - request.at < 600000 ? request : null;
  }
  let appLogin = takeAppLogin();
  // The program asked for a sign-in, so a signed-out browser goes to the account page right away, once.
  function signInForApp() {
    if (!appLogin || appLogin.sent || state.account.code) return;
    appLogin.sent = true;
    try { sessionStorage.setItem(appLoginKey, JSON.stringify(appLogin)); } catch {}
    location.assign(state.account.loginUrl);
  }
  function offerAppLogin() {
    if (!appLogin || !state.token || !state.account.authenticated || $("app-login-dialog").open) return;
    const name = state.account.user?.username || "";
    setText("app-login-avatar", name.slice(0, 1).toUpperCase(), true);
    setText("app-login-user", name, true);
    setText("app-login-text", message("电脑“{name}”上的程序请求用这个账号登录。如果不是你刚刚点的，请取消。", {name: appLogin.name}));
    feedback("app-login-feedback", "");
    $("app-login-confirm").disabled = $("app-login-cancel").disabled = false;
    $("app-login-dialog").showModal();
    $("app-login-cancel").focus();
  }
  function returnToApp(result) {
    const request = appLogin;
    appLogin = null;
    try { sessionStorage.removeItem(appLoginKey); } catch {}
    if (request) location.assign(`http://127.0.0.1:${request.port}/signed-in?${new URLSearchParams({...result, state: request.state})}`);
  }
  $("app-login-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!appLogin || $("app-login-confirm").disabled) return;
    $("app-login-confirm").disabled = $("app-login-cancel").disabled = true;
    feedback("app-login-feedback", "正在回到程序…");
    try { returnToApp({code: (await api("/api/app-sessions/approve", {method: "POST", body: {challenge: appLogin.challenge, name: appLogin.name}})).code}); }
    catch (error) { feedback("app-login-feedback", cleanError(error), "error"); $("app-login-confirm").disabled = $("app-login-cancel").disabled = false; }
  });
  $("app-login-cancel").addEventListener("click", () => { $("app-login-dialog").close(); returnToApp({error: "cancelled"}); });
  $("app-login-dialog").addEventListener("cancel", event => { event.preventDefault(); if (!$("app-login-cancel").disabled) $("app-login-cancel").click(); });
  function openDevices(code = "") {
    if (!online || !state.token) return;
    closeAccountMenu();
    // A new computer must trust this HTTPS base explicitly before the CLI will pair with it.
    const remote = location.origin + basePath;
    setText("devices-command", `$env:AGENT_COORD_REMOTE_BASES = "${remote}"\nnode cli.mjs login --base ${remote} --device-name "<电脑昵称>"`, true);
    if (code) { $("devices-code").value = code; feedback("devices-pair-feedback", "确认配对前请核对：配对码应与你本人电脑上命令显示的一致。"); }
    else feedback("devices-pair-feedback", "");
    feedback("devices-feedback", "");
    devices.data = null;
    paintDevices();
    if (!$("devices-dialog").open) $("devices-dialog").showModal();
    (code ? $("devices-approve") : $("devices-dialog").querySelector('[data-action="close-devices"]')).focus();
    void loadDevices();
  }
  function offerPendingPair() {
    if (!pendingPairCode || !state.token || !state.account.authenticated) return;
    const code = pendingPairCode;
    pendingPairCode = "";
    try { sessionStorage.removeItem(pairKey); } catch {}
    openDevices(code);
  }
  async function loadDevices() {
    try { const result = await api("/api/devices"); if (state.token) { devices.data = list(result.devices).filter(device => !device.revokedAt); devices.apps = list((await api("/api/app-sessions")).sessions); } }
    catch (error) { feedback("devices-feedback", cleanError(error), "error"); }
    finally { paintDevices(); }
  }
  function paintDevices() {
    const rows = [...list(devices.data)].sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt) || (stamp(b.lastSeenAt) ?? 0) - (stamp(a.lastSeenAt) ?? 0));
    reconcile($("devices-list"), rows, () => element("li", "member-row device-row"), (node, device) => {
      const revoked = !!device.revokedAt, busy = devices.pending;
      node.classList.toggle("inactive", revoked);
      markup(node, `<span class="account-avatar" aria-hidden="true">${icon("monitor")}</span><div class="device-main"><input data-device-name="${escape(device.id)}" value="${escape(device.name)}" maxlength="100" aria-label="${escape(t("{name} 的名称", {name: device.name}))}"${revoked || busy ? " disabled" : ""}><small>${escape(t("配对于 {time}", {time: date(device.createdAt)}))} · ${escape(t("最近在线 {time}", {time: relative(device.lastSeenAt)}))}</small></div>${revoked ? `<span class="badge">${escape(t("已撤销"))}</span>` : `<div class="device-actions"><button type="button" class="secondary-button compact" data-device-save="${escape(device.id)}" disabled><span>${escape(t("保存名称"))}</span></button><button type="button" class="secondary-button compact danger-text" data-device-revoke="${escape(device.id)}" data-name="${escape(device.name)}"${busy ? " disabled" : ""}><span>${escape(t("撤销"))}</span></button></div>`}`);
    });
    $("app-sessions").hidden = !devices.apps.length;
    reconcile($("app-sessions-list"), devices.apps, () => element("li", "member-row device-row"), (node, session) => markup(node, `<span class="account-avatar" aria-hidden="true">${icon("monitor")}</span><div class="device-main"><strong>${escape(session.name)}</strong><small>${escape(t("登录于 {time}", {time: date(session.createdAt)}))} · ${escape(t("最近使用 {time}", {time: relative(session.lastSeenAt)}))}</small></div><div class="device-actions"><button type="button" class="secondary-button compact danger-text" data-app-revoke="${escape(session.id)}"${devices.pending ? " disabled" : ""}><span>${escape(t("让它退出"))}</span></button></div>`));
    paintQuota(rows);
    $("devices-empty").hidden = rows.length > 0;
    setText("devices-empty", devices.data ? "暂无已配对的电脑" : "正在加载电脑…");
    $("devices-approve").disabled = devices.pending;
  }
  // Usage left on each computer's coding clients, as its local service last reported it.
  const quotaErrors = {not_signed_in: "未登录", token_expired: "令牌已过期，打开该客户端后会自动续期", no_usage_yet: "还没有用量记录", no_key: "未填写 API Key：在 AgentDesk 的控制面板里填写后可查看余额", key_rejected: "API Key 无效或已停用", insufficient: "余额不足"};
  const usagePeriods = {today: "今天", month: "本月"};
  // A prepaid balance (DeepSeek) and plain usage counts (Qwen Code) for clients that publish no percentage.
  function quotaExtras(provider) {
    const balances = list(provider.balances).map(b => `<div class="quota-balance"><span>${escape(t("余额"))}</span><strong translate="no">${escape(b.currency === "CNY" ? "¥" : b.currency + " ")}${escape(b.total.toFixed(2))}</strong>${b.granted ? `<small>${escape(t("含赠送 {n}", {n: b.granted.toFixed(2)}))}</small>` : ""}</div>`);
    const totals = list(provider.totals).map(u => `<div class="quota-balance"><span>${escape(t(usagePeriods[u.id] || u.id))}</span><strong>${escape(t("{n} 次请求", {n: u.requests ?? 0}))}</strong><small>${escape(t("{n} tokens", {n: new Intl.NumberFormat(document.documentElement.lang || "zh", {notation: "compact", maximumFractionDigits: 1}).format(u.tokens || 0)}))}</small></div>`);
    return balances.concat(totals).join("");
  }
  const providerNames = {claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", antigravity: "Antigravity", qwen: "Qwen Code", kimi: "Kimi", deepseek: "DeepSeek", grok: "Grok", copilot: "GitHub Copilot", cursor: "Cursor"};
  function quotaWindows(provider) {
    return list(provider.windows).map(w => {
      const left = Math.max(0, Math.round(100 - w.usedPercent)), tone = left <= 10 ? "low" : left <= 30 ? "mid" : "ok";
      return `<div class="quota-window ${tone}" title="${escape(t("已用 {n}%", {n: w.usedPercent}))}"><span class="quota-label" translate="no">${escape(w.id)}</span><span class="quota-bar"><i style="width:${left}%"></i></span><span class="quota-left">${escape(t("剩 {n}%", {n: left}))}</span>${w.resetsAt ? `<small>${escape(t("{time} 重置", {time: date(w.resetsAt)}))}</small>` : ""}</div>`;
    }).join("");
  }
  function paintQuota(rows) {
    const reported = rows.filter(device => list(device.quota?.providers).length);
    $("quota-empty").hidden = reported.length > 0;
    reconcile($("quota-groups"), reported, () => element("section", "quota-device"), (node, device) => markup(node, `<h4>${icon("monitor")}<span>${escape(device.name)}</span><span class="badge">${escape(t(device.quota.share ? "已共享给 Agent" : "仅自己可见"))}</span><small>${escape(t("截至 {time}", {time: relative(device.quota.reportedAt)}))}</small></h4>${device.quota.providers.map(provider => `<div class="quota-provider"><div class="quota-head"><strong>${escape(providerNames[provider.id] || provider.id)}</strong>${provider.plan ? `<span class="effort-chip">${escape(provider.plan)}</span>` : ""}${provider.account ? `<small translate="no">${escape(provider.account)}</small>` : ""}</div>${provider.error ? `<p class="subtle-empty">${escape(t(quotaErrors[provider.error] || "暂时无法读取"))}</p>` : ""}${quotaWindows(provider)}${quotaExtras(provider)}</div>`).join("")}`));
  }
  async function devicesRequest(path, body, success, target) {
    if (devices.pending) return false;
    devices.pending = true;
    feedback(target, "正在提交…");
    paintDevices();
    try {
      await api(`/api/devices${path}`, {method: path.endsWith("/pair/approve") || path.endsWith("/revoke") ? "POST" : "PATCH", body});
      feedback(target, success, "success");
      announce(success);
      return true;
    } catch (error) { feedback(target, cleanError(error), "error"); return false; }
    finally { devices.pending = false; await loadDevices(); }
  }
  $("devices-form").addEventListener("submit", async event => {
    event.preventDefault();
    const userCode = $("devices-code").value.trim(), name = $("devices-name").value.trim();
    if (!userCode) { feedback("devices-pair-feedback", "请输入配对码。", "error"); $("devices-code").focus(); return; }
    if (await devicesRequest("/pair/approve", name ? {userCode, name} : {userCode}, "已确认配对，命令行会在几秒内完成。", "devices-pair-feedback")) {
      $("devices-code").value = "";
      $("devices-name").value = "";
      // The computer appears once its command line collects the credential (it polls every few seconds).
      for (const delay of [4000, 9000]) setTimeout(() => { if ($("devices-dialog").open) void loadDevices(); }, delay);
    }
  });
  $("devices-list").addEventListener("input", event => {
    const input = event.target.closest("[data-device-name]");
    const device = input && list(devices.data).find(item => item.id === input.dataset.deviceName);
    const save = device && $("devices-list").querySelector(`[data-device-save="${CSS.escape(device.id)}"]`);
    if (save) save.disabled = devices.pending || !input.value.trim() || input.value.trim() === device.name;
  });
  $("devices-list").addEventListener("click", event => {
    const save = event.target.closest("[data-device-save]"), revoke = event.target.closest("[data-device-revoke]");
    if (save && !save.disabled) {
      const id = save.dataset.deviceSave, name = $("devices-list").querySelector(`[data-device-name="${CSS.escape(id)}"]`).value.trim();
      void devicesRequest(`/${encodeURIComponent(id)}`, {name}, "名称已保存。", "devices-feedback");
    } else if (revoke && !revoke.disabled && confirm(t("撤销 {name}？这台电脑上的 Agent 会话会立即停止。", {name: revoke.dataset.name}))) {
      void devicesRequest(`/${encodeURIComponent(revoke.dataset.deviceRevoke)}/revoke`, {}, "电脑已撤销。", "devices-feedback");
    }
  });
  $("app-sessions-list").addEventListener("click", async event => {
    const button = event.target.closest("[data-app-revoke]");
    if (!button || button.disabled) return;
    button.disabled = true;
    try { await api(`/api/app-sessions/${encodeURIComponent(button.dataset.appRevoke)}/revoke`, {method: "POST", body: {}}); }
    catch (error) { feedback("devices-feedback", cleanError(error), "error"); }
    await loadDevices();
  });
  $("devices-dialog").addEventListener("cancel", event => { if (devices.pending) event.preventDefault(); });
  $("panel-logout").addEventListener("click", () => { $("devices-dialog").close(); $("account-logout").click(); });

  // Shared repository and page-address lists in project settings (add/remove rows; new rows get server IDs).
  function listRow(container, entry = {}) {
    const row = element("li", "list-row"), label = t(container.id === "settings-repositories" ? "代码库" : "页面域名或 IP");
    if (entry.id) row.dataset.id = entry.id;
    markup(row, `<input data-field="value" maxlength="2000" spellcheck="false" autocomplete="off" placeholder="${escape(container.dataset.placeholder || "")}" aria-label="${escape(label)}"><input data-field="note" maxlength="2000" autocomplete="off" placeholder="${escape(t("备注（可选）"))}" aria-label="${escape(t("备注（可选）"))}"><button type="button" class="icon-button" data-list-remove aria-label="${escape(t("删除此条"))}" title="${escape(t("删除此条"))}">${icon("x")}</button>`);
    row.querySelector('[data-field="value"]').value = entry.value || "";
    row.querySelector('[data-field="note"]').value = entry.note || "";
    container.append(row);
    return row;
  }
  function fillList(id, entries) { $(id).replaceChildren(); for (const entry of entries) listRow($(id), entry); }
  function readList(id) {
    return [...$(id).children].map(row => {
      const value = row.querySelector('[data-field="value"]').value.trim(), note = row.querySelector('[data-field="note"]').value.trim();
      return row.dataset.id ? {id: row.dataset.id, value, note} : {value, note};
    }).filter(row => row.value);
  }
  const legacyList = (rows, scalar, id) => Array.isArray(rows) ? rows : scalar ? [{id, value: scalar, note: ""}] : [];
  $("settings-form").addEventListener("click", event => {
    const add = event.target.closest("[data-list-add]"), remove = event.target.closest("[data-list-remove]");
    if (add && !add.disabled) { listRow($(add.dataset.listAdd)).querySelector("input").focus(); updateSettingsState(); }
    else if (remove && !remove.disabled) { const list = remove.closest(".list-rows"); remove.closest(".list-row").remove(); list.closest(".list-editor").querySelector("[data-list-add]").focus(); updateSettingsState(); }
  });

  // Per-computer local folders. You edit folders of your own paired computers (develop permission);
  // other members' computers are read-only, and imported folders can be assigned to one of your computers.
  const dirs = {project: "", devices: null, drafts: new Map(), pending: false};
  const dirsProject = () => state.projects.find(project => project.id === dirs.project);
  const storedRows = (project, deviceId) => list(project?.localDirectories).filter(row => row.deviceId === deviceId).map(row => ({id: row.id, path: row.path, note: row.note || ""}));
  function draftFor(deviceId) {
    if (!dirs.drafts.has(deviceId)) dirs.drafts.set(deviceId, storedRows(dirsProject(), deviceId));
    return dirs.drafts.get(deviceId);
  }
  async function openDirs(id) {
    const project = state.projects.find(item => item.id === id);
    if (!online || !project || !state.token || !access(project).read) return;
    Object.assign(dirs, {project: id, devices: null, pending: false});
    dirs.drafts.clear();
    setText("dirs-context", project.name, true);
    feedback("dirs-feedback", "");
    paintDirs();
    $("dirs-dialog").showModal();
    try { const result = await api("/api/devices"); if (dirs.project === id) dirs.devices = list(result.devices).filter(device => !device.revokedAt); }
    catch (error) { if (dirs.project === id) { dirs.devices = []; feedback("dirs-feedback", cleanError(error), "error"); } }
    finally { if (dirs.project === id) paintDirs(); }
  }
  function paintDirs() {
    const project = dirsProject();
    if (!project) return;
    const canEdit = access(project).edit && !dirs.pending, mine = list(dirs.devices), mineIds = new Set(mine.map(device => device.id));
    const all = list(project.localDirectories), groups = [];
    const canDrop = access(project).manage && !dirs.pending;
    const dropButton = row => canDrop ? `<button type="button" class="icon-button" data-dirs-drop="${escape(row.id)}" data-path="${escape(row.path)}" aria-label="${escape(t("移除目录记录"))}" title="${escape(t("移除目录记录"))}">${icon("trash-2")}</button>` : "";
    const readonlyRows = rows => `<ul class="list-rows readonly">${rows.map(row => `<li class="list-row"><span class="dirs-path" translate="no">${escape(row.path)}</span>${dropButton(row)}${row.note ? `<span class="dirs-note">${escape(row.note)}</span>` : ""}</li>`).join("")}</ul>`;
    for (const device of mine) {
      const rows = dirs.drafts.get(device.id) || storedRows(project, device.id), dirty = dirs.drafts.has(device.id), key = escape(device.id);
      const editor = rows.map((row, index) => `<li class="list-row"><input data-dirs-field="path" data-device="${key}" data-index="${index}" value="${escape(row.path)}" maxlength="2000" spellcheck="false" autocomplete="off" placeholder="C:/workspace/project" aria-label="${escape(t("目录路径"))}"${canEdit ? "" : " readonly"}><input data-dirs-field="note" data-device="${key}" data-index="${index}" value="${escape(row.note)}" maxlength="2000" autocomplete="off" placeholder="${escape(t("备注（可选）"))}" aria-label="${escape(t("备注（可选）"))}"${canEdit ? "" : " readonly"}>${canEdit ? `<button type="button" class="icon-button" data-dirs-remove="${index}" data-device="${key}" aria-label="${escape(t("删除此条"))}" title="${escape(t("删除此条"))}">${icon("x")}</button>` : ""}</li>`).join("");
      groups.push(`<section class="dirs-group mine"><header><h3>${icon("monitor")}<span translate="no">${escape(t("我的电脑 · {name}", {name: device.name}))}</span></h3>${canEdit ? `<button type="button" class="secondary-button compact" data-dirs-add="${key}">${icon("plus")}<span>${escape(t("添加目录"))}</span></button>` : ""}</header>${rows.length ? `<ul class="list-rows">${editor}</ul>` : `<p class="subtle-empty">${escape(t("此电脑尚未设置目录"))}</p>`}${canEdit ? `<div class="rules-card-actions"><button type="button" class="primary-button compact" data-dirs-save="${key}"${dirty ? "" : " disabled"}>${icon("save")}<span>${escape(t("保存此电脑的目录"))}</span></button></div>` : ""}</section>`);
    }
    const imported = all.filter(row => row.deviceId === "unassigned");
    if (imported.length) groups.push(`<section class="dirs-group imported"><header><h3>${icon("folder-input")}<span>${escape(t("导入的目录（未归属电脑）"))}</span></h3></header><ul class="list-rows readonly">${imported.map(row => `<li class="list-row"><span class="dirs-path" translate="no">${escape(row.path)}</span>${dropButton(row)}${row.note ? `<span class="dirs-note">${escape(row.note)}</span>` : ""}${canEdit && mine.length ? `<span class="dirs-assign"><select data-dirs-target="${escape(row.id)}" aria-label="${escape(t("认领到"))}">${mine.map(device => `<option value="${escape(device.id)}">${escape(device.name)}</option>`).join("")}</select><button type="button" class="secondary-button compact" data-dirs-claim="${escape(row.id)}"><span>${escape(t("认领"))}</span></button></span>` : ""}</li>`).join("")}</ul></section>`);
    const others = new Map();
    for (const row of all) if (row.deviceId !== "unassigned" && !mineIds.has(row.deviceId)) {
      if (!others.has(row.deviceId)) others.set(row.deviceId, {name: row.deviceName || row.deviceId, rows: []});
      others.get(row.deviceId).rows.push(row);
    }
    for (const group of others.values()) groups.push(`<section class="dirs-group other"><header><h3>${icon("monitor")}<span translate="no">${escape(group.name)}</span></h3></header>${readonlyRows(group.rows)}</section>`);
    if (!access(project).edit) groups.unshift(`<p class="settings-help">${escape(t("只读：需要开发权限。"))}</p>`);
    markup($("dirs-groups"), groups.join("") || `<p class="subtle-empty">${escape(t("暂无本地目录"))}</p>`);
    $("dirs-no-devices").hidden = dirs.devices === null || mine.length > 0 || !access(project).edit;
  }
  async function saveDirs(deviceId, entries, success) {
    const id = dirs.project, project = dirsProject();
    if (!project || dirs.pending) return;
    dirs.pending = true;
    feedback("dirs-feedback", "正在提交…");
    paintDirs();
    try {
      const body = {deviceId, entries: entries.filter(row => row.path.trim()).map(row => ({...(row.id ? {id: row.id} : {}), path: row.path.trim(), note: (row.note || "").trim()})), baseRevision: project.settingsRevision || 0};
      const {project: updated} = await api(`/api/projects/${encodeURIComponent(id)}/local-directories`, {method: "PATCH", body});
      if (updated?.id) state.projects = state.projects.map(item => item.id === updated.id ? updated : item);
      dirs.drafts.delete(deviceId);
      feedback("dirs-feedback", success, "success");
      announce(success);
      requestSync();
    } catch (error) {
      if (error.status === 409) { try { await latestProject(id); } catch {} feedback("dirs-feedback", "项目已被其他操作更新，草稿已保留，请核对后再保存。", "error"); }
      else feedback("dirs-feedback", cleanError(error), "error");
    } finally {
      dirs.pending = false;
      paintDirs();
    }
  }
  $("dirs-groups").addEventListener("input", event => {
    const field = event.target.closest("[data-dirs-field]");
    if (!field || field.readOnly) return;
    draftFor(field.dataset.device)[Number(field.dataset.index)][field.dataset.dirsField] = field.value;
    const save = $("dirs-groups").querySelector(`[data-dirs-save="${CSS.escape(field.dataset.device)}"]`);
    if (save) save.disabled = dirs.pending;
  });
  $("dirs-groups").addEventListener("click", event => {
    const add = event.target.closest("[data-dirs-add]"), remove = event.target.closest("[data-dirs-remove]"), save = event.target.closest("[data-dirs-save]"), claim = event.target.closest("[data-dirs-claim]");
    if (add) {
      draftFor(add.dataset.dirsAdd).push({path: "", note: ""});
      paintDirs();
      [...$("dirs-groups").querySelectorAll(`[data-dirs-field="path"][data-device="${CSS.escape(add.dataset.dirsAdd)}"]`)].at(-1)?.focus();
    } else if (remove) {
      draftFor(remove.dataset.device).splice(Number(remove.dataset.dirsRemove), 1);
      paintDirs();
      $("dirs-groups").querySelector(`[data-dirs-add="${CSS.escape(remove.dataset.device)}"]`)?.focus();
    } else if (save && !save.disabled) void saveDirs(save.dataset.dirsSave, draftFor(save.dataset.dirsSave), "本地目录已保存。");
    else if (event.target.closest("[data-dirs-drop]")) {
      const drop = event.target.closest("[data-dirs-drop]");
      if (confirm(t("移除目录记录“{path}”？只删除记录，不会删除磁盘上的文件。", {path: drop.dataset.path}))) void dropDirectory(drop.dataset.dirsDrop);
    } else if (claim) {
      const row = list(dirsProject()?.localDirectories).find(item => item.id === claim.dataset.dirsClaim), deviceId = $("dirs-groups").querySelector(`[data-dirs-target="${CSS.escape(claim.dataset.dirsClaim)}"]`).value;
      const device = list(dirs.devices).find(item => item.id === deviceId);
      // Sending the imported entry's own id moves it to this computer (server-side).
      if (row && device) void saveDirs(deviceId, [...(dirs.drafts.get(deviceId) || storedRows(dirsProject(), deviceId)), {id: row.id, path: row.path, note: row.note || ""}], t("目录已认领到 {name}。", {name: device.name}));
    }
  });
  // Remove a stale record (e.g. from a revoked computer). Managers only; the record is metadata, no files are deleted.
  async function dropDirectory(entryId) {
    const id = dirs.project, project = dirsProject();
    if (!project || dirs.pending || !access(project).manage) return;
    dirs.pending = true;
    feedback("dirs-feedback", "正在提交…");
    paintDirs();
    try {
      const localDirectories = list(project.localDirectories).filter(row => row.id !== entryId).map(({id, deviceId, deviceName, path, note}) => ({id, deviceId, deviceName, path, note: note || ""}));
      const {project: updated} = await api(`/api/projects/${encodeURIComponent(id)}`, {method: "PATCH", body: {baseRevision: project.settingsRevision || 0, localDirectories}});
      if (updated?.id) state.projects = state.projects.map(item => item.id === updated.id ? updated : item);
      feedback("dirs-feedback", "目录记录已移除。", "success");
      announce("目录记录已移除。");
      requestSync();
    } catch (error) {
      if (error.status === 409) { try { await latestProject(id); } catch {} feedback("dirs-feedback", "项目已被其他操作更新，草稿已保留，请核对后再保存。", "error"); }
      else feedback("dirs-feedback", cleanError(error), "error");
    } finally {
      dirs.pending = false;
      paintDirs();
    }
  }
  function closeDirs() {
    if (dirs.pending) return;
    if (dirs.drafts.size && !confirm(t("放弃未保存的设置修改？"))) return;
    $("dirs-dialog").close();
  }
  $("dirs-dialog").addEventListener("cancel", event => { event.preventDefault(); closeDirs(); });
  $("dirs-dialog").addEventListener("close", () => { dirs.project = ""; dirs.drafts.clear(); });

  function openNote() {
    if (!state.selectedId || !snapshot()) return;
    state.noteProjectId = state.selectedId;
    const draft = state.noteDrafts.get(state.noteProjectId);
    $("note-title").value = draft?.title || "";
    $("note-text").value = draft?.text || "";
    $("note-tags").value = draft?.tags || "";
    clearValidation($("note-form"));
    feedback("note-feedback", "");
    setText("note-project-name", selectedProject()?.name || "", true);
    $("note-dialog").showModal();
  }
  function openCancel(sessionId) {
    const agent = list(snapshot()?.agents).find(item => item.id === sessionId);
    if (!agent || !active(agent)) return;
    state.cancelAgent = {id: agent.id, agentId: identity(agent.agentId).name, projectId: state.selectedId};
    $("cancel-form").reset();
    setText("cancel-target", `${agent.agentId} · ${agent.id}`, true);
    feedback("cancel-feedback", "");
    $("cancel-dialog").showModal();
  }

  $("project-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (state.projectPending || !state.token || !validate(event.currentTarget)) return;
    const body = {name: $("new-project-name").value.trim(), root: $("new-project-root").value.trim(), leaseMs: Number($("new-project-lease").value) * 1000, idleMs: Number($("new-project-idle").value) * 60000, installPolicy: !online && $("new-project-policy").checked};
    const description = $("new-project-description").value.trim();
    if (description) body.description = description;
    state.projectPending = true;
    setPending("project-form", "project-fields", "create-project-button", true, "创建中…", "project-feedback");
    try {
      const {project, policy} = await api("/api/projects", {method: "POST", body});
      if (!project?.id) throw new ApiError("项目已提交，但返回数据无效。请先刷新确认，避免重复创建。", 0);
      if (!state.projects.some(item => item.id === project.id)) state.projects.push(project);
      if (policy) storePolicyResult(project.id, policy, true);
      state.projectsLoaded = true;
      selectProject(project.id, false);
      $("project-dialog").close();
      $("project-form").reset();
      announce("项目已创建。");
      requestSync();
    } catch (error) { feedback("project-feedback", cleanError(error), "error"); }
    finally {
      state.projectPending = false;
      setPending("project-form", "project-fields", "create-project-button", false, "创建项目", "project-feedback");
      renderConnection();
    }
  });
  $("message-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (state.messagePending || !state.token || !snapshot() || !validate(event.currentTarget)) return;
    const projectId = state.selectedId;
    // Nobody chosen: a notice to everyone. Everyone sits in the recipient field; the others are mentioned.
    const asked = [...picks.request], all = [...new Set([...notifiedIds(), ...asked])];
    if (!all.length) all.push("*");
    const to = all.includes("*") ? "*" : all[0], mentions = all.filter(id => id !== to);
    const body = {projectId, toAgentId: to, text: $("message-text").value.trim(), kind: asked.length ? "schedule" : "message"};
    if (asked.length && asked.length < all.length) body.requests = asked;
    if (mentions.length) body.mentions = mentions;
    if (quoted) body.replyTo = quoted.id;
    const files = [...pendingFiles()];
    closeMentions();
    saveMessageDraft();
    state.messagePending = true;
    setPending("message-form", "message-fields", "send-button", true, "发送中…", "message-feedback");
    try {
      if (files.length) {
        if (files.some(file => file.id === "" || file.done < file.size)) feedback("message-feedback", "等待文件上传…");
        await Promise.all(files.map(file => file.promise));
        if (files.some(file => file.error)) throw new ApiError("有文件上传失败，请重试或去掉它。", 0);
        body.attachments = files.filter(file => !file.removed).map(file => file.id);
      }
      const {message} = await api("/api/messages", {method: "POST", body});
      uploads.set(projectId, pendingFiles(projectId).filter(file => !files.includes(file)));
      if (message?.id) appendSnapshot(projectId, "messages", message);
      const draft = state.messageDrafts.get(projectId);
      // Who was notified stays for the next message, as in a chat; a request is asked once.
      if (state.selectedId === projectId) { mentioning.ids.clear(); picks.request = []; renderRecipient(); }
      if (state.selectedId === projectId) setQuote(null);
      if (draft) { draft.text = ""; draft.quote = undefined; draft.request = []; draft.mentions = []; draft.feedback = "消息已提交。"; draft.feedbackClass = "form-feedback success"; }
      if (state.selectedId === projectId) { $("message-text").value = ""; fitMessageText(); feedback("message-feedback", "消息已提交。", "success"); }
      announce("消息已提交。");
      requestSync();
    } catch (error) {
      const draft = state.messageDrafts.get(projectId);
      if (draft) { draft.feedback = cleanError(error); draft.feedbackClass = "form-feedback error"; }
      if (state.selectedId === projectId) feedback("message-feedback", cleanError(error), "error");
    } finally {
      state.messagePending = false;
      setPending("message-form", "message-fields", "send-button", false, "发送", "message-feedback");
      renderFiles();
      render();
    }
  });
  $("note-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (state.notePending || !state.token || !state.noteProjectId || !validate(event.currentTarget)) return;
    const tags = [...new Set($("note-tags").value.split(/[,，、\n]/).map(tag => tag.trim()).filter(Boolean))];
    if (tags.length > 12 || tags.some(tag => tag.length > 40)) { feedback("note-feedback", "最多 12 个标签，每个标签不超过 40 个字符。", "error"); return; }
    const projectId = state.noteProjectId;
    const body = {title: $("note-title").value.trim(), text: $("note-text").value.trim(), tags};
    state.notePending = true;
    setPending("note-form", "note-fields", "publish-note-button", true, "发布中…", "note-feedback");
    try {
      const {note} = await api(`/api/projects/${encodeURIComponent(projectId)}/notes`, {method: "POST", body});
      if (note?.id) appendSnapshot(projectId, "notes", note);
      state.noteDrafts.delete(projectId);
      $("note-form").reset();
      $("note-dialog").close();
      if (state.selectedId === projectId) selectTab("board");
      announce("公告已发布。");
      requestSync();
    } catch (error) { feedback("note-feedback", cleanError(error), "error"); }
    finally {
      state.notePending = false;
      setPending("note-form", "note-fields", "publish-note-button", false, "发布", "note-feedback");
      render();
    }
  });
  $("cancel-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (state.cancelPending || !state.token || !state.cancelAgent) return;
    const target = {...state.cancelAgent};
    const body = {reason: "cancelled"}, summary = $("cancel-summary").value.trim();
    if (summary) body.summary = summary;
    state.cancelPending = true;
    setPending("cancel-form", "cancel-fields", "confirm-cancel-button", true, "终止中…", "cancel-feedback");
    try {
      const {session} = await api(`/api/sessions/${encodeURIComponent(target.id)}/leave`, {method: "POST", body});
      if (session?.id) appendSnapshot(target.projectId, "agents", session);
      $("cancel-dialog").close();
      announce(message("{agent} 的会话已取消。", {agent: target.agentId}));
      requestSync();
    } catch (error) { feedback("cancel-feedback", cleanError(error), "error"); }
    finally {
      state.cancelPending = false;
      setPending("cancel-form", "cancel-fields", "confirm-cancel-button", false, "确认终止", "cancel-feedback");
      render();
    }
  });
  function appendSnapshot(projectId, field, item) {
    const data = state.snapshots.get(projectId);
    if (!data) return;
    const index = data[field].findIndex(entry => entry.id === item.id);
    if (index < 0) data[field].push(item);
    else data[field][index] = item;
  }
  function storePolicyResult(projectId, policy, created = false) {
    state.policyFeedback.set(projectId, {policy, created, type: policy.installed ? "success" : "error"});
  }
  function policyResultText(policy, created) {
    const prefix = created ? t("项目已创建。") + " " : "";
    return prefix + (policy.installed ? t("接入规则已写入{files}", {files: list(policy.files).length ? ": " + policy.files.join(language === "en" ? ", " : "、") : "."}) : t("接入规则写入失败：{error}", {error: t(cleanError(new Error(policy.error || "未返回安装结果。")))}));
  }
  async function installPolicy() {
    const projectId = state.selectedId;
    if (!state.token || !projectId || state.policyPending.has(projectId)) return;
    state.policyPending.add(projectId);
    state.policyFeedback.set(projectId, {text: "正在写入接入规则…", type: ""});
    renderHeading();
    renderConnection();
    try {
      const policy = await api(`/api/projects/${encodeURIComponent(projectId)}/policy`, {method: "POST", body: {}});
      storePolicyResult(projectId, policy);
      requestSync();
    } catch (error) { state.policyFeedback.set(projectId, {text: cleanError(error), type: "error"}); }
    finally {
      state.policyPending.delete(projectId);
      renderHeading();
      renderConnection();
    }
  }

  document.addEventListener("click", event => {
    // An avatar in the conversation or the agent list opens a card about who it is.
    const face = event.target.closest?.("[data-who]");
    if (face && face.dataset.who && face.closest("#message-list, #agent-rows, #agent-grid, #recent-messages, #session-detail")) { event.preventDefault(); event.stopPropagation(); openWhoCard(face.dataset.who, face); return; }
    if ($("who-card") && !$("who-card").hidden && !event.target.closest("#who-card") && !event.target.closest('[data-action="model-history"]')) closeCard();
    const project = event.target.closest("[data-project-id]");
    if (project) { selectProject(project.dataset.projectId); return; }
    const tab = event.target.closest("[data-tab]");
    if (tab) { selectTab(tab.dataset.tab); return; }
    const button = event.target.closest("[data-action]");
    if (!button || button.disabled) return;
    switch (button.dataset.action) {
      case "refresh": requestSync(); break;
      case "install-policy": void installPolicy(); break;
      case "edit-project": openSettings(state.selectedId); break;
      case "open-members": openMembers(state.selectedId); break;
      case "open-devices": openDevices(); break;
      case "open-dirs": void openDirs(state.selectedId); break;
      case "close-dirs": closeDirs(); break;
      case "toggle-recipients": toggleRecipients(undefined, button.dataset.group); break;
      case "attach": $("attach-input").click(); break;
      case "drop-file": dropFile(button.dataset.file); break;
      case "retry-file": { const item = pendingFiles().find(entry => entry.key === button.dataset.file); if (item) item.promise = uploadFile(state.selectedId, item); renderFiles(); break; }
      case "drop-recipient": dropRecipient(button.dataset.recipient, button.dataset.group); break;
      case "reply": reply(button.dataset.messageId); break;
      case "show-message": showMessage(button.dataset.messageId); break;
      case "drop-quote": setQuote(null); saveMessageDraft(); $("message-text").focus(); break;
      case "pick-recipient": pickRecipient(button.dataset.recipient); break;
      case "card-notify": notifyFromAvatar(button.dataset.recipient); closeCard(); break;
      case "card-request": notifyFromAvatar(button.dataset.recipient, "request"); closeCard(); break;
      case "model-history": openModelHistory(button.dataset.agentId, button); break;
      case "show-agent": closeCard(); state.selectedSession = button.dataset.sessionId; selectTab("agents"); renderAgents(); $("session-detail").scrollIntoView({block: "nearest"}); break;
      case "depart-agent": openDepart(button.dataset.agentId); break;
      case "close-depart": $("depart-dialog").close(); break;
      case "emoji-insert": openEmoji(button); break;
      case "emoji-react": openEmoji(button, button.dataset.messageId); break;
      case "pick-emoji": pickEmoji(button.dataset.emoji); break;
      case "react": void react(button.dataset.messageId, button.dataset.emoji); break;
      case "more-messages": chat.expandedAt = 0; expandHistory(); break;
      case "close-picture": $("picture-dialog").close(); break;
      case "picture-previous": stepPicture(-1); break;
      case "picture-next": stepPicture(1); break;
      case "refuse-request": void answerProjectRequest(false); break;
      case "close-devices": closeDialog("devices-dialog", devices.pending); break;
      case "close-members": closeDialog("members-dialog", members.pending); break;
      case "close-settings": closeSettings(); break;
      case "close-delete-project": closeDialog("delete-project-dialog", deletePending); break;
      case "open-project": openProject(); break;
      case "close-project": closeDialog("project-dialog", state.projectPending); break;
      case "open-note": openNote(); break;
      case "close-note": saveNoteDraft(); closeDialog("note-dialog", state.notePending); break;
      case "cancel-session": openCancel(button.dataset.sessionId); break;
      case "close-cancel": closeDialog("cancel-dialog", state.cancelPending); break;
      case "select-session": state.selectedSession = state.selectedSession === button.dataset.sessionId ? "" : button.dataset.sessionId; renderAgents(); renderConnection(); break;
      case "close-detail": {
        const sessionId = state.selectedSession;
        state.selectedSession = "";
        renderAgents();
        const owner = [...$("agent-rows").querySelectorAll(".agent-name")].find(node => node.dataset.sessionId === sessionId);
        owner?.focus();
        break;
      }
    }
  });
  document.querySelector(".tabs").addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = [...document.querySelectorAll("[data-tab]")];
    const index = tabs.findIndex(tab => tab.dataset.tab === state.tab);
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault();
    selectTab(tabs[next].dataset.tab, true);
  });
  for (const [id, pending] of [["project-dialog", () => state.projectPending], ["note-dialog", () => state.notePending], ["cancel-dialog", () => state.cancelPending]]) {
    $(id).addEventListener("cancel", event => {
      if (pending()) event.preventDefault();
      else if (id === "note-dialog") saveNoteDraft();
    });
  }
  $("request-form").addEventListener("submit", event => { event.preventDefault(); void answerProjectRequest(true); });
  // Closing with Escape would hide an unanswered request; it needs an explicit choice.
  $("request-dialog").addEventListener("cancel", event => event.preventDefault());
  const searches = {"project-search": renderProjects, "agent-search": renderAgents, "note-search": renderNotes, "message-search": renderMessages, "event-search": renderEvents};
  for (const [id, renderSearch] of Object.entries(searches)) $(id).addEventListener("input", () => { renderSearch(); renderConnection(); });
  $("show-history").addEventListener("change", () => { renderAgents(); renderConnection(); });
  for (const button of document.querySelectorAll("[data-agent-layout]")) button.addEventListener("click", () => setAgentLayout(button.dataset.agentLayout));
  $("message-filter").addEventListener("change", renderMessages);
  document.addEventListener("input", event => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) event.target.setCustomValidity("");
  });
  $("message-form").addEventListener("input", event => { if (event.target.id === "recipient-search") renderRecipientOptions(); else { if (event.target.id === "message-text") fitMessageText(); renderRecipient(); saveMessageDraft(); updateMentions(); } });
  $("message-text").addEventListener("click", updateMentions);
  initializePictures();
  $("attach-input").addEventListener("change", () => { addFiles([...$("attach-input").files]); $("attach-input").value = ""; });
  $("message-text").addEventListener("paste", event => { const files = [...(event.clipboardData?.files || [])]; if (online && files.length) { event.preventDefault(); addFiles(files); } });
  // Files may be dropped on the chat or the message form; elsewhere they must not replace the page.
  const dropZone = event => event.target.closest?.("#panel-messages, #message-form") && online && access().edit ? ($("panel-messages").hidden ? $("message-form") : $("panel-messages")) : null;
  document.addEventListener("dragover", event => { if (!hasFiles(event)) return; event.preventDefault(); const zone = dropZone(event); event.dataTransfer.dropEffect = zone ? "copy" : "none"; for (const node of document.querySelectorAll(".dropping")) if (node !== zone) node.classList.remove("dropping"); zone?.classList.add("dropping"); });
  document.addEventListener("dragleave", event => { if (!event.relatedTarget) document.querySelector(".dropping")?.classList.remove("dropping"); });
  document.addEventListener("drop", event => { if (!hasFiles(event)) return; event.preventDefault(); document.querySelector(".dropping")?.classList.remove("dropping"); if (dropZone(event)) addFiles([...event.dataTransfer.files]); });
  // A picture makes the chat taller after it was scrolled to the end.
  // Right click (or a long press on phones) on an avatar notifies that person or agent with the next message.
  document.addEventListener("contextmenu", event => {
    const face = event.target.closest?.("[data-who]");
    if (!face || !face.dataset.who || !face.closest("#message-list, #agent-rows, #agent-grid, #recent-messages, #session-detail, #who-card")) return;
    event.preventDefault(); closeCard(); notifyFromAvatar(face.dataset.who);
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && $("who-card") && !$("who-card").hidden) closeCard(); });
  $("depart-form").addEventListener("submit", event => { event.preventDefault(); void confirmDepart(); });
  // Scrolling on at the very top opens the previous day: the wheel upwards, or a finger that keeps pulling down.
  $("message-list").addEventListener("wheel", event => { if (event.deltaY < 0 && $("message-list").scrollTop <= 0) expandHistory(); }, {passive: true});
  { let startY = null; const log = $("message-list");
    log.addEventListener("touchstart", event => { startY = log.scrollTop <= 0 ? event.touches[0].clientY : null; }, {passive: true});
    log.addEventListener("touchmove", event => { if (startY !== null && log.scrollTop <= 0 && event.touches[0].clientY - startY > 60) { startY = null; expandHistory(); } }, {passive: true});
    log.addEventListener("touchend", () => { startY = null; }, {passive: true}); }
  $("message-list").addEventListener("load", event => { const log = $("message-list"); if (event.target.matches?.(".chat-image img") && log.scrollHeight - log.scrollTop - log.clientHeight < event.target.offsetHeight + 160) log.scrollTop = log.scrollHeight; }, true);
  // A picture that left the cache: say so instead of showing a broken image.
  $("message-list").addEventListener("error", event => { if (event.target.matches?.(".chat-image img")) { const note = element("span", "subtle-empty"); note.textContent = `${event.target.alt} · ${t("文件已过期")}`; event.target.closest("a").replaceWith(note); } }, true);
  $("message-text").addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== $("message-text")) closeMentions(); }, 150));
  $("mention-panel").addEventListener("mousedown", event => { const option = event.target.closest("[data-mention]"); event.preventDefault(); if (option) pickMention(option.dataset.mention); });
  for (const name of ["focus", "visibilitychange"]) (name === "focus" ? window : document).addEventListener(name, markRead);
  $("message-text").addEventListener("keydown", event => { if (mentionKey(event)) return; if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); $("message-form").requestSubmit(); } });
  // Clicks tick several; Enter takes the first match and goes back to the text.
  $("recipient-search").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); $("recipient-options").querySelector("button")?.click(); toggleRecipients(false); $("message-text").focus(); } });
  document.addEventListener("keydown", event => { if (event.key !== "Escape") return; if (!$("emoji-panel").hidden) closeEmoji(true); else if (!$("recipient-panel").hidden) { toggleRecipients(false); groupButton().focus(); } });
  document.addEventListener("pointerdown", event => { if (!$("emoji-panel").hidden && !event.target.closest("#emoji-panel, [data-action^=emoji]")) closeEmoji(); if (!$("recipient-panel").hidden && !event.target.closest("#recipient-panel, #recipient-button, #request-button")) toggleRecipients(false); });
  $("note-form").addEventListener("input", saveNoteDraft);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) requestSync(); });
  window.addEventListener("pagehide", () => clearTimeout(state.timer));
  window.addEventListener("pageshow", event => { if (event.persisted) requestSync(); });
  $("theme-select").addEventListener("change", event => window.AgentCoordinatorTheme?.setMode(event.target.value));
  window.addEventListener("agent-coordinator-themechange", renderThemeControl);
  function changeLanguage(value, persist = true) {
    language = validLanguage(value);
    if (persist) try { localStorage.setItem(languageKey, language); } catch {}
    updateFormats();applyLanguage();renderThemeControl();render();
  }
  $("language-select").addEventListener("change", event => changeLanguage(event.target.value));
  window.addEventListener("storage", event => {
    if (event.key === languageKey || event.key === null) changeLanguage(event.newValue, false);
  });

  $("message-text").maxLength = 8000;
  installGlyphs();
  $("cancel-summary").maxLength = 8000;
  window.lucide?.createIcons();
  applyLanguage();
  window.agentName = id => identity(id).name;
  const roadmapUI=window.AgentRoadmap?.create(api);
  renderThemeControl();
  render();
  void sync();
})();
