// =============================================================
// dsh-plugin-web-access — 纯本地的智能体按需网页访问技能
// DeepSeek Harness (DSH) 动态 Cordis 插件（Host 端）
//
// 安装前请修改下面的 CONFIG：
//   - bridgeDir: 指向本仓库 clone 后的 webtools 目录（必改）
//   - nodePath:  留 'node' 时优先从 PATH 解析，Windows 下也可填
//                'C:/Program Files/nodejs/node.exe' 等绝对路径
// 本文件是插件代码体：在 DSH Web 界面的动态插件里
// cordis_define -> code.host 粘贴本文件 return 之后的内容。
// =============================================================

const CONFIG = {
  // 桥接脚本目录：改成你 clone 后的实际路径，例如
  // 'C:/Users/you/dsh-plugin-web-access/webtools'
  bridgeDir: 'D:/DeepSeekharness/deepseek工作文件夹/dsh-plugin-web-access/webtools',

  // Node 可执行文件：'node'（自动解析 PATH）或绝对路径
  nodePath: 'node',

  // 截图默认保存目录
  screenshotDir: '', // 空 = 使用 bridgeDir
}

return {
  apply(ctx) {
    const tools = ctx.get('tools')
    const subprocess = ctx.get('subprocess')
    if (tools === undefined || subprocess === undefined) return

    const BRIDGES = {
      fetch: CONFIG.bridgeDir.replace(/\\+$/, '') + '/fetch_bridge.js',
      browser: CONFIG.bridgeDir.replace(/\\+$/, '') + '/browser_bridge.js',
    }
    const CWD = CONFIG.bridgeDir
    const SHOT_DIR = CONFIG.screenshotDir || CONFIG.bridgeDir

    async function resolveNode(exec) {
      if (CONFIG.nodePath && CONFIG.nodePath !== 'node') return CONFIG.nodePath
      try {
        return await subprocess.resolveExecutable('node', undefined, exec.signal)
      } catch (_) {
        return 'node'
      }
    }

    async function runBridge(bridge, input, exec, stdoutCap) {
      const node = await resolveNode(exec)
      const handle = subprocess.spawn({
        argv: [node, BRIDGES[bridge]],
        cwd: CWD,
        stdio: {
          stdin: { data: JSON.stringify(input) },
          stdout: { maxBytes: stdoutCap, spill: { maxBytes: stdoutCap * 2 } },
          stderr: { maxBytes: 262144 },
        },
        graceMs: 5000,
        signal: exec.signal,
      })
      const outcome = await handle.done
      const out = handle.collected.stdout ? handle.collected.stdout.readFrom(0).text : ''
      const err = handle.collected.stderr ? handle.collected.stderr.readFrom(0).text : ''
      if (outcome.exitCode !== 0) {
        throw new Error(bridge + ' bridge exited ' + outcome.exitCode + ': ' + String(err || out || '').slice(0, 2000))
      }
      const start = out.indexOf('{')
      const end = out.lastIndexOf('}')
      if (start < 0 || end < 0) throw new Error(bridge + ' bridge produced no JSON: ' + out.slice(0, 2000))
      return JSON.parse(out.slice(start, end + 1))
    }

    const output = {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    }

    // ---- tool: web_fetch（命令行抓取，无需浏览器）----
    ctx.effect(() => tools.register(harness.defineTool({
      name: 'web_fetch',
      description: '通过命令行直接抓取一个网址（GET/POST，无需启动浏览器）。适合抓取普通网页 HTML、API 接口 JSON、文本文件。返回状态码、最终 URL、Content-Type 和正文（可截断）。当直连失败时提示改用 browser_open。',
      parameters: {
        url: { type: 'string', required: true, description: '要抓取的完整 URL（http/https）。' },
        method: { type: 'string', description: 'HTTP 方法，默认 GET，可选 POST/PUT/DELETE/HEAD。' },
        headers: { type: 'json', description: '可选请求头对象，如 {"Authorization":"Bearer xxx"}。' },
        body: { type: 'string', description: '请求体（POST 等），字符串。' },
        max_chars: { type: 'integer', description: '返回正文的最大字符数，默认 120000。' },
        timeout_ms: { type: 'integer', description: '超时毫秒，默认 60000。' },
      },
      timeoutMs: 120000,
      output,
      execute: async (args, exec) => {
        return runBridge('fetch', {
          url: args.url,
          method: args.method,
          headers: args.headers,
          body: args.body,
          max_chars: args.max_chars,
          timeout_ms: args.timeout_ms,
        }, exec, 300000)
      },
    })))

    // ---- tool: browser_open（无头浏览器打开网页）----
    ctx.effect(() => tools.register(harness.defineTool({
      name: 'browser_open',
      description: '用无头 Chrome 打开一个网址，返回页面标题和正文文本（真实渲染 JS 后的内容，适合现代动态网页）。可选截图。当 web_fetch 拿不到内容、页面是 JS 渲染时使用。',
      parameters: {
        url: { type: 'string', required: true, description: '要打开的完整 URL。' },
        wait_ms: { type: 'integer', description: '页面加载后额外等待毫秒数（等 JS 渲染），默认 0。' },
        screenshot: { type: 'boolean', description: '是否截图保存，默认 false。' },
        screenshot_path: { type: 'string', description: '截图保存路径，默认 webtools/screenshot.png。' },
      },
      timeoutMs: 120000,
      output,
      execute: async (args, exec) => {
        return runBridge('browser', {
          action: 'open', url: args.url, wait_ms: args.wait_ms,
          screenshot: args.screenshot,
          screenshot_path: args.screenshot_path || SHOT_DIR + '/screenshot.png',
        }, exec, 300000)
      },
    })))

    // ---- tool: browser_snapshot（列出页面可交互元素）----
    ctx.effect(() => tools.register(harness.defineTool({
      name: 'browser_snapshot',
      description: '用无头 Chrome 打开（或停留在）一个网址，列出页面上的可交互元素（链接、按钮、输入框、下拉框）及其文本/href，用于了解页面结构和下一步操作。',
      parameters: {
        url: { type: 'string', description: '要打开的 URL；不填则只对当前无状态会话无效，建议总是提供。' },
        wait_ms: { type: 'integer', description: '加载后额外等待毫秒数。' },
        max_elements: { type: 'integer', description: '最多返回元素数，默认 200。' },
      },
      timeoutMs: 120000,
      output,
      execute: async (args, exec) => {
        return runBridge('browser', {
          action: 'snapshot', url: args.url, wait_ms: args.wait_ms, max_elements: args.max_elements,
        }, exec, 300000)
      },
    })))

    // ---- tool: browser_eval（页面内执行 JS）----
    ctx.effect(() => tools.register(harness.defineTool({
      name: 'browser_eval',
      description: '在无头 Chrome 页面中执行一段 JavaScript 并返回其结果（JSON 序列化）。可实现点击、填表、滚动、抓取 DOM 等任意页面操作。页面会先打开 url（若提供）。',
      parameters: {
        js: { type: 'string', required: true, description: '要在页面中执行的 JavaScript 代码（如 document.querySelector("button").click() 或 () => document.title）。' },
        url: { type: 'string', description: '先打开的 URL（可选）。' },
        wait_ms: { type: 'integer', description: '加载后额外等待毫秒数。' },
      },
      timeoutMs: 120000,
      output,
      execute: async (args, exec) => {
        return runBridge('browser', {
          action: 'eval', url: args.url, js: args.js, wait_ms: args.wait_ms,
        }, exec, 300000)
      },
    })))

    // ---- tool: browser_screenshot（页面截图）----
    ctx.effect(() => tools.register(harness.defineTool({
      name: 'browser_screenshot',
      description: '用无头 Chrome 打开一个网址并保存整页截图到本地，返回截图路径。配合 vision_analyze 或 read_image 可查看页面视觉效果。',
      parameters: {
        url: { type: 'string', required: true, description: '要打开的 URL。' },
        path: { type: 'string', description: '截图保存路径，默认 webtools/screenshot.png。' },
        wait_ms: { type: 'integer', description: '加载后额外等待毫秒数。' },
      },
      timeoutMs: 120000,
      output,
      execute: async (args, exec) => {
        return runBridge('browser', {
          action: 'screenshot', url: args.url,
          screenshot_path: args.path || SHOT_DIR + '/screenshot.png',
          wait_ms: args.wait_ms,
        }, exec, 300000)
      },
    })))

    // ---- 注册 web fetch provider，让 ctx.web.fetch 也可用 ----
    const web = ctx.get('web')
    if (web !== undefined) {
      ctx.effect(() => web.registerFetchProvider({
        id: 'node-fetch-local',
        available: () => true,
        fetch: async (request, signal) => {
          const result = await runBridge('fetch', { url: request.url }, { signal }, 300000)
          if (!result.ok) throw new Error('fetch failed: ' + result.error)
          return {
            url: result.final_url || request.url,
            statusCode: result.status,
            body: {
              kind: String(result.content_type || '').indexOf('html') >= 0 ? 'html' : 'text',
              content: result.body,
            },
            truncated: result.truncated,
          }
        },
      }))
    }

    // ---- 注册 web-access 技能 ----
    const skills = ctx.get('skills')
    if (skills !== undefined) {
      ctx.effect(() => skills.register({
        name: 'web-access',
        description: '网页访问技能：命令行抓取 + 无头浏览器控制两种方式按需访问互联网。',
        whenToUse: '需要访问网页、API、搜索信息、截图页面或操作网页元素时。',
        source: 'runtime',
        content: '访问互联网时按以下顺序选择工具：\n\n1. web_fetch —— 抓取普通网页/API JSON/文本（快、轻量）。先试它。\n2. web_fetch 失败（网络受限/被拦）或页面是 JS 动态渲染（内容为空）时，改用 browser_open 打开页面（真实渲染）。\n3. browser_snapshot 列出页面链接/按钮/输入框，了解可操作元素。\n4. browser_eval 在页面中执行 JS 实现点击、填表、滚动、提取 DOM 数据。\n5. browser_screenshot 保存页面截图，配合 vision_analyze 查看视觉效果。\n\n抓取结果注意引用来源 URL。',
      }))
    }
  },
}
