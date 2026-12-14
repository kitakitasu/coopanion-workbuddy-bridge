import type { WebUiClientBundle, WebUiPanel, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';

interface TaskRow {
  id: string;
  sessionId: string;
  workspace: string;
  status: string;
  summary?: string;
  error?: string;
}

interface CliLoginState {
  running: boolean;
  authenticated: boolean;
  loginPending: boolean;
  authUrl: string;
  cliHome: string;
  detail: string;
}

interface BridgeState {
  online: boolean;
  endpoint: string;
  hook: { installed: boolean; detail: string } | null;
  cli: CliLoginState;
  sessionsDir: string;
  tasks: TaskRow[];
  active: number;
  model?: string;
  models?: string[];
  permissionMode?: string;
  permissions?: string[];
  sessionScope?: string;
}

const panel: WebUiPanel = {
  async mount(ctx: WebUiPanelContext): Promise<void> {
    const { ui } = ctx;
    const sheet = ui.sheet({ title: 'WorkBuddy 任务桥', desc: '安装 WorkBuddy 原生 hook，查看任务状态。' });
    const status = ui.rowbar();
    const facts = ui.h('div');
    const cliBox = ui.h('div');
    const modelBox = ui.h('div');
    const permissionBox = ui.h('div');
    const actions = ui.rowbar();
    const msg = ui.h('div');
    const tasks = ui.h('div');
    sheet.body.append(status, facts, cliBox, modelBox, permissionBox, actions, msg, tasks);
    ctx.root.appendChild(sheet.el);

    const asUi = ui as unknown as {
      button(label: string, opts?: { size?: string; variant?: string; onClick?: () => void }): HTMLButtonElement;
    };
    const loginBtn = asUi.button('登录 CLI', { size: 'sm', variant: 'primary' });
    const openBtn = asUi.button('打开登录页面', { size: 'sm' });
    const checkBtn = asUi.button('检查登录', { size: 'sm' });
    const install = asUi.button('安装 hook', { size: 'sm' });
    const test = asUi.button('测试回报', { size: 'sm' });
    const refresh = asUi.button('刷新', { size: 'sm' });
    const uninstall = asUi.button('卸载 hook', { size: 'sm' });

    const render = (state: BridgeState): void => {
      while (status.firstChild) status.removeChild(status.firstChild);
      status.append(
        ui.chip(state.online ? '接收端已启动' : '接收端未启动', state.online ? 'accent' : 'warn'),
        ui.chip(state.hook?.installed ? 'Hook 已安装' : 'Hook 未安装', state.hook?.installed ? 'accent' : 'warn'),
        ui.chip(state.cli?.authenticated ? 'CLI 已登录' : 'CLI 未登录', state.cli?.authenticated ? 'accent' : 'warn'),
        ui.chip(`运行中 ${state.active}`),
        ui.chip(`模型 ${state.model || '默认'}`, 'plain'),
        ui.chip(`权限 ${state.permissionMode || 'default'}`, state.permissionMode === 'bypassPermissions' ? 'warn' : 'plain'),
        ui.chip(`会话 ${state.sessionScope === 'all' ? '全部' : '白名单'}`, 'plain'),
      );
      while (facts.firstChild) facts.removeChild(facts.firstChild);
      facts.append(ui.kv([
        { k: '接收地址', v: state.endpoint || '—' },
        { k: '配置文件', v: state.hook?.detail || '—' },
        { k: '会话目录', v: state.sessionsDir || '—' },
      ]));
      while (cliBox.firstChild) cliBox.removeChild(cliBox.firstChild);
      const cli = state.cli;
      openBtn.disabled = true;
      if (cli) {
        cliBox.append(ui.kv([
          { k: 'CLI 登录', v: cli.authenticated ? '已登录' : cli.running && cli.loginPending ? '等待浏览器登录…' : '未登录' },
          { k: '凭据目录', v: cli.cliHome || '—' },
        ]));
        if (cli.authUrl && !cli.authenticated) {
          openBtn.disabled = false;
          const link = document.createElement('a');
          link.href = cli.authUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = '备用：手动打开/复制登录地址';
          cliBox.append(link);
          const address = ui.h('div');
          address.textContent = cli.authUrl;
          cliBox.append(address);
        }
        if (cli.detail) {
          const note = ui.h('div');
          note.textContent = cli.detail;
          cliBox.append(note);
        }
      }
      while (modelBox.firstChild) modelBox.removeChild(modelBox.firstChild);
      const label = ui.h('div');
      label.textContent = 'WorkBuddy 模型（桌宠也可用 workbuddy_set_model 切换）';
      const select = document.createElement('select');
      const ids = [...new Set(['', ...(state.models ?? []), ...(state.model ? [state.model] : [])])];
      for (const id of ids) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = id || 'WorkBuddy 默认模型';
        select.appendChild(option);
      }
      select.value = state.model || '';
      select.onchange = () => {
        const chosen = select.value;
        msg.textContent = '正在切换模型…';
        ctx.invoke<BridgeState>('setModel', [chosen]).then((next) => {
          render(next);
          msg.textContent = chosen ? `已切换到 ${chosen}。` : '已恢复 WorkBuddy 默认模型。';
        }).catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
      };
      modelBox.append(label, select);

      while (permissionBox.firstChild) permissionBox.removeChild(permissionBox.firstChild);
      const permLabel = ui.h('div');
      permLabel.textContent = 'WorkBuddy 权限模式（桌宠也可用 workbuddy_set_permission 切换）';
      const permSelect = document.createElement('select');
      const modes = [...new Set(['default', ...(state.permissions ?? ['acceptEdits', 'dontAsk', 'plan', 'auto', 'bypassPermissions'])])];
      for (const mode of modes) {
        const option = document.createElement('option');
        option.value = mode;
        option.textContent = mode === 'bypassPermissions' ? 'bypassPermissions（允许完全访问）' : mode;
        permSelect.appendChild(option);
      }
      permSelect.value = state.permissionMode && state.permissionMode !== 'default' ? state.permissionMode : 'default';
      permSelect.onchange = () => {
        const chosen = permSelect.value;
        msg.textContent = '正在切换权限模式…';
        ctx.invoke<BridgeState>('setPermission', [chosen]).then((next) => {
          render(next);
          msg.textContent = chosen === 'bypassPermissions'
            ? '已切换到允许完全访问；任务将跳过权限确认。'
            : `已切换到 ${chosen}。`;
        }).catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
      };
      permissionBox.append(permLabel, permSelect);

      while (tasks.firstChild) tasks.removeChild(tasks.firstChild);
      const rows = state.tasks.map((task) => ({
        k: `${task.id} · ${task.status}`,
        v: [task.sessionId, task.workspace, task.summary ?? task.error ?? ''].filter(Boolean).join(' / '),
      }));
      tasks.append(rows.length ? ui.kv(rows.slice(0, 20)) : ui.h('div'));
      if (!rows.length) tasks.textContent = '还没有 WorkBuddy 任务。';
    };

    let modelsLoaded = false;
    const read = async (): Promise<void> => {
      try {
        let state = await ctx.invoke<BridgeState>('state');
        if (!modelsLoaded) {
          try { state = await ctx.invoke<BridgeState>('models'); modelsLoaded = true; } catch { /* keep built-in list */ }
        }
        if (state.cli?.running && !state.cli.authenticated) {
          state = await ctx.invoke<BridgeState>('loginPoll');
        }
        render(state);
      } catch (error) { msg.textContent = error instanceof Error ? error.message : String(error); }
    };

    loginBtn.onclick = () => {
      msg.textContent = '正在启动 CLI 登录…';
      ctx.invoke<BridgeState>('loginStart').then((state) => { render(state); msg.textContent = '登录地址已生成，请点「打开登录页面」按钮完成浏览器登录。'; })
        .catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
    };
    openBtn.onclick = () => {
      msg.textContent = '正在打开浏览器…';
      ctx.invoke('loginOpen').then(() => { msg.textContent = '请在浏览器中完成登录，完成后面板会自动更新。'; })
        .catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
    };
    checkBtn.onclick = () => {
      msg.textContent = '正在检查 CLI 登录状态…';
      ctx.invoke<BridgeState>('loginProbe').then((state) => { render(state); msg.textContent = ''; })
        .catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
    };
    install.onclick = () => {
      msg.textContent = '安装中…';
      ctx.invoke<BridgeState>('installHook').then((state) => { render(state); msg.textContent = 'hook 已安装。'; })
        .catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
    };
    test.onclick = () => {
      msg.textContent = '正在调用 WorkBuddy CLI…';
      ctx.invoke('testHook').then(() => { msg.textContent = '收到 hook 回报。'; void read(); })
        .catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
    };
    refresh.onclick = () => { msg.textContent = ''; void read(); };
    uninstall.onclick = () => {
      ctx.invoke<BridgeState>('uninstallHook').then((state) => { render(state); msg.textContent = 'hook 已卸载。'; })
        .catch((error: unknown) => { msg.textContent = error instanceof Error ? error.message : String(error); });
    };

    while (actions.firstChild) actions.removeChild(actions.firstChild);
    actions.append(loginBtn, openBtn, checkBtn, install, test, refresh, uninstall);
    await read();
    ctx.interval(() => { void read(); }, 4000);
  },
};

export const panels: Record<string, WebUiPanel> = { workbuddy: panel };
export default { panels } satisfies WebUiClientBundle;
