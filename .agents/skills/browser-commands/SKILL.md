---
name: browser-commands
description: Reference for Claudezilla host commands (window, tab, page, devtools, focus loop) and multi-agent tab ownership. Read before adding or changing a command, tool behavior or tab pool logic.
---

## Commands

### Browser Control
| Command | Description |
|---------|-------------|
| ping | Test connection |
| version | Get host version |
| createWindow | Open URL in shared 12-tab pool (auto-fallback on private mode failure). URLs: see Allowed URLs |
| navigate | Navigate an owned pool tab or an attached tab to URL; never creates a window. URLs: see Allowed URLs |
| getActiveTab | Selected tab of the current window |
| closeTab | Close tab by ID |
| closeWindow | Close the Claudezilla window (refused, with or without an agent ID, only when tabs of two or more different agents are open; an adopted user window keeps the window and closes only the tracked tabs) |
| getTabs | List tabs with ownership |
| listAllTabs | List every open tab across windows (sensitive query values in URLs redacted) |
| attachTab / detachTab | Drive (or release) a user tab in place. Detach is owner-checked; attach is not in the allow-list that setup writes |
| getWindows | List windows as `{windowId, private, focused, tabCount}` |
| resizeWindow | Resize/reposition a window |
| setViewport | Apply a device viewport preset |
| setPrivateMode | Private (default) or regular windows for new Claudezilla windows |
| getWindowMode | Query private mode capability and current window state |
| handleConsent | Dismiss cookie/consent dialogs |
| goodbye | Agent session ending: close that agent's tabs |
| quitBrowser | Close every window (clean quit, Claudezilla window last); CLI/supervisor only, opt-in via `CLAUDEZILLA_ALLOW_QUIT` |

**Allowed URLs:** `http:`, `https:` and `about:blank`. Firefox refuses `file:` and every other `about:` page to extensions; the error says so and suggests `http://localhost` for files. An address Firefox refuses without contacting the server (a blocked port, a policy) fails with `LOAD_REFUSED` about 300 ms after the refusal, and the tab stays open on the error page.

### Page Interaction
| Command | Description |
|---------|-------------|
| getContent | Visible page text (`ref`/selector scope, 20K chars per call, `offset` paging, HTML opt-in) |
| click | Click element by `ref` or selector |
| type | Type text by `ref` or selector (React/Angular compatible); rich text in `contenteditable` editors, with an optional `html` rebuilt from an element allow-list |
| uploadChunk | One base64 piece (512 KB raw) of a file for `uploadFile`; sent by the MCP server, because a host-to-extension message holds at most 1 MB |
| uploadFile | Select the files in a file input (or the input of a label), or drop them on any other element that accepts a drop. Files are cloned into the page (`cloneInto`), and a drop uses the page's own `DataTransfer`: otherwise Firefox hides the files from the page |
| pressKey | Dispatch synthetic keyboard events: page handlers run, browser default actions do not (Enter does not submit a form) |
| scroll | Scroll to element/position (instant by default) |
| waitFor | Wait for element, text or URL pattern |
| screenshot | Vision-sized capture (`maxEdge` 1568, `region` zoom) with dynamic readiness detection |

### Page Analysis
| Command | Description |
|---------|-------------|
| getPageState | Structured JSON (headings, links, buttons, inputs, images, landmarks; headings, links, buttons and inputs carry `ref`) |
| getAccessibilitySnapshot | Compact text tree with `[ref_<page>_<n>]` handles, e.g. `ref_a1b2_12` (200 node default, `filter: interactive`, `format: json`) |
| find | Elements by visible text or accessible name, with refs and landmark context |
| getElementInfo | Element attributes, styles |
| evaluate | Run a JS expression in the content script's isolated world (DOM access, not the page's own globals); off until enabled in the popup |

### DevTools
| Command | Description |
|---------|-------------|
| getConsoleLogs | Uncaught errors and unhandled promise rejections (page `console.*` calls are not captured) |
| getNetworkRequests | XHR/fetch with timing |

### Focus Loop
| Command | Description |
|---------|-------------|
| startLoop | Start iterative loop with prompt and max iterations |
| stopLoop | Stop the active loop (the popup passes the session ID of the loop it shows) |
| getLoopState | Get current loop state (the popup sends no session ID and gets whichever loop is active) |
| incrementLoopIteration | Advance the loop (called by the stop hook) |

### Multi-Agent
| Command | Description |
|---------|-------------|
| requestTabSpace / grantTabSpace / getSlotRequests | Tab-pool slot requests and 30-second reservations |
| cleanupOrphanedTabs | Close an idle agent's tabs (MCP-side reaper) |

## Multi-Agent Safety

- **Tab ownership:** Pool tabs record their creator; close and navigate are owner-checked; content commands are checked only when a `tabId` is passed (the MCP server injects the agent's current tab once it has one; before that the window's active tab is used unchecked). Attached tabs are owner-checked on close and detach; another agent takes one over by attaching it itself. Owner `unknown` bypasses the check, and untracked tabs found after a background restart get it, so any agent can close them.
- **Tab pool:** 12 tabs shared; agents can only evict their own tabs
- **Mercy system:** `firefox_request_tab_space` / `firefox_grant_tab_space` with 30-second slot reservations
- **Screenshot mutex:** Serialized via promise chain; if another agent has held it >2.5s the caller gets `Screenshot mutex held by another agent` (internal code `MUTEX_BUSY`)
- **Agent IDs:** `agent_<128-bit-hex>_<pid>` (cut to 12 characters in logs and ownership errors; `getTabs` returns the full `ownerId`)
- **Session cleanup:** bounded `goodbye` (2 s, never autostarts the browser) on SIGINT/SIGTERM/SIGHUP, stdin end and beforeExit; each MCP server closes its own agent's pool tabs after 10 min without a tool call (`CLAUDEZILLA_AGENT_TIMEOUT_MS`, `0` disables)

