import { z } from 'zod';

function textResult(data) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: err instanceof Error ? err.message : String(err),
      },
    ],
  };
}

function registerBridgeTool(server, bridge, name, description, inputSchema, action = name, timeoutMs) {
  server.registerTool(
    name,
    { description, inputSchema },
    async (args = {}) => {
      try {
        const result = await bridge.command(action, args, timeoutMs);
        return textResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}

const tabIdSchema = z.number().int().positive().optional().describe(
  'Target Chrome tab ID. Omit to use the current agent tab.'
);

export function registerChromeTools(server, bridge) {
  server.registerTool(
    'chrome_status',
    {
      description: 'Check whether the Chrome extension is connected, enabled/paused, domain filter settings, and active agent tab.',
      inputSchema: {},
    },
    async () => textResult(bridge.getStatus())
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_list_tabs',
    'List open Chrome tabs across all windows, including tabId, windowId, title, url, active state, and tab group membership.',
    {
      query: z.string().optional().describe('Optional substring filter on tab title or URL'),
      windowId: z.number().int().optional().describe('Optional Chrome window ID filter'),
    },
    'list_tabs'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_open_tab',
    'Open a new Chrome tab. Defaults to opening in the background (active=false) inside the "Chrome Bridge" tab group so the user is not interrupted.',
    {
      url: z.string().optional().describe('URL to open (default: about:blank)'),
      active: z.boolean().optional().describe('Whether to focus the new tab immediately (default: false)'),
      group: z.boolean().optional().describe('Whether to place the tab into the "Chrome Bridge" tab group (default: true)'),
      windowId: z.number().int().optional().describe('Target window ID'),
      useAsAgentTab: z.boolean().optional().describe('Set this tab as the default agent tab (default: true)'),
    },
    'open_tab'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_close_tab',
    'Close a Chrome tab by tabId.',
    {
      tabId: z.number().int().positive().describe('Tab ID to close'),
    },
    'close_tab'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_focus_tab',
    'Switch Chrome focus to a specific tab and window.',
    {
      tabId: z.number().int().positive().describe('Tab ID to focus'),
    },
    'focus_tab'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_navigate',
    'Navigate a tab to a URL. If tabId is omitted and no agent tab exists yet, opens a background tab in the Chrome Bridge group.',
    {
      url: z.string().describe('Destination http/https URL'),
      tabId: tabIdSchema,
      waitUntil: z.enum(['load', 'domcontentloaded', 'none']).optional().describe('Wait condition (default: load)'),
      active: z.boolean().optional().describe('Focus the tab when navigating (default: false)'),
    },
    'navigate'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_go_back',
    'Navigate back in a tab history.',
    { tabId: tabIdSchema },
    'go_back'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_reload',
    'Reload a tab.',
    {
      tabId: tabIdSchema,
      bypassCache: z.boolean().optional().describe('Bypass browser cache (default: false)'),
    },
    'reload'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_snapshot',
    'Inspect a tab in the background without stealing focus: returns title, URL, visible text, and numbered interactive element refs (@e1, @e2, ...) for clicking/typing.',
    {
      tabId: tabIdSchema,
      maxElements: z.number().int().min(10).max(500).optional().describe('Max interactive elements to return (default: 150)'),
      maxTextChars: z.number().int().min(0).max(30000).optional().describe('Max visible text characters to return (default: 6000)'),
    },
    'snapshot'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_click',
    'Click an element in a tab by snapshot ref (@e12), CSS selector, or viewport coordinates (x, y). Works in background tabs and flashes a visual highlight.',
    {
      tabId: tabIdSchema,
      ref: z.string().optional().describe('Snapshot element ref such as "@e12"'),
      selector: z.string().optional().describe('CSS selector if ref is not provided'),
      x: z.number().optional().describe('Viewport X coordinate (used if ref and selector are omitted)'),
      y: z.number().optional().describe('Viewport Y coordinate (used if ref and selector are omitted)'),
      button: z.enum(['left', 'right', 'middle']).optional().describe('Mouse button (default: left)'),
      clickCount: z.number().int().min(1).max(3).optional().describe('1 for click, 2 for double-click'),
      trusted: z.boolean().optional().describe('Use chrome.debugger CDP mouse input for isTrusted=true events (default: false)'),
    },
    'click'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_type',
    'Type or fill text into an input, textarea, or contenteditable element by ref or CSS selector. Works with React/Vue/Angular inputs and background tabs.',
    {
      text: z.string().describe('Text to enter'),
      tabId: tabIdSchema,
      ref: z.string().optional().describe('Snapshot element ref such as "@e4"'),
      selector: z.string().optional().describe('CSS selector if ref is not provided'),
      clear: z.boolean().optional().describe('Clear existing text first (default: true)'),
      pressEnter: z.boolean().optional().describe('Press Enter after typing (default: false)'),
      trusted: z.boolean().optional().describe('Use chrome.debugger CDP keyboard input for isTrusted=true events (default: false)'),
    },
    'type'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_select',
    'Select an option in a <select> dropdown by value or visible label.',
    {
      tabId: tabIdSchema,
      ref: z.string().optional().describe('Snapshot element ref'),
      selector: z.string().optional().describe('CSS selector'),
      value: z.string().optional().describe('Option value attribute'),
      label: z.string().optional().describe('Option visible text'),
    },
    'select'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_press_key',
    'Send a keyboard key press (Enter, Escape, Tab, ArrowDown, etc.) to a tab via chrome.debugger or DOM events.',
    {
      key: z.string().describe('Key name like Enter, Escape, Tab, ArrowDown, Backspace, a'),
      tabId: tabIdSchema,
      ctrl: z.boolean().optional(),
      alt: z.boolean().optional(),
      shift: z.boolean().optional(),
      meta: z.boolean().optional(),
      trusted: z.boolean().optional().describe('Use chrome.debugger CDP input (default: true)'),
    },
    'press_key'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_scroll',
    'Scroll a page or bring a specific element into view.',
    {
      tabId: tabIdSchema,
      direction: z.enum(['down', 'up', 'top', 'bottom']).optional().describe('Scroll direction (default: down)'),
      amount: z.number().int().optional().describe('Pixels to scroll for up/down (default: 600)'),
      ref: z.string().optional().describe('Scroll this snapshot ref into view'),
      selector: z.string().optional().describe('Scroll this CSS selector into view'),
    },
    'scroll'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_wait',
    'Wait for a CSS selector, text substring, or fixed delay (ms) in a tab.',
    {
      tabId: tabIdSchema,
      selector: z.string().optional().describe('Wait until CSS selector matches a visible element'),
      text: z.string().optional().describe('Wait until page body contains this text'),
      ms: z.number().int().min(50).max(20000).optional().describe('Fixed wait in ms if selector/text not given'),
      timeoutMs: z.number().int().min(500).max(25000).optional().describe('Wait timeout in ms (default: 10000)'),
    },
    'wait'
  );

  server.registerTool(
    'chrome_screenshot',
    {
      description: 'Capture a screenshot of a Chrome tab (works on background tabs via chrome.debugger without stealing your focus). Returns the image directly.',
      inputSchema: {
        tabId: tabIdSchema,
        fullPage: z.boolean().optional().describe('Capture full scrollable page (uses CDP; default: false)'),
        format: z.enum(['png', 'jpeg']).optional().describe('Image format (default: png)'),
        mode: z.enum(['auto', 'visible', 'cdp']).optional().describe('auto uses captureVisibleTab if tab is already visible, otherwise CDP background capture'),
      },
    },
    async (args = {}) => {
      try {
        const result = await bridge.command('screenshot', args);
        return {
          content: [
            {
              type: 'image',
              data: result.data,
              mimeType: result.mimeType || 'image/png',
            },
            {
              type: 'text',
              text: JSON.stringify({
                tabId: result.tabId,
                url: result.url,
                title: result.title,
                method: result.method,
              }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_eval',
    'Execute JavaScript inside a tab (disabled by default; enable "Allow JavaScript evaluation" in the extension popup). Supports async code via await.',
    {
      code: z.string().describe('JavaScript body to run inside an async function. Return a JSON-serializable value.'),
      tabId: tabIdSchema,
      world: z.enum(['MAIN', 'ISOLATED']).optional().describe('Execution world (default: MAIN)'),
    },
    'eval'
  );

  registerBridgeTool(
    server,
    bridge,
    'chrome_detach_debugger',
    'Detach chrome.debugger from a tab (or all tabs) to remove the browser debugging banner.',
    {
      tabId: tabIdSchema,
      all: z.boolean().optional().describe('Detach from all tabs (default: false)'),
    },
    'detach_debugger'
  );
}
